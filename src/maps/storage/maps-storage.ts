import { TFile, TFolder, type Vault } from 'obsidian';
import { configuredPathContains } from '../../core/projects';
import { emptyMap, isEmptyLandscapeMap, isEmptySettlementMap, importedGroundChanged, sameMapData, serializeMap, serializeMapRecord, type MapDocument, type MapPoint, type MapScale } from '../maps-model';
import { isGeneratedMap, isImageMap, validImageFilename, type ImageMapDocument, type MapImageAsset, type MapRecord } from '../image/maps-image-model';
import { imageAssetPath, imageByteProof, managedImagesFolder, readMapImage, type PreparedMapImage } from '../image/maps-image-assets';
import { mapId } from '../maps-model';
import type { VillageRecord } from '../village/maps-village';
import { imageConversionRefusal, linkedGeographyRefusal } from '../image/maps-image-conversion';
import { atlasLocation, emptyAtlas, isAtlasMap, isUnusedMapFrame, parseStoredMap, serializeAtlas, withAtlasArea, withAtlasAreaLink, withAtlasAreaUnlinked, withAtlasBasemap, withAtlasPlacement, withAtlasPrimary, withAtlasRoute, withAtlasUnplaced, withAtlasView, withoutAtlasArea, withoutAtlasLocation, withoutAtlasRoute, type AtlasArea, type AtlasBasemap, type AtlasDocument, type AtlasRoute, type AtlasView, type AtlasFocus, type AtlasLocation, type StoredMap } from '../atlas/maps-atlas-model';
import { azgaarTargetRefusal } from '../azgaar/maps-azgaar';
import { dormantConfig, type InfluenceGrids } from '../influence/maps-influence';
import { influenceRefusal, withInfluence } from '../influence/maps-influence-eligibility';
import { IMPORTED_REFUSAL } from '../landscape/maps-v2-recipe';
import { inside, type PolygonArea } from '../landscape/maps-v2-mesh';
import { acceptedOutline, holdsPoint } from '../landscape/maps-v2-outlines';
import { recordCountryPointChanges } from '../generation/maps-regeneration';
import { routesLayer } from '../routes/maps-routes';
import { regionRouteCandidates } from '../routes/maps-route-continuity';
import { reconcileRouteLocations } from '../routes/maps-route-updates';
import type { MapsOwnerScope } from './maps-owner';
import { bindChildMap, hierarchyMaps, inspectHierarchy, sharedPlaceReader, type HierarchyMap } from '../maps-hierarchy';
import type { SpatialMap } from '../rendering/maps-projection';
import { areaFootprint } from '../landscape/maps-v2-areas';
import { connectedLocationIds, contractOf, footprintHash, inheritedLocationId, continuityBreaks, establishContinuity, setContinuity, sharedAreaIds, isRouteAnchor, type ContinuityStatus } from '../landscape/maps-continuity';
import { continuityStatus, parentAnchors } from '../landscape/maps-v2-inheritance';
import { projectionInputsChanged, withProjection } from '../city/rendering/maps-city-projection';
import { borderOnly, linkStatus } from '../landscape/maps-v2-protection';
import { connectedChanges, locationChain, locationNeighbours, planLocationSynchronization, planPlaceSynchronization, linkReview, planDetach, planPropagation, planRelease, planRouteSynchronization, planSharedPlaces, nameChanges, noteChanges, noteRefusal, type LinkReview, type LocationReadContext, type NoteChange, type PlaceRef } from '../landscape/maps-v2-sync';
import { freezeRead, summarize, summarizeStored, type AtlasSummary, type MapSummary } from './maps-storage-summary';
import { MapsReadWorkers } from '../workers/maps-read-workers';
import type { FollowResult } from '../workers/maps-follow-work';
import type { MapsChecks } from './maps-checks';
import { MapsDrawings } from '../rendering/maps-drawing-cache';
export interface MapSnapshot<D extends StoredMap = MapDocument> { path: string; content: string; document: D; stale: boolean; }
/** A proposal of a paired save, validated and written out before the first write: a private copy with exactly its text, so neither is made twice. */
interface PreparedMap { readonly document: MapDocument; readonly content: string; }
const prepareMap = (doc: MapDocument, revision: number): PreparedMap => { const document = structuredClone(doc); document.revision = revision; return { document, content: serializeMap(document) }; };
export type MapRecordSnapshot = MapSnapshot<MapRecord>;
export type AtlasSnapshot = MapSnapshot<AtlasDocument>;
type StoredSnapshot = MapRecordSnapshot | AtlasSnapshot;
const isAtlasSnapshot = (snapshot: StoredSnapshot): snapshot is AtlasSnapshot => isAtlasMap(snapshot.document);
/** One map that shows a place, the note the place has there, and why it cannot take the one asked about. */
export interface SharedNote extends PlaceRef { locationPath: string; lorePath?: string; refusal?: string; }
/** What an Atlas contributes to the owner catalog. It joins no hierarchy, spatial or primary list: those describe maps of a Location. */
export type { AtlasSummary } from './maps-storage-summary';
export interface AtlasLocationInfo { mapId: string; id: string; primary: boolean; focus: AtlasFocus | null; }
/** Shared read-only inventory. Clone the selected document before editing; load/primary already return private copies. */
export interface MapsInventory<D extends MapRecord = MapDocument> { readonly maps: readonly Readonly<MapSnapshot<D>>[]; readonly issues: readonly Readonly<{ path: string; message: string }>[]; }
export interface MapsChange { reason: 'external' | 'write' | 'rename' | 'configuration' | 'synchronize'; paths: readonly string[]; folders?: readonly string[];
	removed?: { mapId: string; locationPath: string; scale: MapScale; village: boolean };
	/** Stale/write safety is immediate; participating leaves wait for the chain's final notification to rebuild. */
	deferPresentation?: boolean;
	/** One of the notices while a background sync writes its pair. Its final notice, or an ordinary one if it is undone, follows at once. */ following?: true;
	/** That final notice: the child took what its parent hands down, and of the parent only its record of the link changed, from the text `before`. */ followed?: { parentMapId: string; childMapId: string; childPath: string; before: string }; }
/** A pair as the background worker made it from exactly these stored texts. */
export interface FollowedPair { objectId: string; parent: { mapId: string; path: string; before: string; after: FollowResult['parent'] }; child: { mapId: string; path: string; before: string; after: FollowResult['child'] }; status: ContinuityStatus; around: boolean }
export function mapsChangeAffectsOwner(change: MapsChange | undefined, owner: Pick<MapsOwnerScope, 'folder'>): boolean {
	return !change || [...change.paths, ...(change.folders ?? [])].some(path => configuredPathContains(path, owner.folder) || configuredPathContains(owner.folder, path));
}
/** Asset notifications do not change generated geography or Timeline chronology. */
export function mapsChangeOnlyImageAssets(change: MapsChange | undefined, owner: Pick<MapsOwnerScope, 'folder'>): boolean {
	if (!change?.paths.length || change.folders?.length || change.reason !== 'external' && change.reason !== 'rename') return false;
	const root = `${owner.folder}/Images`;
	return change.paths.some(path => configuredPathContains(root, path)) && change.paths.every(path => configuredPathContains(root, path)
		|| !configuredPathContains(owner.folder, path) && !configuredPathContains(path, owner.folder));
}
interface GeographyStatus {
	folder: string;
	current: () => boolean;
	hierarchy: HierarchyMap[];
	spatial: SpatialMap[];
	issues: MapsInventory['issues'];
	primary: { mapId: string; revision: number; locationPath: string; scale: MapDocument['scale']; settlement?: 'village' }[];
	placements: { mapId: string; locationPath: string; lorePath: string; state: string }[];
	atlas: AtlasSummary | null;
	}
interface ParsedSnapshot {
	file: TFile;
	mtime: number;
	size: number;
	task: Promise<StoredSnapshot>;
	settled?: boolean;
	weight?: number;
	mapId?: string;
}
interface SummaryRead { file: TFile; mtime: number; size: number; task: Promise<MapSummary | AtlasSummary>; compactOnly?: boolean;
	/** Taken from an earlier session and not yet compared with the file's own content. */
	remembered?: boolean; }
function atlasOwnerRefusal(atlas: Pick<AtlasSummary, 'owner' | 'locations'>, owner: MapsOwnerScope): string | null {
	return atlas.owner.kind !== owner.kind || atlas.owner.id !== owner.id || atlas.locations.some(item => !configuredPathContains(owner.loreRoot, item.lorePath)) ? 'Atlas owner or Location is outside this effective owner scope.' : null;
}
/** At most one Atlas per owner. A Location's Atlas primary may sit over a map it already had: that map is kept, unused. */
function atlasIssues(atlases: readonly Pick<AtlasSummary, 'path' | 'mapId' | 'locations'>[], ids: ReadonlySet<string>): { path: string; message: string }[] {
	const issues: { path: string; message: string }[] = [];
	if (atlases.length > 1) for (const atlas of atlases) issues.push({ path: atlas.path, message: 'This owner has more than one Geographical Atlas. Keep one; none will be chosen automatically.' });
	for (const atlas of atlases) {
		if (ids.has(atlas.mapId)) issues.push({ path: atlas.path, message: 'Duplicate map ID. No competitor will be created.' });
	}
	return issues;
}

/** One plugin-owned store. Leaves hold revision snapshots, never independently writable buffers. */
/** A V1 map of any scale taking the V2 generator of its own scale. */
const upgradesToV2 = (before: MapDocument, after: MapDocument) => after.scale === before.scale && before.generator.id === `saga-${before.scale}` && after.generator.id === `${before.scale}-v2`;
/** Whether a map names another one: as its child, or physically as its parent, its child or the ground it was generated around. */
const namesMap = (map: MapSummary, id: string) => map.mapId !== id && (map.hierarchy.childMaps.some(binding => binding.childMapId === id) || map.links.others.includes(id));
export class MapsStorage {
	private loaded = new Map<string, MapRecordSnapshot>();
	private parsed = new Map<string, ParsedSnapshot>();
	private catalog = new Map<string, SummaryRead>();
	private references = new Map<string, number>();
	private queue: Promise<void> = Promise.resolve();
	private listeners = new Set<(change?: MapsChange) => void>();
	private disposed = false;
	private readonly readers = new MapsReadWorkers();
	private readonly drawings = new MapsDrawings();
	/** Maps whose content did not say what an earlier session remembered of them. */
	private contradicted = 0;
	private transitioning = false;
	private transitionTouches = new Set<string>();
	private scopeEpochs = new Map<string, number>();
	private snapshotEpochs = new WeakMap<StoredSnapshot, { folder: string; epoch: number; file?: TFile }>();
	private readProofs = new WeakMap<StoredSnapshot, SummaryRead>();
	private geographyStatus = new Map<string, GeographyStatus>();
	private statusReads = new Map<string, { folder: string; generation: number; task: Promise<GeographyStatus> }>();
	private statusGeneration = 0;
	private changeEpochs = new Map<string, number>();
	/** Answers of links with the exact reads of both maps they were made from. A change of the owner ends `continuityReads`; an answer whose two files were not touched by it is taken from here, without expanding both maps again. */
	private continuityAnswers = new Map<string, { parent: SummaryRead; childId: string | undefined; child: SummaryRead | undefined; answer: { status: ContinuityStatus; around: boolean } }>();
	private continuityReads = new Map<string, { folder: string; task: Promise<{ status: ContinuityStatus; around: boolean }> }>();
	private synchronizingLocations = false;
	private following = false;
	constructor(private vault: Vault, private discard: (file: TFile | TFolder) => Promise<void> = file => vault.trash(file, true), private checks: MapsChecks | null = null) {}
	subscribe(listener: (change?: MapsChange) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	private emit(change?: MapsChange): void {
		if (change && (this.synchronizingLocations || this.following)) change = { ...change, deferPresentation: true, ...(this.following ? { following: true as const } : {}) };
		this.statusGeneration++;
		for (const [folder, epoch] of this.changeEpochs) if (mapsChangeAffectsOwner(change, { folder })) this.changeEpochs.set(folder, epoch + 1);
		for (const [key, status] of this.geographyStatus) if (mapsChangeAffectsOwner(change, status)) this.geographyStatus.delete(key);
		for (const [key, read] of this.continuityReads) if (mapsChangeAffectsOwner(change, read)) this.continuityReads.delete(key);
		for (const listener of this.listeners) listener(change);
	}
	dispose(): void { this.disposed = true; this.continuityAnswers.clear(); this.readers.dispose(); this.drawings.dispose(); this.checks?.dispose(); this.listeners.clear(); this.loaded.clear(); this.parsed.clear(); this.catalog.clear(); this.references.clear(); this.scopeEpochs.clear(); this.changeEpochs.clear(); this.snapshotEpochs = new WeakMap(); this.readProofs = new WeakMap(); this.geographyStatus.clear(); this.statusReads.clear(); this.continuityReads.clear(); }
	retain(id: string): void { this.references.set(id, (this.references.get(id) ?? 0) + 1); }
	release(id: string): void { const count = (this.references.get(id) ?? 1) - 1; if (count > 0) this.references.set(id, count); else { this.references.delete(id); this.loaded.delete(id); this.trimParsed(); } }
	changed(path: string): void {
		this.checks?.changed(path);
		if (this.transitioning) this.transitionTouches.add(path);
		const relevant = [...this.catalog.keys()].some(key => configuredPathContains(path, key) || path.slice(0, path.lastIndexOf('/')) === key.slice(0, key.lastIndexOf('/')))
			|| [...this.continuityReads.values()].some(read => mapsChangeAffectsOwner({ reason: 'external', paths: [path] }, read))
			|| [...this.changeEpochs.keys()].some(folder => mapsChangeAffectsOwner({ reason: 'external', paths: [path] }, { folder }));
		this.invalidateParsed(path);
		let changed = relevant;
		for (const status of this.geographyStatus.values()) if (configuredPathContains(path, status.folder) || configuredPathContains(status.folder, path)) changed = true;
		for (const read of this.statusReads.values()) if (configuredPathContains(path, read.folder) || configuredPathContains(read.folder, path)) changed = true;
		for (const snapshot of this.loaded.values()) if (configuredPathContains(path, snapshot.path) || path.slice(0, path.lastIndexOf('/')) === snapshot.path.slice(0, snapshot.path.lastIndexOf('/'))) { snapshot.stale = true; changed = true; }
		for (const snapshot of this.loaded.values()) if (isImageMap(snapshot.document)) {
			const asset = `${snapshot.path.slice(0, snapshot.path.lastIndexOf('/'))}/Images/${snapshot.document.image.file}`;
			if (configuredPathContains(path, asset) || path === asset) { snapshot.stale = true; changed = true; }
		}
		if (changed) this.emit({ reason: 'external', paths: [path] });
	}
	private scopeCurrent(snapshot: StoredSnapshot): boolean {
		const stamp = this.snapshotEpochs.get(snapshot); return !stamp || stamp.epoch === (this.scopeEpochs.get(stamp.folder) ?? 0)
			&& (!stamp.file || this.vault.getAbstractFileByPath(snapshot.path) === stamp.file && stamp.file.path === snapshot.path);
	}
	private stampSnapshot<T extends StoredSnapshot>(snapshot: T, source?: StoredSnapshot): T {
		const folder = snapshot.path.slice(0, snapshot.path.lastIndexOf('/'));
		const file = this.vault.getAbstractFileByPath(snapshot.path);
		this.snapshotEpochs.set(snapshot, source && this.snapshotEpochs.get(source) || { folder, epoch: this.scopeEpochs.get(folder) ?? 0, ...(file instanceof TFile ? { file } : {}) });
		const read = source && this.readProofs.get(source); if (read) this.readProofs.set(snapshot, read);
		if (!isAtlasSnapshot(snapshot) && isGeneratedMap(snapshot.document)) this.drawings.link(snapshot.document, snapshot.content);
		return snapshot;
	}
	/** Preserve transient configuration freshness when making an editable copy; no persisted fields. */
	cloneSnapshot<D extends StoredMap>(snapshot: MapSnapshot<D>): MapSnapshot<D> { return this.stampSnapshot(structuredClone(snapshot) as MapSnapshot<D> & StoredSnapshot, snapshot as MapSnapshot<D> & StoredSnapshot); }
	private readCurrent(snapshot: StoredSnapshot): boolean {
		const read = this.readProofs.get(snapshot);
		return !snapshot.stale && !!read && this.catalog.get(snapshot.path) === read && this.vault.getAbstractFileByPath(snapshot.path) === read.file
			&& read.file.path === snapshot.path && read.file.stat.mtime === read.mtime && read.file.stat.size === read.size;
	}
	isCurrent(snapshot: MapRecordSnapshot): boolean { const current = this.loaded.get(snapshot.document.mapId); return !this.disposed && this.scopeCurrent(snapshot) && !!current && !current.stale && current.content === snapshot.content && current.path === snapshot.path; }
	/** Operation-local read proof, including unmounted parents. Does not retain a map;
	 * proof replacement/invalidation refuses the review. Final writes still compare exact bytes. */
	isReadCurrent(snapshot: StoredSnapshot): boolean { return !this.disposed && this.scopeCurrent(snapshot) && this.readCurrent(snapshot); }
	exclusive<T>(action: () => Promise<T>): Promise<T> {
		const task = this.queue.then(() => { if (this.disposed) throw new Error('Maps is closed.'); return action(); });
		this.queue = task.then(() => {}, () => {}); return task;
	}
	private folder(owner: MapsOwnerScope): TFolder | null {
		const root = owner.planningRoot === '/' ? this.vault.getRoot() : this.vault.getAbstractFileByPath(owner.planningRoot);
		if (!(root instanceof TFolder)) throw new Error('The owner Planning root is missing.');
		const name = owner.folder.split('/').pop()!;
		const matches = root.children.filter(child => child.name.toLocaleLowerCase() === name.toLocaleLowerCase());
		if (matches.length > 1 || (matches[0] && (!(matches[0] instanceof TFolder) || matches[0].path !== owner.folder))) throw new Error('The Maps folder has a collision or unsafe case variant. Repair it before writing.');
		return matches[0] instanceof TFolder ? matches[0] : null;
	}
	private invalidateParsed(path: string): void {
		for (const key of this.parsed.keys()) if (configuredPathContains(path, key)) this.parsed.delete(key);
		for (const key of this.catalog.keys()) if (configuredPathContains(path, key)) this.catalog.delete(key);
	}
	/** The measured owner retained ~11 expanded bytes per stored byte. A 128 MiB estimated
	 * inactive budget plus 32-entry ceiling keeps ordinary reopen locality without retaining an owner.
	 * Pending reads and retained leaf maps are exempt; operation-local snapshots remain caller-owned. */
	private trimParsed(): void {
		const idle = [...this.parsed].filter(([, record]) => record.settled && !(record.mapId && this.references.has(record.mapId)));
		let weight = idle.reduce((sum, [, record]) => sum + (record.weight ?? 0), 0), count = idle.length;
		for (const [path, record] of idle) {
			if (weight <= 128 * 1024 * 1024 && count <= 32) break;
			this.parsed.delete(path); weight -= record.weight ?? 0; count--;
		}
	}
	private acceptReferenced(snapshot: MapRecordSnapshot): void {
		if (!this.references.has(snapshot.document.mapId)) return;
		this.loaded.set(snapshot.document.mapId, { ...snapshot });
		const file = this.vault.getAbstractFileByPath(snapshot.path);
		if (!this.disposed && file instanceof TFile) {
			const held = freezeRead({ ...snapshot });
			this.parsed.set(snapshot.path, { file, mtime: file.stat.mtime, size: file.stat.size, task: Promise.resolve(held), settled: true, weight: snapshot.content.length * 12, mapId: snapshot.document.mapId });
			const read = { file, mtime: file.stat.mtime, size: file.stat.size, task: Promise.resolve(summarize(held)) };
			this.catalog.set(snapshot.path, read); this.readProofs.set(held, read);
			this.trimParsed();
		}
	}
	/** Derived read cache only. File identity/stat and explicit events both invalidate it; concurrent readers share validation. */
	private readSnapshot(file: TFile, summaryOnly = false): Promise<StoredSnapshot> {
		const path = file.path, known = this.parsed.get(path);
		const folder = path.slice(0, path.lastIndexOf('/')); if (!this.disposed && !this.scopeEpochs.has(folder)) this.scopeEpochs.set(folder, 0);
		if (known?.file === file && known.mtime === file.stat.mtime && known.size === file.stat.size) {
			this.parsed.delete(path); this.parsed.set(path, known); return summaryOnly ? known.task : known.task.then(freezeRead);
		}
		const record: ParsedSnapshot = { file, mtime: file.stat.mtime, size: file.stat.size, task: Promise.resolve().then(async () => {
			const content = await this.vault.read(file), document = parseStoredMap(content);
			const snapshot: StoredSnapshot = this.stampSnapshot({ path, content, document, stale: this.disposed || this.parsed.get(path) !== record || file.path !== path
				|| this.vault.getAbstractFileByPath(path) !== file || file.stat.mtime !== record.mtime || file.stat.size !== record.size } as StoredSnapshot);
			this.readProofs.set(snapshot, summary.remembered && !snapshot.stale ? await this.confirmRemembered(path, summary, snapshot) : summary); return snapshot;
		}) };
		if (!this.disposed) this.parsed.set(path, record);
		const compact = this.catalog.get(path);
		// A full reader joins the same current compact proof, so another leaf's preflight is not invalidated by expansion.
		const summary: SummaryRead = compact?.compactOnly && compact.file === file && compact.mtime === record.mtime && compact.size === record.size
			? compact : { file, mtime: record.mtime, size: record.size, task: record.task.then(summarizeStored) };
		if (!this.disposed) this.catalog.set(path, summary);
		if (summary !== compact) this.rememberRead(path, summary);
		// Summary failures remain visible as invalid siblings until the bytes/identity/event changes.
		void summary.task.catch(() => {});
		// Neither a failed read nor a result overtaken by an event/stat change may become reusable.
		void record.task.then(snapshot => {
			record.settled = true; record.weight = snapshot.content.length * 12; record.mapId = snapshot.document.mapId;
			if (this.disposed || this.vault.getAbstractFileByPath(path) !== file || file.path !== path || file.stat.mtime !== record.mtime || file.stat.size !== record.size) {
				if (this.parsed.get(path) === record) this.parsed.delete(path);
				if (this.catalog.get(path) === summary) this.catalog.delete(path);
			}
			this.trimParsed();
		}, () => {
			if (this.parsed.get(path) === record) this.parsed.delete(path);
			// The file fails the check that an earlier session remembered: from now on it blocks as any invalid map does.
			if (summary.remembered && !this.disposed && this.catalog.get(path) === summary) {
				const failed: SummaryRead = { file, mtime: record.mtime, size: record.size, task: record.task.then(summarizeStored) };
				this.contradicted++; this.catalog.set(path, failed); this.rememberRead(path, failed); this.emit({ reason: 'external', paths: [path] });
			}
		});
		// A catalog read exposes only its frozen compact summary. Walking/freeze of
		// millions of sibling coordinates was wasted cold-open work. Full readers
		// still freeze the same validated snapshot before any geometry can escape.
		return summaryOnly ? record.task : record.task.then(freezeRead);
	}
	/** A map that opens is checked in full, and what an earlier session remembered of it must say the same. If it does not, the file was changed
	 * unseen with the same size and date: its own content replaces the entry, and whoever read the old one is told. */
	private async confirmRemembered(path: string, read: SummaryRead, snapshot: StoredSnapshot): Promise<SummaryRead> {
		const fresh = summarizeStored(snapshot); if (sameMapData(fresh, await read.task)) { read.remembered = false; return read; }
		const renewed: SummaryRead = { file: read.file, mtime: read.mtime, size: read.size, compactOnly: true, task: Promise.resolve(fresh) };
		if (!this.disposed && this.catalog.get(path) === read) { this.contradicted++; this.catalog.set(path, renewed); this.rememberRead(path, renewed); this.emit({ reason: 'external', paths: [path] }); }
		return renewed;
	}
	/** Keeps a completed full check for the next session; a failed one is never kept. */
	private rememberRead(path: string, read: SummaryRead): void {
		if (!this.checks) return;
		const current = () => !this.disposed && this.catalog.get(path) === read && this.vault.getAbstractFileByPath(path) === read.file && read.file.path === path && read.file.stat.mtime === read.mtime && read.file.stat.size === read.size;
		void read.task.then(summary => { if (current()) this.checks?.remember(path, read.mtime, read.size, summary); }, () => { if (current()) this.checks?.forget(path); });
	}
	/** A file the catalog has already listed as a map. Only an Atlas reader takes the wider result. */
	private readRecord(file: TFile): Promise<MapRecordSnapshot> {
		return this.readSnapshot(file).then(snapshot => { if (isAtlasSnapshot(snapshot)) throw new Error('Map changed during read. Reload and review.'); return snapshot; });
	}
	private readSummary(file: TFile): Promise<MapSummary | AtlasSummary> {
		if (this.disposed) return this.readSnapshot(file).then(summarizeStored);
		const known = this.catalog.get(file.path);
		if (known?.file === file && known.mtime === file.stat.mtime && known.size === file.stat.size) return known.task;
		const remembered = this.checks?.recall(file.path, file.stat.mtime, file.stat.size);
		if (remembered) {
			const read: SummaryRead = { file, mtime: file.stat.mtime, size: file.stat.size, compactOnly: true, remembered: true, task: Promise.resolve(freezeRead(remembered)) };
			this.catalog.set(file.path, read); return read.task;
		}
		if (this.readers.usable) {
			const path = file.path;
			const read: SummaryRead = { file, mtime: file.stat.mtime, size: file.stat.size, compactOnly: true, task: Promise.resolve().then(async () => {
				const content = await this.vault.read(file), summary = await this.readers.read(path, content);
				if (this.disposed || this.catalog.get(path) !== read || this.vault.getAbstractFileByPath(path) !== file || file.path !== path || file.stat.mtime !== read.mtime || file.stat.size !== read.size)
					throw new Error('Map changed during read. Reload and review.');
				return summary;
			}) };
			this.catalog.set(path, read); this.rememberRead(path, read); void read.task.catch(() => {}); return read.task;
		}
		void this.readSnapshot(file, true).catch(() => {});
		return this.catalog.get(file.path)!.task;
	}
	/** Fully validated compact catalog. No geometry, original JSON, or writable authority survives here. */
	async summaryInventory(owner: MapsOwnerScope): Promise<{ maps: readonly MapSummary[]; atlas: AtlasSummary | null; issues: MapsInventory['issues'] }> {
		if (this.disposed) throw new Error('Maps is closed.');
		if (this.checks && !this.checks.loaded(owner.folder)) { await this.checks.load(owner.folder); if (this.disposed) throw new Error('Maps is closed.'); }
		this.readers.retain();
		try {
			const folder = this.folder(owner), files = [...(folder?.children ?? [])], maps: MapSummary[] = [], atlases: AtlasSummary[] = [], issues: { path: string; message: string }[] = [];
		const observations: { path: string; file: TFile; read: SummaryRead | undefined }[] = [];
		for (const [path, record] of this.catalog) if (path.slice(0, path.lastIndexOf('/')) === owner.folder && !files.includes(record.file)) { this.catalog.delete(path); this.parsed.delete(path); }
		const batchSize = this.readers.usable ? 2 : 1;
		const readEntry = async (file: (typeof files)[number]) => {
				if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'json') return { file };
				const path = file.path, pending = this.readSummary(file), read = this.catalog.get(path);
				try { return { file, path, read, map: await pending }; }
				catch (error) { return { file, error: error instanceof Error ? error : new Error('Invalid map.') }; }
		};
		const entries = new Array<Awaited<ReturnType<typeof readEntry>>>(files.length); let next = 0;
		const collect = async () => { while (next < files.length) { if (this.disposed) throw new Error('Maps is closed.'); const index = next++; entries[index] = await readEntry(files[index]!); } };
		// Two readers pull the next file as soon as either finishes; results retain folder order.
		await Promise.all(Array.from({ length: Math.min(batchSize, files.length) }, collect));
		this.checks?.settle(owner.folder);
		for (const item of entries) {
			const { file } = item;
			if (file instanceof TFolder && file.name === 'Images') continue;
			if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'json') { issues.push({ path: file.path, message: 'Unexpected entry in the owner Maps folder; review before creating maps.' }); continue; }
			try {
				if ('error' in item && item.error) throw item.error;
				if (!('map' in item) || !item.map) throw new Error('Invalid map.');
				const { path, read, map } = item;
				observations.push({ path, file, read });
				if (map.source === 'atlas') { const refusal = atlasOwnerRefusal(map, owner); if (refusal) throw new Error(refusal); atlases.push(map); continue; }
				if (map.owner.kind !== owner.kind || map.owner.id !== owner.id || !configuredPathContains(owner.loreRoot, map.locationPath))
					throw new Error([...this.loaded.values()].some(item => !item.stale && item.path === file.path) ? 'Map owner scope changed. Reload/review this binding.' : 'Map owner or Location is outside this effective owner scope.');
				maps.push(map);
			} catch (error) { issues.push({ path: file.path, message: error instanceof Error ? error.message : 'Invalid map.' }); }
		}
		if (this.folder(owner) !== folder || (folder?.children.length ?? 0) !== files.length || !files.every(file => folder?.children.includes(file))
			|| observations.some(({ path, file, read }) => !read || this.catalog.get(path) !== read || this.vault.getAbstractFileByPath(path) !== file || file.path !== path || file.stat.mtime !== read.mtime || file.stat.size !== read.size))
			issues.push({ path: owner.folder, message: 'Maps changed during owner preflight. Reload and review.' });
		const ids = new Set<string>(), locations = new Set<string>();
		for (const map of maps) {
			if (ids.has(map.mapId) || locations.has(map.locationPath)) issues.push({ path: map.path, message: 'Duplicate map ID or primary Location map. No competitor will be created.' });
			ids.add(map.mapId); locations.add(map.locationPath);
			}
			issues.push(...atlasIssues(atlases, ids));
			if (!issues.length) for (const map of maps) {
			const prior = this.loaded.get(map.mapId);
			if (prior && prior.path !== map.path && this.vault.getAbstractFileByPath(prior.path)) issues.push({ path: map.path, message: 'Map ID is already loaded from another file.' });
		}
		// The full inventory formerly renewed every live leaf, including unchanged siblings
		// marked stale by a paired write/rollback. Keep that contract for retained maps only.
		const renewed: MapRecordSnapshot[] = [];
		if (!issues.length) for (const map of maps) if (this.references.has(map.mapId) && this.loaded.has(map.mapId)) {
			const file = this.vault.getAbstractFileByPath(map.path);
			if (file instanceof TFile) renewed.push(await this.readRecord(file));
		}
		if (renewed.some(snapshot => !this.readCurrent(snapshot)) || observations.some(({ path, read }) => this.catalog.get(path) !== read))
			issues.push({ path: owner.folder, message: 'Maps changed during owner preflight. Reload and review.' });
		if (!issues.length) for (const snapshot of renewed) this.loaded.set(snapshot.document.mapId, { ...snapshot });
		return freezeRead({ maps, atlas: atlases.length === 1 ? atlases[0]! : null, issues });
		} finally { this.readers.release(); }
		}
		/** Full geometry only for the requested live inputs, after the same complete owner validation. */
	async records(owner: MapsOwnerScope, ids: ReadonlySet<string>): Promise<MapsInventory<MapRecord>> {
		const known = this.contradicted, inventory = await this.summaryInventory(owner), maps: MapRecordSnapshot[] = [];
		for (const summary of inventory.maps) if (ids.has(summary.mapId)) {
			const file = this.vault.getAbstractFileByPath(summary.path);
			if (!(file instanceof TFile)) throw new Error('Map moved during read. Reload and review.');
				let snapshot: MapRecordSnapshot;
				// The owner was checked with an entry this file's content does not bear out: check it again with what the file says.
				try { snapshot = await this.readRecord(file); } catch (error) { if (known !== this.contradicted) return this.records(owner, ids); throw error; }
				if (known !== this.contradicted) return this.records(owner, ids);
				if (snapshot.stale) throw new Error('Map changed during read. Reload and review.');
				maps.push(snapshot);
		}
		return freezeRead({ maps, issues: inventory.issues });
	}
	/** Procedural consumers never receive image data as generated geography. The
	 * complete universal catalog still protects ownership and competing primaries. */
	async documents(owner: MapsOwnerScope, ids: ReadonlySet<string>): Promise<MapsInventory> {
		const inventory = await this.records(owner, ids);
		return freezeRead({ maps: inventory.maps.filter((s): s is MapSnapshot => isGeneratedMap(s.document)), issues: inventory.issues });
	}
	/** A write may complete and then reject, including during rollback. Always discard the derived read before and after it. */
	private async processMap(file: TFile, transform: (content: string) => string): Promise<void> {
		const path = file.path; this.invalidateParsed(path);
		try { await this.vault.process(file, transform); }
		finally { this.changed(path); if (file.path !== path) this.changed(file.path); }
	}
	/** Every map of the owner whole. In a folder with many large maps that is more than Obsidian's window can hold, so no action may use it:
	 * they take the light catalog, and `records` for the maps they concern. It stays as the reference the tests compare those with. */
	async recordInventory(owner: MapsOwnerScope): Promise<MapsInventory<MapRecord>> {
		const folder = this.folder(owner), maps: MapRecordSnapshot[] = [], atlases: Pick<AtlasSummary, 'path' | 'mapId' | 'locations'>[] = [], issues: { path: string; message: string }[] = [];
				const observations: { path: string; file: TFile; read: SummaryRead | undefined }[] = [];
				const files = new Set(folder?.children);
		for (const [path, record] of this.parsed) if (path.slice(0, path.lastIndexOf('/')) === owner.folder && !files.has(record.file)) this.parsed.delete(path);
		const loadedPaths = new Map([...this.loaded.values()].filter(item => !item.stale).map(item => [item.path, item]));
		for (const file of folder?.children ?? []) {
			if (file instanceof TFolder && file.name === 'Images') continue;
			if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'json') { issues.push({ path: file.path, message: 'Unexpected entry in the owner Maps folder; review before creating maps.' }); continue; }
			try {
				const path = file.path, pending = this.readSnapshot(file), read = this.catalog.get(path), snapshot = await pending;
									observations.push({ path, file, read });
									if (isAtlasSnapshot(snapshot)) { const refusal = atlasOwnerRefusal(snapshot.document, owner); if (refusal) throw new Error(refusal); atlases.push({ path, mapId: snapshot.document.mapId, locations: snapshot.document.locations }); continue; }
									const document = snapshot.document;
				if (document.owner.kind !== owner.kind || document.owner.id !== owner.id || !configuredPathContains(owner.loreRoot, document.locationPath)) throw new Error(loadedPaths.has(file.path) ? 'Map owner scope changed. Reload/review this binding.' : 'Map owner or Location is outside this effective owner scope.');
				maps.push(snapshot);
			} catch (error) { issues.push({ path: file.path, message: error instanceof Error ? error.message : 'Invalid map.' }); }
		}
		if (this.folder(owner) !== folder || (folder?.children.length ?? 0) !== files.size || [...files].some(file => !folder?.children.includes(file))
			|| observations.some(({ path, file, read }) => !read || this.catalog.get(path) !== read || this.vault.getAbstractFileByPath(path) !== file || file.path !== path || file.stat.mtime !== read.mtime || file.stat.size !== read.size))
			issues.push({ path: owner.folder, message: 'Maps changed during owner preflight. Reload and review.' });
		const ids = new Set<string>(), locations = new Set<string>();
		for (const snapshot of maps) {
			if (ids.has(snapshot.document.mapId) || locations.has(snapshot.document.locationPath)) issues.push({ path: snapshot.path, message: 'Duplicate map ID or primary Location map. No competitor will be created.' });
			ids.add(snapshot.document.mapId); locations.add(snapshot.document.locationPath);
			}
			issues.push(...atlasIssues(atlases, ids));
			if (!issues.length) for (const snapshot of maps) {
			const prior = this.loaded.get(snapshot.document.mapId);
			if (prior && prior.path !== snapshot.path && this.vault.getAbstractFileByPath(prior.path)) { issues.push({ path: snapshot.path, message: 'Map ID is already loaded from another file.' }); continue; }
			if (this.references.has(snapshot.document.mapId)) this.loaded.set(snapshot.document.mapId, { ...snapshot });
		}
		return Object.freeze({ maps: Object.freeze(maps.map(snapshot => this.stampSnapshot(Object.freeze({ ...snapshot, document: freezeRead(snapshot.document) }), snapshot))), issues: freezeRead(issues) });
	}
	async inventory(owner: MapsOwnerScope): Promise<MapsInventory> {
		const inventory = await this.recordInventory(owner);
		return freezeRead({ maps: inventory.maps.filter((s): s is MapSnapshot => isGeneratedMap(s.document)), issues: inventory.issues });
	}
	async configurationTransition(action: () => Promise<void>, affectedPaths?: readonly string[]): Promise<void> {
		return this.exclusive(async () => {
			this.transitioning = true; this.transitionTouches = new Set(affectedPaths);
			try { await action(); }
			finally {
				this.transitioning = false;
				if (affectedPaths === undefined) {
					for (const [folder, epoch] of this.scopeEpochs) this.scopeEpochs.set(folder, epoch + 1);
					this.parsed.clear(); this.catalog.clear(); for (const snapshot of this.loaded.values()) snapshot.stale = true; this.emit();
				} else if (this.transitionTouches.size) {
					const paths = [...this.transitionTouches];
					for (const [folder, epoch] of this.scopeEpochs) if (mapsChangeAffectsOwner({ reason: 'configuration', paths }, { folder })) this.scopeEpochs.set(folder, epoch + 1);
					for (const path of paths) this.invalidateParsed(path);
					for (const snapshot of this.loaded.values()) if (mapsChangeAffectsOwner({ reason: 'configuration', paths }, { folder: snapshot.path.slice(0, snapshot.path.lastIndexOf('/')) })) snapshot.stale = true;
					this.emit({ reason: 'configuration', paths });
				}
				this.transitionTouches.clear();
			}
		});
	}
	/** Only owner folders affected by this native rename are inspected. Missing Lore bindings remain intact. */
	async renamed(oldPath: string, newPath: string, owners: readonly MapsOwnerScope[]): Promise<void> {
		if (this.transitioning) {
			this.transitionTouches.add(oldPath); this.transitionTouches.add(newPath);
			for (const owner of owners) if (configuredPathContains(owner.loreRoot, oldPath) || configuredPathContains(oldPath, owner.loreRoot)) this.transitionTouches.add(owner.folder);
			return;
		}
		if (oldPath.endsWith('.tmp')) return;
		if ([...this.changeEpochs.keys()].some(path => path.slice(0, path.lastIndexOf('/')).endsWith('/Images') && configuredPathContains(oldPath, path))) { this.changed(oldPath); this.changed(newPath); }
		const imageOwners = owners.filter(owner => oldPath.slice(0, oldPath.lastIndexOf('/')) === `${owner.folder}/Images`
			&& newPath.slice(0, newPath.lastIndexOf('/')) === `${owner.folder}/Images` && validImageFilename(newPath.split('/').pop()));
		if (imageOwners.length) {
			this.changed(oldPath); this.changed(newPath);
			if (imageOwners.length !== 1) throw new Error('Image rename has ambiguous Maps ownership. Relink after reviewing the owner folders.');
			await this.renameImageAsset(imageOwners[0]!, oldPath, newPath); return;
		}
		this.invalidateParsed(oldPath); this.invalidateParsed(newPath);
		const rewritePath = (path: string) => configuredPathContains(oldPath, path) ? newPath + path.slice(oldPath.length) : path;
		let changed = false;
		for (const status of this.geographyStatus.values()) if (configuredPathContains(oldPath, status.folder) || configuredPathContains(status.folder, oldPath)
			|| status.primary.some(item => configuredPathContains(oldPath, item.locationPath)) || status.placements.some(item => configuredPathContains(oldPath, item.lorePath))
							|| status.atlas?.locations.some(item => configuredPathContains(oldPath, item.lorePath))) changed = true;
		for (const snapshot of this.loaded.values()) if (configuredPathContains(oldPath, snapshot.path) || configuredPathContains(oldPath, snapshot.document.locationPath)
			|| snapshot.document.objects.some(object => object.lorePath && configuredPathContains(oldPath, object.lorePath))
			|| isImageMap(snapshot.document) && configuredPathContains(oldPath, imageAssetPath({ folder: snapshot.path.slice(0, snapshot.path.lastIndexOf('/')) }, snapshot.document.image))) { snapshot.path = rewritePath(snapshot.path); snapshot.stale = true; changed = true; }
		if (changed) this.emit({ reason: 'rename', paths: [oldPath, newPath], folders: owners.filter(owner => configuredPathContains(owner.loreRoot, oldPath) || configuredPathContains(oldPath, owner.loreRoot)).map(owner => owner.folder) });
		return this.exclusive(async () => {
			for (const owner of owners) {
				if (!configuredPathContains(owner.loreRoot, oldPath) && !configuredPathContains(oldPath, owner.loreRoot)) continue;
				const folder = this.vault.getAbstractFileByPath(rewritePath(owner.folder)); if (!(folder instanceof TFolder)) continue;
				this.folder({ ...owner, folder: rewritePath(owner.folder), planningRoot: rewritePath(owner.planningRoot) });
				const seen = new Set<string>(), locations = new Set<string>(), entries = [...folder.children];
				const tasks: { file: TFile; path: string; before: string; after: string }[] = [];
				const guards: { path: string; valid: () => boolean }[] = [], written = new Set<string>();
				for (const file of entries) {
					if (file instanceof TFolder && file.name === 'Images') continue;
					if (!(file instanceof TFile) || file.extension !== 'json') throw new Error(`${file.path} needs review before Maps rename repair.`);
					const path = file.path, known = this.catalog.get(path);
					let snapshot: MapRecordSnapshot | undefined;
					const warm = known?.file === file && known.mtime === file.stat.mtime && known.size === file.stat.size;
					const pending = warm ? known.task : this.readSnapshot(file), observedRead = this.catalog.get(path), result = await pending;
					if (this.catalog.get(path) !== observedRead || !observedRead || file.path !== path || this.vault.getAbstractFileByPath(path) !== file
						|| file.stat.mtime !== observedRead.mtime || file.stat.size !== observedRead.size) throw new Error('Maps changed during Lore rename preflight; review unresolved bindings.');
					const stored = 'document' in result ? result.document : result;
					if (stored.source === 'atlas') {
						const paths = stored.locations.map(item => rewritePath(item.lorePath));
						if (seen.has(stored.mapId) || new Set(paths).size !== paths.length || stored.owner.kind !== owner.kind || stored.owner.id !== owner.id
							|| paths.some(item => !configuredPathContains(rewritePath(owner.loreRoot), item))) throw new Error(`${file.path} has ambiguous Maps ownership.`);
						seen.add(stored.mapId);
						if (stored.locations.some(item => rewritePath(item.lorePath) !== item.lorePath)) {
							const held = 'document' in result ? result : await this.readSnapshot(file);
							if (!isAtlasSnapshot(held) || !this.readCurrent(held)) throw new Error('Maps changed during Lore rename preflight; review unresolved bindings.');
							const next = structuredClone(held.document); for (const item of next.locations) item.lorePath = rewritePath(item.lorePath);
							next.revision++; tasks.push({ file, path, before: held.content, after: serializeAtlas(next) });
						}
						const record = this.catalog.get(path);
						guards.push({ path, valid: () => this.vault.getAbstractFileByPath(path) === file && file.path === path
							&& !!record && this.catalog.get(path) === record && record.mtime === file.stat.mtime && record.size === file.stat.size });
						continue;
					}
					if ('document' in result && !isAtlasSnapshot(result)) snapshot = result;
					const doc = 'document' in result && !isAtlasSnapshot(result) ? result.document : (result as MapSummary).hierarchy;
					const locationPath = rewritePath(doc.locationPath);
					if (seen.has(doc.mapId) || locations.has(locationPath) || doc.owner.kind !== owner.kind || doc.owner.id !== owner.id
						|| !configuredPathContains(rewritePath(owner.loreRoot), locationPath)) throw new Error(`${file.path} has ambiguous Maps ownership.`);
					seen.add(doc.mapId); locations.add(locationPath);
					if (locationPath !== doc.locationPath || doc.objects.some(object => object.lorePath && rewritePath(object.lorePath) !== object.lorePath)) {
						// Cold reads are reused even when the cache budget evicts them; warm summaries skip unbound geometry entirely.
						snapshot ??= await this.readRecord(file);
						if (!this.readCurrent(snapshot)) throw new Error('Maps changed during Lore rename preflight; review unresolved bindings.');
						const next = structuredClone(snapshot.document); next.locationPath = rewritePath(next.locationPath);
						for (const object of next.objects) if (object.lorePath) object.lorePath = rewritePath(object.lorePath);
						next.revision++; tasks.push({ file, path, before: snapshot.content, after: serializeMapRecord(next) });
					}
					const record = this.catalog.get(path);
					guards.push({ path, valid: () => this.vault.getAbstractFileByPath(path) === file && file.path === path
						&& !!record && this.catalog.get(path) === record && record.mtime === file.stat.mtime && record.size === file.stat.size });
				}
				const current = (active?: string) => !this.disposed && this.vault.getAbstractFileByPath(folder.path) === folder && folder.children.length === entries.length
					&& entries.every(file => folder.children.includes(file)) && guards.every(guard => written.has(guard.path) || guard.path === active || guard.valid());
				if (!current()) throw new Error('Maps changed during Lore rename preflight; review unresolved bindings.');
				for (const task of tasks) {
					if (!current()) throw new Error('Maps changed during Lore rename preflight; review unresolved bindings.');
					await this.processMap(task.file, observed => {
						if (!current(task.path) || task.file.path !== task.path || this.vault.getAbstractFileByPath(task.path) !== task.file || observed !== task.before)
							throw new Error(`${task.path} changed during Lore rename; review unresolved bindings.`);
						return task.after;
					}); written.add(task.path);
				}
			}
		});
	}
	/** Native rename within the managed folder preserves alignment only after the
	 * exact source proof agrees. Outside moves stay missing and require Relink. */
	private async renameImageAsset(owner: MapsOwnerScope, oldPath: string, newPath: string): Promise<void> {
		return this.exclusive(async () => {
			const catalog = await this.summaryInventory(owner);
			if (catalog.issues.length) throw new Error('Maps inventory needs repair before image rename maintenance.');
			const affected = catalog.maps.filter(m => m.image?.file === oldPath.split('/').pop());
			const tasks: { before: MapSnapshot<ImageMapDocument>; after: ImageMapDocument; attempted: string; sourceCurrent: () => boolean }[] = [];
			let sourceGuard: ReturnType<MapsStorage['imageSourceGuard']> | null = null;
			try {
			for (const entry of affected) {
				const snapshot = (await this.records(owner, new Set([entry.mapId]))).maps[0]; if (!snapshot || !isImageMap(snapshot.document)) throw new Error('Map changed during image rename.');
				const document = structuredClone(snapshot.document); document.image.file = newPath.split('/').pop()!;
				sourceGuard ??= this.imageSourceGuard(owner, document.image); const held = sourceGuard;
				const proof = await readMapImage(this.vault, owner, document.image); document.revision++;
				tasks.push({ before: snapshot as MapSnapshot<ImageMapDocument>, after: document, attempted: serializeMapRecord(document), sourceCurrent: () => proof.current() && held.current() });
			}
			const attempted: typeof tasks = [];
			try {
				for (const task of tasks) {
					const now = await this.summaryInventory(owner);
					if (now.issues.length || !tasks.every(t => this.readCurrent(t.before) || attempted.includes(t)) || !tasks.every(t => t.sourceCurrent())) throw new Error('Map or source changed during image rename.');
					for (const written of attempted) { const file = this.vault.getAbstractFileByPath(written.before.path); if (!(file instanceof TFile) || await this.vault.read(file) !== written.attempted) throw new Error('An already updated map changed during image rename.'); }
					attempted.push(task);
					await this.commitRecord(owner, task.before, task.before, task.after, this.inventoryGuard(now), () => tasks.every(t => t.sourceCurrent()), undefined, true);
				}
			} catch (error) {
				const failures: string[] = [];
				for (const task of attempted.reverse()) try { await this.restoreLocked(task.before, task.attempted); } catch (failure) { failures.push(String(failure)); }
				if (failures.length) {
					await this.repairRecord(owner, { action: 'Image rename', oldPath, newPath, documents: tasks.map(t => ({ path: t.before.path, before: t.before.content, attempted: t.attempted })), failures });
					throw new AggregateError([error, ...failures], 'Image rename maintenance needs repair. Map content and source assets were preserved.');
				}
				throw error;
			}
			} finally { sourceGuard?.release(); }
		});
	}
	async loadRecord(owner: MapsOwnerScope, id: string): Promise<MapRecordSnapshot> {
		const inventory = await this.records(owner, new Set([id]));
		const map = inventory.maps.find(item => item.document.mapId === id);
		if (!map) throw new Error(`Map not found or invalid in this owner Maps folder. ${inventory.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n')}`);
		const catalog = await this.summaryInventory(owner);
		if (catalog.maps.filter(item => item.mapId === id || item.locationPath === map.document.locationPath).length !== 1) throw new Error('Duplicate map ID or primary Location map. Repair before opening.');
		if (!this.readCurrent(map)) throw new Error('Map changed during read. Reload and review.');
		// Invalid siblings block edits, but do not make a surviving valid map unusable for viewing/navigation.
		if (this.references.has(id)) this.loaded.set(id, { ...map }); return this.cloneSnapshot(map);
	}
	async load(owner: MapsOwnerScope, id: string): Promise<MapSnapshot> {
		const snapshot = await this.loadRecord(owner, id);
		if (!isGeneratedMap(snapshot.document)) throw new Error('This primary is an image map; procedural geography is unavailable.');
		return this.stampSnapshot({ ...snapshot, document: snapshot.document }, snapshot);
	}
	async primaryRecord(owner: MapsOwnerScope, path: string): Promise<MapRecordSnapshot | null> {
		const inventory = await this.summaryInventory(owner);
		if (inventory.issues.length) throw new Error(inventory.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
		const summary = inventory.maps.find(item => item.locationPath === path);
		if (!summary) return null;
		const snapshots = await this.records(owner, new Set([summary.mapId])); return snapshots.maps[0] ? this.cloneSnapshot(snapshots.maps[0]) : null;
	}
	async primary(owner: MapsOwnerScope, path: string): Promise<MapSnapshot | null> {
		const snapshot = await this.primaryRecord(owner, path);
		if (!snapshot) return null;
		if (!isGeneratedMap(snapshot.document)) throw new Error('This Location already has an image primary map. Open it instead of generating another.');
		return this.stampSnapshot({ ...snapshot, document: snapshot.document }, snapshot);
	}
	/** Small derived summaries over the read cache; neither is a write authority. */
	private async ownerStatus(owner: MapsOwnerScope): Promise<GeographyStatus> {
		const key = JSON.stringify(owner), cached = this.geographyStatus.get(key); if (cached?.current()) return cached;
		const pending = this.statusReads.get(key); if (pending?.generation === this.statusGeneration) return pending.task;
		const generation = this.statusGeneration;
		const task = (async (): Promise<GeographyStatus> => {
			const inventory = await this.summaryInventory(owner);
			const folder = this.folder(owner), entries = [...(folder?.children ?? [])], records = entries.filter((file): file is TFile => file instanceof TFile).map(file => ({ path: file.path, file, read: this.catalog.get(file.path) }));
			const current = () => this.folder(owner) === folder && (folder?.children.length ?? 0) === entries.length && entries.every(file => folder?.children.includes(file))
				&& records.every(({ path, file, read }) => this.vault.getAbstractFileByPath(path) === file && file.path === path && this.catalog.get(path) === read && read?.mtime === file.stat.mtime && read.size === file.stat.size);
			const status: GeographyStatus = { folder: owner.folder, current, issues: inventory.issues, hierarchy: inventory.maps.map(map => map.hierarchy),
				spatial: inventory.maps.map(map => map.spatial), primary: inventory.maps.map(map => ({ mapId: map.mapId, revision: map.revision, locationPath: map.locationPath, scale: map.scale, ...(map.hierarchy.settlement ? { settlement: map.hierarchy.settlement } : {}) })),
				placements: inventory.maps.flatMap(map => map.placements), atlas: inventory.atlas };
			if (generation === this.statusGeneration && !this.disposed) this.geographyStatus.set(key, status);
			return status;
		})();
		const read = { folder: owner.folder, generation, task }; this.statusReads.set(key, read);
		try { return await task; } finally { if (this.statusReads.get(key) === read) this.statusReads.delete(key); }
	}
	async geographyInfo(owner: MapsOwnerScope, path: string) {
		const status = await this.ownerStatus(owner);
		if (status.issues.length) throw new Error(status.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
		const maps = new Map(status.primary.map(map => [map.mapId, map]));
		return structuredClone({ primary: status.primary.find(item => item.locationPath === path) ?? null, placements: status.placements.filter(item => item.lorePath === path).map(placement => {
			const map = maps.get(placement.mapId)!;
			return { ...placement, scale:map.scale, ...(map.settlement ? { settlement:map.settlement } : {}) };
		}) });
	}
	async hierarchyInfo(owner: MapsOwnerScope): Promise<{ maps: HierarchyMap[]; issues: MapsInventory['issues'] }> {
		const status = await this.ownerStatus(owner); return structuredClone({ maps: status.hierarchy, issues: status.issues });
	}
	/** A binding's continuity state against both accepted documents. Derived on demand and never written; one read per
	 * binding between store changes. */
	continuityInfo(owner: MapsOwnerScope, parentMapId: string, objectId: string): Promise<ContinuityStatus> { return this.continuityRead(owner, parentMapId, objectId).then(read => read.status); }
	private statusTurns: Promise<void> = Promise.resolve();
	/** Links are read one per turn, a frame apart: a map that has just opened is drawn, and input answered, before and between them. Both maps are read after the turn has come, so a status is always of what is stored then. */
	private statusTurn(): Promise<void> { return this.statusTurns = this.statusTurns.then(() => new Promise<void>(resolve => { window.setTimeout(resolve, 16); })); }
	/** The same with whether the parent map was generated around the child map, which decides who renews the link. */
	continuityRead(owner: MapsOwnerScope, parentMapId: string, objectId: string): Promise<{ status: ContinuityStatus; around: boolean }> {
		const key = JSON.stringify([owner, parentMapId, objectId]), known = this.continuityReads.get(key); if (known) return known.task;
		const task = (async (): Promise<{ status: ContinuityStatus; around: boolean }> => {
			await this.statusTurn();
			const catalog = await this.summaryInventory(owner), ids = new Set([parentMapId]);
			const childId = catalog.maps.find(map => map.mapId === parentMapId)?.hierarchy.childMaps.find(binding => binding.objectId === objectId)?.childMapId;
			if (childId) ids.add(childId);
			// The catalog has just compared each file with its read, and replaces that read whenever file, stat or an event says it changed.
			const readOf = (mapId: string | undefined) => { const path = catalog.maps.find(map => map.mapId === mapId)?.path; return path === undefined ? undefined : this.catalog.get(path); }, held = this.continuityAnswers.get(key);
			if (held && !catalog.issues.length && held.childId === childId && held.parent === readOf(parentMapId) && held.child === readOf(childId)) return held.answer;
			this.continuityAnswers.delete(key);
			const maps = (await this.documents(owner, ids)).maps, above = maps.find(map => map.document.mapId === parentMapId), below = maps.find(map => map.document.mapId === childId), parent = above?.document;
			if (!parent) return { status: { state: 'review', reasons: [{ reason: 'footprint-missing' }] }, around: false };
			const answer = { status: linkStatus(parent, objectId, below?.document ?? null), around: !!parent.generator.v2?.protected?.some(block => block.objectId === objectId && block.childMapId === childId) };
			const proof = this.readProofs.get(above), childProof = below && this.readProofs.get(below);
			if (!this.disposed && proof && this.readCurrent(above) && (!childId || childProof && this.readCurrent(below))) {
				if (this.continuityAnswers.size >= 256) this.continuityAnswers.delete(this.continuityAnswers.keys().next().value!);
				this.continuityAnswers.set(key, { parent: proof, childId, child: childProof, answer });
			}
			return answer;
		})();
		this.continuityReads.set(key, { folder: owner.folder, task }); return task;
	}
	/** Every link of one map with its state: the areas it is the parent of, then the area it is the child of. A derived
	 * summary over the shared read cache and the per-binding reads above, on demand; no registry and nothing stored. */
	async continuityReview(owner: MapsOwnerScope, mapId: string): Promise<LinkReview[]> {
		const maps = (await this.documents(owner, new Set([mapId]))).maps, doc = maps.find(map => map.document.mapId === mapId)?.document, out: LinkReview[] = []; if (!doc) return out;
		for (const binding of doc.childMaps) if (binding.continuity && binding.childMapId) {
			const read = await this.continuityRead(owner, mapId, binding.objectId); out.push(linkReview(mapId, binding.objectId, binding.childMapId, 'parent', read.status, read.around));
		}
		const held = doc.generator.v2?.inherited;
		if (held) { const read = await this.continuityRead(owner, held.parentMapId, held.parentObjectId); out.push(linkReview(held.parentMapId, held.parentObjectId, mapId, 'child', read.status, read.around)); }
		return out;
	}
	/** The parent map a linked child shows context of, as the shared read holds it: read-only, and the same object while the
	 * parent file is unchanged, so what is derived from it is derived once. Null when the map has no linked parent. */
	async contextParent(owner: MapsOwnerScope, child: MapDocument): Promise<MapDocument | null> {
		const held = child.generator.v2?.inherited; if (!held) return null;
		const parent = (await this.documents(owner, new Set([held.parentMapId]))).maps.find(map => map.document.mapId === held.parentMapId)?.document, binding = parent?.childMaps.find(item => item.objectId === held.parentObjectId);
		return parent && binding?.childMapId === child.mapId && binding.continuity?.mode === 'linked' ? parent : null;
	}
	async spatialInfo(owner: MapsOwnerScope): Promise<{ maps: SpatialMap[]; issues: MapsInventory['issues'] }> {
		const status = await this.ownerStatus(owner); return structuredClone({ maps: status.spatial, issues: status.issues });
	}
	/** A new empty primary. A Village's is a City-scale map holding its first, unreviewed Village request, so it opens as a Village. */
	async create(owner: MapsOwnerScope, locationPath: string, seed: string, canProceed: () => boolean, scale: MapScale = 'region', village?: VillageRecord): Promise<MapSnapshot> {
		const document = emptyMap(scale, { kind: owner.kind, id: owner.id }, locationPath, seed);
		if (village) { if (scale !== 'city') throw new Error('A Village map is a settlement-scale map.'); document.generator.v2!.village = structuredClone(village); }
		return this.exclusive(() => this.createLocked(owner, document, canProceed));
	}
	/** A standalone City or Village map (Step 7A), generated before it is written: the Location's new primary, holding no link
	 * to any map, so nothing else is written with it. The ordinary new-map guards apply: one primary, no Atlas primary, owner scope. */
	async createStandalone(owner: MapsOwnerScope, document: MapDocument, canProceed: () => boolean): Promise<MapSnapshot> {
		const v2 = document.generator.v2;
		if (document.scale !== 'city' || v2?.recipe.scale !== 'city' || !v2.recipe.local || v2.inherited || document.childMaps.length || !document.layers.length) throw new Error('Only a generated standalone City or Village map is created on its own.');
		return this.exclusive(() => this.createLocked(owner, document, canProceed));
	}
	/** The prepared native decode happens outside the serialized mutation barrier.
	 * Exact source bytes are proved again before any managed asset is attached. */
	async importImage(owner: MapsOwnerScope, locationPath: string, scale: MapScale, prepared: PreparedMapImage, canProceed: () => boolean,
		settlement?: 'village'): Promise<MapSnapshot<ImageMapDocument>> {
		return this.exclusive(async () => {
			const doc: ImageMapDocument = { version: 1, source: 'image', mapId: mapId(), owner: { kind: owner.kind, id: owner.id }, locationPath, scale, revision: 0,
				...(settlement ? { settlement } : {}), image: structuredClone(prepared.asset), bounds: { min: [0, 0], max: [1, 1] }, layers: [], objects: [], childMaps: [],
				views: [{ id: mapId('view'), name: 'Default', visibleLayers: ['pins', 'areas'] }] };
			serializeMapRecord(doc);
			if (await this.primaryRecord(owner, locationPath)) throw new Error('This Location already has a primary map.');
			if (!configuredPathContains(owner.loreRoot, locationPath) || !(this.vault.getAbstractFileByPath(locationPath) instanceof TFile)) throw new Error('Choose existing Location Lore in this owner scope.');
			return this.withImageCopy(owner, prepared, canProceed, assetCurrent => this.createLocked(owner, doc, () => canProceed() && assetCurrent()));
		});
	}
	private async withImageCopy<T>(owner: MapsOwnerScope, prepared: PreparedMapImage, canProceed: () => boolean, commit: (assetCurrent: () => boolean) => Promise<T>): Promise<T> {
		const bytes = prepared.bytes.slice(0), asset = structuredClone(prepared.asset), path = imageAssetPath(owner, asset);
		if (bytes.byteLength !== asset.bytes || await imageByteProof(bytes) !== asset.sha256) throw new Error('Prepared image changed before import.');
		const catalog = await this.summaryInventory(owner); if (catalog.issues.length) throw new Error('Maps inventory needs repair before image import.');
		let root: TFolder | null = null, images: TFolder | null = null, created: TFile | null = null;
		const current = () => canProceed() && !this.disposed;
		try {
			if (!current()) throw new Error('Image import cancelled or scope changed.');
			if (!this.folder(owner)) root = await this.vault.createFolder(owner.folder);
			if (!managedImagesFolder(this.vault, owner)) images = await this.vault.createFolder(`${owner.folder}/Images`);
			const folder = managedImagesFolder(this.vault, owner);
			if (!folder || folder.children.some(f => f.name.toLowerCase() === asset.file.toLowerCase())) throw new Error('The image destination already exists. Choose the image again; nothing was overwritten.');
			if (!current()) throw new Error('Image import cancelled or scope changed.');
			// Only a successful native create supplies an identity safe to clean up.
			try { created = await this.vault.createBinary(path, bytes); }
			catch (error) { throw new AggregateError([error], `Image copy failed. An unattached asset may remain at ${path}; no ambiguous file was removed.`); }
			const held = created, { mtime, size } = created.stat, epoch = this.changeEpochs.get(path) ?? 0;
			this.changeEpochs.set(path, epoch);
			if (!current() || this.vault.getAbstractFileByPath(path) !== created || await imageByteProof(await this.vault.readBinary(created)) !== asset.sha256 || this.changeEpochs.get(path) !== epoch) throw new Error('Image changed before map commit.');
			const result = await commit(() => this.vault.getAbstractFileByPath(path) === held && held.path === path && held.stat.mtime === mtime && held.stat.size === size && this.changeEpochs.get(path) === epoch);
			return result;
		} catch (error) {
			try {
				if (created) {
					const observed = await this.summaryInventory(owner);
					if (observed.issues.length || observed.maps.some(map => map.image?.file === asset.file)) throw new Error(`A map may still reference the attempted asset; preserved for recovery at ${path}.`);
					const guard = this.inventoryGuard(observed);
					if (this.vault.getAbstractFileByPath(path) !== created || await imageByteProof(await this.vault.readBinary(created)) !== asset.sha256) throw new Error(`The attempted asset changed; preserved for recovery at ${path}.`);
					if (!guard()) throw new Error(`Maps changed during asset cleanup; preserved at ${path}.`);
					await this.discard(created);
				}
				if (images && !images.children.length && this.vault.getAbstractFileByPath(images.path) === images) await this.discard(images);
				if (root && !root.children.length && this.vault.getAbstractFileByPath(root.path) === root) await this.discard(root);
			} catch (failure) { throw new AggregateError([error, failure], `Image import failed; review ${path}. ${String(failure)}`); }
			throw error;
		} finally { this.changeEpochs.delete(path); }
	}
	async saveImage(owner: MapsOwnerScope, expected: MapSnapshot<ImageMapDocument>, proposed: ImageMapDocument, canProceed: () => boolean = () => true): Promise<MapSnapshot<ImageMapDocument>> {
		return this.exclusive(() => this.saveImageLocked(owner, expected, proposed, canProceed));
	}
	/** Existing multi-file Lore transactions already own the serialized queue. */
	async saveRecordLocked(owner: MapsOwnerScope, expected: MapRecordSnapshot, proposed: MapRecord, canProceed: () => boolean, transactionGuard?: () => boolean, note?: Pick<NoteChange, 'kind' | 'replaces'>): Promise<MapRecordSnapshot> {
		if (isImageMap(proposed)) {
			if (!isImageMap(expected.document)) throw new Error('Ordinary Lore placement cannot change map source.');
			return this.saveImageLocked(owner, expected as MapSnapshot<ImageMapDocument>, proposed, canProceed, transactionGuard);
		}
		if (isImageMap(expected.document)) throw new Error('Ordinary Lore placement cannot change map source.');
		return this.saveConnectedLocked(owner, expected as MapSnapshot, proposed, transactionGuard ? () => canProceed() && transactionGuard() : canProceed, note);
	}
	/** What an action that replaces the source or the ground of a map asks first: the map as it is stored now, and why `rule` refuses it.
	 * The light catalog says which maps name this one, and only those are read whole, one after another and in the order of the folder, until one
	 * refuses. All maps of an owner at once can take more memory than Obsidian's window has. */
	async sourceAudit(owner: MapsOwnerScope, selected: MapRecord, rule: (selected: MapRecord, maps: readonly MapRecord[]) => string | null): Promise<{ catalog: { readonly maps: readonly MapSummary[]; readonly issues: MapsInventory['issues'] }; current: MapRecordSnapshot | undefined; refusal: string | null }> {
		const id = selected.mapId, current = (await this.records(owner, new Set([id]))).maps[0], catalog = await this.summaryInventory(owner), naming = catalog.maps.filter(map => namesMap(map, id));
		// As a load does: a leaf's map that was just read and is unchanged counts as current, also when that leaf had not loaded it itself.
		if (current && !catalog.issues.length && this.references.has(id) && this.readCurrent(current)) this.loaded.set(id, { ...current });
		let refusal = rule(selected, []); if (catalog.issues.length || refusal) return { catalog, current, refusal };
		for (const map of catalog.maps) if (map.mapId === id || naming.includes(map)) {
			const document = map.mapId === id ? current?.document : (await this.records(owner, new Set([map.mapId]))).maps[0]?.document;
			if (!document) throw new Error('Maps changed while they were read. Reload and review.');
			refusal = rule(selected, [document]); if (refusal) return { catalog, current, refusal };
		}
		if (!naming.length) return { catalog, current, refusal };
		// Reading those took time: the answer holds only if the same maps still name this one, in the same way.
		const last = await this.summaryInventory(owner);
		if (!last.issues.length && !sameMapData(last.maps.filter(map => namesMap(map, id)), naming)) throw new Error('Maps changed while they were read. Reload and review.');
		return { catalog: last, current, refusal };
	}
	/** Deliberate source conversion/replacement only; ordinary saves cannot cross
	 * this gate. Event assignments and old assets are never rewritten or deleted. */
	async switchSource<D extends MapRecord>(owner: MapsOwnerScope, expected: MapRecordSnapshot, proposed: D, canProceed: () => boolean, prepared?: PreparedMapImage): Promise<MapSnapshot<D>> {
		return this.exclusive(async () => {
			const source = isImageMap(expected.document) ? this.imageSourceGuard(owner, expected.document.image) : null;
			const currentSource = () => canProceed() && (!source || source.current());
			try {
				const audit = async () => {
					const { catalog, current, refusal } = await this.sourceAudit(owner, expected.document, imageConversionRefusal);
					if (catalog.issues.length || !current || !this.readCurrent(current) || current.path !== expected.path || current.content !== expected.content || !this.scopeCurrent(expected)) throw new Error('Maps changed or inventory needs repair. Reload and review the conversion.');
					if (refusal) throw new Error(refusal);
					if (proposed.mapId !== expected.document.mapId || proposed.locationPath !== expected.document.locationPath || proposed.scale !== expected.document.scale
						|| !sameMapData(proposed.owner, expected.document.owner)) throw new Error('Source conversion must preserve primary map identity.');
					if (!isImageMap(proposed) && proposed.scale === 'city') throw new Error('A procedural City or Village requires its ordinary guarded Region-anchor creation flow.');
					return { catalog, current };
				};
				await audit(); serializeMapRecord(proposed);
				const accept = async (assetCurrent: () => boolean = () => true) => {
					const { catalog, current } = await audit(), document = structuredClone(proposed); document.revision = expected.document.revision + 1;
					return this.commitRecord(owner, expected, current, document, this.inventoryGuard(catalog), () => currentSource() && assetCurrent(), undefined, true);
				};
				if (prepared) {
					if (!isImageMap(proposed) || !sameMapData({ ...proposed.image, id: prepared.asset.id }, prepared.asset)) throw new Error('The replacement asset does not match its reviewed source.');
					return await this.withImageCopy(owner, prepared, currentSource, accept);
				}
				if (isImageMap(proposed)) throw new Error('Choose and validate a replacement image before switching source.');
				return await accept();
			} finally { source?.release(); }
		});
	}
	private async saveImageLocked(owner: MapsOwnerScope, expected: MapSnapshot<ImageMapDocument>, proposed: ImageMapDocument, canProceed: () => boolean, transactionGuard?: () => boolean): Promise<MapSnapshot<ImageMapDocument>> {
		const sourceGuard = this.imageSourceGuard(owner, expected.document.image);
		try {
			const catalog = await this.summaryInventory(owner), records = await this.records(owner, new Set([expected.document.mapId])), current = records.maps[0];
			if (catalog.issues.length || records.issues.length || !current || !isImageMap(current.document)) throw new Error('Image map inventory needs repair.');
			if (!this.scopeCurrent(expected) || !this.readCurrent(current) || current.path !== expected.path || current.content !== expected.content || current.document.revision !== expected.document.revision) throw new Error('Map changed externally or in another leaf. Reload and review.');
			if (proposed.mapId !== expected.document.mapId || proposed.locationPath !== expected.document.locationPath || proposed.scale !== expected.document.scale
				|| proposed.settlement !== expected.document.settlement || !sameMapData(proposed.owner, expected.document.owner) || !sameMapData(proposed.image, expected.document.image)) throw new Error('Map/source identity cannot change through an ordinary save.');
			const document = structuredClone(proposed); document.revision = expected.document.revision + 1;
			return await this.commitRecord(owner, expected, current, document, this.inventoryGuard(catalog), () => sourceGuard.current() && canProceed(), transactionGuard, true);
		} finally { sourceGuard.release(); }
	}
	/** Operation-local native notification proof, using the existing epoch authority.
	 * No image file is resolved, scanned or decoded by registering it. */
	imageSourceGuard(owner: MapsOwnerScope, image: MapImageAsset): { current: () => boolean; release: () => void } {
		const path = imageAssetPath(owner, image), previous = this.changeEpochs.get(path), epoch = previous ?? 0; this.changeEpochs.set(path, epoch);
		return { current: () => !this.disposed && this.changeEpochs.get(path) === epoch, release: () => { if (previous === undefined) this.changeEpochs.delete(path); } };
	}
	private async createLocked<D extends MapRecord>(owner: MapsOwnerScope, document: D, canProceed: () => boolean, prepared?: Readonly<{ document: D; content: string }>): Promise<MapSnapshot<D>> {
		const locationPath = document.locationPath;
		if (await this.primaryRecord(owner, locationPath)) throw new Error('This Location already has a primary map.');
		if ((await this.summaryInventory(owner)).atlas?.locations.some(item => item.primary && item.lorePath === locationPath)) throw new Error('This Location uses the Atlas as its primary map. Remove that choice before creating another.');
		if (!configuredPathContains(owner.loreRoot, locationPath) || !(this.vault.getAbstractFileByPath(locationPath) instanceof TFile)) throw new Error('Choose existing Location Lore in this owner scope.');
		if (document.owner.kind !== owner.kind || document.owner.id !== owner.id) throw new Error('Map owner changed before creation.');
		// A child transaction has already validated/packed this private before image. Async preflight may change
		// the caller's document, so reuse bytes only after exact comparison; otherwise run the original serializer.
		const content = prepared && sameMapData(document, prepared.document) ? prepared.content : serializeMapRecord(document);
		const path = `${owner.folder}/${document.mapId}.json`;
		await this.writeNewMap(owner, path, content, canProceed);
		const snapshot = this.stampSnapshot({ path, content, document: this.references.has(document.mapId) ? structuredClone(document) : document, stale: false }) as MapSnapshot<D>; this.acceptReferenced(snapshot); this.emit({ reason: 'write', paths: [path] }); return this.cloneSnapshot(snapshot);
		}
		/** Only the exact attempted bytes, and a folder this attempt created, are ever removed. */
		private async writeNewMap(owner: MapsOwnerScope, path: string, content: string, canProceed: () => boolean): Promise<void> {
		let createdFolder: TFolder | null = null;
		try {
			if (!canProceed() || this.disposed) throw new Error('Map creation cancelled or scope changed.');
			if (!this.folder(owner)) createdFolder = await this.vault.createFolder(owner.folder);
			if (!canProceed() || this.disposed) throw new Error('Map creation cancelled or scope changed.');
			await this.vault.create(path, content);
			if (!canProceed() || this.disposed) throw new Error('Map creation cancelled or scope changed.');
		} catch (error) {
			try {
				const attempted = this.vault.getAbstractFileByPath(path);
				if (attempted) {
					if (!(attempted instanceof TFile) || await this.vault.read(attempted) !== content) throw new Error('The attempted map has changed; it was preserved for review.');
					await this.discard(attempted);
				}
				if (createdFolder && !createdFolder.children.length && this.vault.getAbstractFileByPath(createdFolder.path) === createdFolder) await this.discard(createdFolder);
			} catch (failure) { throw new AggregateError([error, failure], `Map creation failed and needs review at ${path}. ${failure instanceof Error ? failure.message : 'Cleanup failed.'}`); }
			throw error;
			}
			}
			/** The owner's one Atlas with its read proof, or null before the first placement. A valid Atlas stays readable
			* beside invalid siblings, as a map does; a missing one with issues may be the invalid file itself. */
			async atlas(owner: MapsOwnerScope): Promise<AtlasSnapshot | null> {
			const inventory = await this.summaryInventory(owner);
			if (!inventory.atlas) { if (inventory.issues.some(issue => !inventory.maps.some(map => map.path === issue.path))) throw new Error(inventory.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n')); return null; }
			return this.readAtlas(inventory.atlas);
			}
			private async readAtlas(summary: AtlasSummary): Promise<AtlasSnapshot> {
			const file = this.vault.getAbstractFileByPath(summary.path);
			if (!(file instanceof TFile)) throw new Error('Map moved during read. Reload and review.');
			const snapshot = await this.readSnapshot(file);
			if (!isAtlasSnapshot(snapshot) || snapshot.stale) throw new Error('Map changed during read. Reload and review.');
			return this.cloneSnapshot(snapshot);
			}
			async atlasInfo(owner: MapsOwnerScope, lorePath: string): Promise<AtlasLocationInfo | null> {
			const status = await this.ownerStatus(owner);
			if (status.issues.length) throw new Error(status.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
			const summary = status.atlas, item = summary?.locations.find(location => location.lorePath === lorePath);
			if (!summary || !item) return null;
			const focus = summary.placed.includes(lorePath) ? atlasLocation((await this.readAtlas(summary)).document, lorePath)?.focus ?? null : null;
			return { mapId: summary.mapId, id: item.id, primary: item.primary, focus };
			}
			/** Whether this Location has a map worth warning about: one a source has filled, or that another map links to. */
			async holdsOwnMap(owner: MapsOwnerScope, lorePath: string): Promise<boolean> {
				const catalog = await this.summaryInventory(owner), own = catalog.maps.find(map => map.locationPath === lorePath);
				return !!own && !(await this.unusedFrame(owner, catalog.maps, own));
			}
			private async unusedFrame(owner: MapsOwnerScope, maps: readonly MapSummary[], own: MapSummary): Promise<MapRecordSnapshot | null> {
				if (maps.some(map => map.hierarchy.childMaps.some(binding => binding.childMapId === own.mapId))) return null;
				const snapshot = (await this.records(owner, new Set([own.mapId]))).maps[0];
				return snapshot && isUnusedMapFrame(snapshot.document) ? snapshot : null;
			}
			/** Places a Location, creating the owner's Atlas on first use. As primary it replaces an unused map frame; a filled map stays. */
			placeOnAtlas(owner: MapsOwnerScope, lorePath: string, focus: AtlasFocus, primary: boolean, canProceed: () => boolean, firstBasemap?: AtlasBasemap): Promise<AtlasSnapshot> {
			if (!configuredPathContains(owner.loreRoot, lorePath) || !(this.vault.getAbstractFileByPath(lorePath) instanceof TFile)) return Promise.reject(new Error('Choose existing Location Lore in this owner scope.'));
			return this.changeAtlas(owner, document => withAtlasPlacement(document, lorePath, focus, primary), canProceed, primary ? lorePath : null, firstBasemap ?? true);
			}
			/** Refuses before the first placement: choosing a picture never creates an Atlas. The leaf holds that choice until then. */
			setAtlasBasemap(owner: MapsOwnerScope, basemap: AtlasBasemap | null, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasBasemap(document, basemap), canProceed);
			}
			/** Applying a drawn shape is as explicit as a placement, so it may create the owner's Atlas too. */
			setAtlasArea(owner: MapsOwnerScope, area: AtlasArea, expected: AtlasArea | null, canProceed: () => boolean, firstBasemap?: AtlasBasemap): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasArea(document, area, expected), canProceed, null, firstBasemap ?? true);
			}
			linkAtlasArea(owner: MapsOwnerScope, area: AtlasArea, lorePath: string, loreKind: string, canProceed: () => boolean): Promise<AtlasSnapshot> {
			if (!configuredPathContains(owner.loreRoot, lorePath) || !(this.vault.getAbstractFileByPath(lorePath) instanceof TFile)) return Promise.reject(new Error('Choose existing Location Lore in this owner scope.'));
			return this.changeAtlas(owner, document => withAtlasAreaLink(document, area, lorePath, loreKind), canProceed);
			}
			unlinkAtlasArea(owner: MapsOwnerScope, area: AtlasArea, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasAreaUnlinked(document, area), canProceed);
			}
			removeAtlasArea(owner: MapsOwnerScope, area: AtlasArea, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withoutAtlasArea(document, area), canProceed);
			}
			setAtlasRoute(owner: MapsOwnerScope, route: AtlasRoute, expected: AtlasRoute | null, canProceed: () => boolean, firstBasemap?: AtlasBasemap): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasRoute(document, route, expected), canProceed, null, firstBasemap ?? true);
			}
			removeAtlasRoute(owner: MapsOwnerScope, route: AtlasRoute, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withoutAtlasRoute(document, route), canProceed);
			}
	setAtlasIcon(owner: MapsOwnerScope, location: AtlasLocation, icon: string | null, canProceed: () => boolean): Promise<AtlasSnapshot> {
		return this.changeAtlas(owner, document => {
			const target = document.locations.find(l => l.id === location.id);
			if (!target || target.lorePath !== location.lorePath || target.icon !== location.icon) throw new Error('This pin changed. Review its icon again.');
			const next = structuredClone(document), item = next.locations.find(l => l.id === location.id)!;
			if (icon) item.icon = icon; else delete item.icon;
			return next;
		}, canProceed);
	}
	removeAtlasContent(owner: MapsOwnerScope, expected: AtlasDocument, kind: 'routes' | 'locations' | 'areas', canProceed: () => boolean): Promise<AtlasSnapshot> {
		return this.changeAtlas(owner, document => {
			if (JSON.stringify(document) !== JSON.stringify(expected)) throw new Error('Atlas changed. Review removal again.');
			let next = structuredClone(document);
			if (kind === 'locations') for (const location of document.locations) next = withoutAtlasLocation(next, location.lorePath);
			else delete next[kind];
			return next;
		}, canProceed);
	}
			setAtlasView(owner: MapsOwnerScope, view: AtlasView, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasView(document, view), canProceed);
			}
			setAtlasPrimary(owner: MapsOwnerScope, lorePath: string, primary: boolean, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasPrimary(document, lorePath, primary), canProceed, primary ? lorePath : null);
			}
			unplaceFromAtlas(owner: MapsOwnerScope, lorePath: string, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withAtlasUnplaced(document, lorePath), canProceed);
			}
			removeFromAtlas(owner: MapsOwnerScope, lorePath: string, canProceed: () => boolean): Promise<AtlasSnapshot> {
			return this.changeAtlas(owner, document => withoutAtlasLocation(document, lorePath), canProceed);
			}
			/** Inventory refusals, the serialized barrier and an exact-byte final write, as any other map save. */
			/** `create` allows a first write, optionally starting on a basemap style chosen before there was an Atlas to hold it. */
			private changeAtlas(owner: MapsOwnerScope, change: (document: AtlasDocument) => AtlasDocument, canProceed: () => boolean, primaryOf: string | null = null, create: boolean | AtlasBasemap = false): Promise<AtlasSnapshot> {
			return this.exclusive(async () => {
			const catalog = await this.summaryInventory(owner);
			if (catalog.issues.length) throw new Error(catalog.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
			const own = primaryOf ? catalog.maps.find(map => map.locationPath === primaryOf) : undefined, frame = own ? await this.unusedFrame(owner, catalog.maps, own) : null;
			if (!catalog.atlas) {
				if (!create) throw new Error('This owner has no Atlas yet.');
				const empty = emptyAtlas(owner), document = change(create === true ? empty : withAtlasBasemap(empty, create)), content = serializeAtlas(document), path = `${owner.folder}/${document.mapId}.json`;
				await this.writeNewMap(owner, path, content, canProceed);
				const created: AtlasSnapshot = this.stampSnapshot({ path, content, document, stale: false });
				if (frame) await this.replaceFrame(owner, frame, async () => {
					const file = this.vault.getAbstractFileByPath(path);
					if (file instanceof TFile && await this.vault.read(file) === content) await this.discard(file);
					this.changed(path);
				});
				this.emit({ reason: 'write', paths: [path] }); return this.cloneSnapshot(created);
			}
			const expected = await this.readAtlas(catalog.atlas), proposed = structuredClone(change(expected.document)); proposed.revision = expected.document.revision + 1;
			if (!this.readCurrent(expected)) throw new Error('Map changed during read. Reload and review.');
			const content = serializeAtlas(proposed), file = this.vault.getAbstractFileByPath(expected.path), guard = this.inventoryGuard({ maps: [...catalog.maps, expected] });
			if (!(file instanceof TFile) || !this.folder(owner)?.children.includes(file)) throw new Error('The Atlas moved outside its owner folder.');
			let attempted = false;
			try {
				await this.processMap(file, observed => {
					if (!guard() || !canProceed() || this.disposed || !this.scopeCurrent(expected) || observed !== expected.content) throw new Error('Atlas save cancelled or the Atlas changed. Reload and review.');
					attempted = true; return content;
				});
				if (!canProceed() || this.disposed) throw new Error('Atlas save cancelled before acceptance.');
			} catch (error) {
				if (attempted) {
					try { await this.restoreLocked(expected, content); }
					catch (failure) {
						if (await this.vault.read(file) !== expected.content) {
							await this.repairRecord(owner, { action: 'Atlas edit rollback', path: expected.path, before: expected.content, attempted: content, observed: await this.vault.read(file), failure: String(failure) });
							throw new Error(`Atlas edit failed and rollback needs repair. Later edits were preserved. ${String(failure)}`);
						}
					}
				}
				throw error;
			}
			const saved: AtlasSnapshot = this.stampSnapshot({ path: expected.path, content, document: proposed, stale: false });
			if (frame) await this.replaceFrame(owner, frame, () => this.restoreLocked(expected, content));
			this.emit({ reason: 'write', paths: [saved.path] }); return this.cloneSnapshot(saved);
			});
			}
			/** The Atlas already holds the Location, so a frame that changed since is simply kept. A frame that can't be removed
	 * undoes the Atlas write: the Location must never end up with neither, or with a half-made choice. */
	private async replaceFrame(owner: MapsOwnerScope, frame: MapRecordSnapshot, undo: () => Promise<void>): Promise<void> {
		const file = this.vault.getAbstractFileByPath(frame.path);
		if (!(file instanceof TFile) || await this.vault.read(file) !== frame.content) return;
		try { await this.discard(file); this.changed(frame.path); }
		catch (error) {
			try { await undo(); }
			catch (failure) {
				await this.repairRecord(owner, { action: 'Atlas source change', frame: frame.path, failure: String(failure) });
				throw new AggregateError([error, failure], 'The atlas was saved but the unused map could not be removed, and undoing that needs repair.');
			}
			throw error;
		}
	}
	/** Explicit and exact: another edit since this was read refuses. Lore, other maps and journeys are untouched. */
			removeAtlas(owner: MapsOwnerScope, canProceed: () => boolean): Promise<void> {
			return this.exclusive(async () => {
			const catalog = await this.summaryInventory(owner);
			if (catalog.issues.length) throw new Error(catalog.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
			if (!catalog.atlas) throw new Error('This owner has no Atlas.');
			const expected = await this.readAtlas(catalog.atlas), file = this.vault.getAbstractFileByPath(expected.path);
			if (!(file instanceof TFile) || await this.vault.read(file) !== expected.content || !canProceed() || this.disposed) throw new Error('The Atlas changed. Reload and review.');
			await this.discard(file); this.changed(expected.path); this.emit({ reason: 'write', paths: [expected.path] });
			});
			}
	/** Explicit map removal owns all necessary detach/unlink edits. The Lore, managed image and surviving geography stay intact. */
	removeMap(owner: MapsOwnerScope, expected: MapRecordSnapshot, canProceed: () => boolean): Promise<void> {
		return this.exclusive(async () => {
			const id = expected.document.mapId, current = (await this.records(owner, new Set([id]))).maps[0], catalog = await this.summaryInventory(owner);
			if (catalog.issues.length || !current || current.path !== expected.path || current.content !== expected.content || !this.scopeCurrent(expected)) throw new Error('Maps changed or need repair. Reload and review removal.');
			// Only the maps that name this one can need an edit. They are read whole one after another, and of each only its text is kept.
			const naming = catalog.maps.filter(map => namesMap(map, id)), others = catalog.maps.filter(map => map.mapId !== id && !naming.includes(map)).map(map => map.path), untouched = this.filesGuard(others);
			try {
				const tasks: { before: Pick<MapRecordSnapshot, 'path' | 'content'>; after: string }[] = [], files: { path: string; content: string; file: unknown }[] = [];
				const hold = ({ path, content }: Pick<StoredSnapshot, 'path' | 'content'>) => { files.push({ path, content, file: this.vault.getAbstractFileByPath(path) }); }; hold(current);
				for (const summary of naming) {
					const read = await this.records(owner, new Set([summary.mapId])), before = read.maps[0];
					if (read.issues.length || !before) throw new Error('Maps changed or need repair. Reload and review removal.');
					hold(before);
					let next = structuredClone(before.document), touched = false;
					for (const binding of [...next.childMaps]) if (binding.childMapId === id) {
						if (!isImageMap(next) && binding.continuity?.mode === 'linked') next = planDetach(next, binding.objectId, null).parent;
						next.childMaps = next.childMaps.filter(b => b.objectId !== binding.objectId); touched = true;
					}
					if (!isImageMap(next) && next.generator.v2?.inherited?.parentMapId === id) { next = planRelease(next); touched = true; }
					if (touched) { next.revision = before.document.revision + 1; tasks.push({ before: { path: before.path, content: before.content }, after: serializeMapRecord(next) }); }
				}
				const atlas = await this.atlas(owner); if (atlas) hold(atlas);
				const folder = this.folder(owner), entries = [...(folder?.children ?? [])];
				const attempted: typeof tasks = []; let deleting = false, accepted = false;
				const check = async () => {
					if (!canProceed() || this.disposed || !this.scopeCurrent(expected) || !untouched.current() || this.folder(owner) !== folder || folder?.children.length !== entries.length || entries.some(f => !folder?.children.includes(f))) throw new Error('Map removal cancelled or owner contents changed.');
					for (const { path, content, file } of files) {
						const bytes = attempted.find(t => t.before.path === path)?.after ?? content;
						if (!(file instanceof TFile) || this.vault.getAbstractFileByPath(path) !== file || await this.vault.read(file) !== bytes) throw new Error('A map changed during removal. Reload and review.');
					}
				};
				/** No other map may name the removed one, whatever the catalog holds: the text of each file is asked once more, one after another and without keeping it. */
				const unnamed = async () => {
					const quoted = JSON.stringify(id), link = new RegExp(`"(?:child|parent)MapId"\\s*:\\s*${quoted.replace(/[\\^$.*+?()[\]{}|]/gu, '\\$&')}`, 'u');
					for (const path of others) {
						const file = this.vault.getAbstractFileByPath(path), content = file instanceof TFile ? await this.vault.read(file) : null;
						if (content === null || content.includes(quoted) && link.test(content)) { this.changed(path); throw new Error('A map changed during removal. Reload and review.'); }
					}
				};
				this.synchronizingLocations = true;
				try {
					await check();
					for (const task of tasks) {
						await check(); const file = this.vault.getAbstractFileByPath(task.before.path); if (!(file instanceof TFile)) throw new Error('A linked map disappeared.');
						attempted.push(task);
						await this.processMap(file, observed => { if (!canProceed() || this.disposed || observed !== task.before.content) throw new Error('Linked map changed or removal cancelled.'); return task.after; });
					}
					await unnamed(); await check(); const file = this.vault.getAbstractFileByPath(expected.path); if (!(file instanceof TFile)) throw new Error('Map disappeared.');
					deleting = true; await this.discard(file);
					if (this.vault.getAbstractFileByPath(expected.path) || !canProceed() || this.disposed) throw new Error('Map removal did not finish or was cancelled before acceptance.');
					accepted = true;
				} catch (error) {
					const failures: string[] = [];
					if (deleting && !this.vault.getAbstractFileByPath(expected.path)) {
						try { await this.vault.create(expected.path, expected.content); } catch (failure) { failures.push(String(failure)); }
					}
					else if (deleting) {
						const file = this.vault.getAbstractFileByPath(expected.path);
						if (!(file instanceof TFile) || file !== files.find(f => f.path === expected.path)?.file || await this.vault.read(file) !== expected.content) failures.push('The removed map was replaced or edited during failure; that later file was preserved.');
					}
					for (const task of [...attempted].reverse()) {
						try { await this.restoreLocked(task.before, task.after); } catch (failure) { failures.push(String(failure)); }
					}
					for (const { path } of files) this.changed(path);
					if (failures.length) {
						const documents = await Promise.all([{ path: expected.path, before: expected.content, attempted: null }, ...attempted.map(t => ({ path: t.before.path, before: t.before.content, attempted: t.after }))].map(async record => {
							const file = this.vault.getAbstractFileByPath(record.path); return { ...record, observed: file instanceof TFile ? await this.vault.read(file).catch(() => 'Unreadable after rollback') : null };
						}));
						await this.repairRecord(owner, { action: 'Remove map rollback', documents, failures }); throw new AggregateError([error, ...failures], 'Map removal failed; rollback needs repair. Later edits were preserved.');
					}
					throw error;
				} finally {
					this.synchronizingLocations = false;
					if (!accepted) this.emit({ reason: 'synchronize', paths: catalog.maps.map(map => map.path) });
				}
				const paths = [expected.path, ...tasks.map(t => t.before.path)]; for (const path of paths) this.changed(path);
				this.loaded.delete(id); this.emit({ reason: 'synchronize', paths, removed: { mapId: id, locationPath: expected.document.locationPath, scale: expected.document.scale, village: isImageMap(expected.document) ? expected.document.settlement === 'village' : !!expected.document.generator.v2?.village } });
			} finally { untouched.release(); }
		});
	}
	/** Holds while none of these files is replaced, edited or reported as changed. Writes to other files of the folder leave it standing, unlike `inventoryGuard`. */
	private filesGuard(paths: readonly string[]): { current: () => boolean; release: () => void } {
		const held = paths.map(path => { const file = this.vault.getAbstractFileByPath(path), previous = this.changeEpochs.get(path), epoch = previous ?? 0; this.changeEpochs.set(path, epoch);
			return { path, file, previous, epoch, mtime: file instanceof TFile ? file.stat.mtime : -1, size: file instanceof TFile ? file.stat.size : -1 }; });
		return { current: () => !this.disposed && held.every(({ path, file, epoch, mtime, size }) => this.changeEpochs.get(path) === epoch && file instanceof TFile && this.vault.getAbstractFileByPath(path) === file && file.path === path && file.stat.mtime === mtime && file.stat.size === size),
			release: () => { for (const { path, previous } of held) if (previous === undefined) this.changeEpochs.delete(path); } };
	}
	private inventoryGuard(inventory: { readonly maps: readonly { readonly path: string }[] }): () => boolean {
		const folders = [...new Set(inventory.maps.map(snapshot => snapshot.path.slice(0, snapshot.path.lastIndexOf('/'))))].map(path => {
			const folder = this.vault.getAbstractFileByPath(path);
			const epoch = this.changeEpochs.get(path) ?? 0; this.changeEpochs.set(path, epoch);
			return { path, folder, epoch, entries: folder instanceof TFolder ? [...folder.children] : [] };
		});
		const records = inventory.maps.map(snapshot => {
			const file = this.vault.getAbstractFileByPath(snapshot.path);
			return { path: snapshot.path, file, mtime: file instanceof TFile ? file.stat.mtime : -1, size: file instanceof TFile ? file.stat.size : -1 };
		});
		return () => !this.disposed && folders.every(record => this.changeEpochs.get(record.path) === record.epoch && this.vault.getAbstractFileByPath(record.path) === record.folder
			&& record.folder instanceof TFolder && record.folder.children.length === record.entries.length && record.entries.every(file => record.folder instanceof TFolder && record.folder.children.includes(file)))
			&& records.every(record => this.vault.getAbstractFileByPath(record.path) === record.file
			&& record.file instanceof TFile && record.file.stat.mtime === record.mtime && record.file.stat.size === record.size);
	}
	private validateChild(owner: MapsOwnerScope, inventory: MapsInventory<MapRecord>, expected: MapRecordSnapshot, objectId: string, child: MapRecordSnapshot, hierarchy: readonly HierarchyMap[] = hierarchyMaps(inventory.maps.map(map => map.document))): void {
		if (inventory.issues.length) throw new Error('Maps inventory needs repair before binding.');
		const current = inventory.maps.find(map => map.document.mapId === expected.document.mapId);
		if (!current || current.path !== expected.path || current.content !== expected.content) throw new Error('Parent map changed. Reload and review before binding.');
		if (isImageMap(expected.document) && !isImageMap(child.document) && child.document.generator.v2?.inherited) throw new Error('Detach existing physical geography before binding this child to an image map.');
		if (!isImageMap(child.document) && child.document.generator.v2?.village) {
			const held = child.document.generator.v2.inherited;
			if (held && (held.parentMapId !== expected.document.mapId || held.parentObjectId !== objectId)) throw new Error('This Village is linked to another Region point. Detach and unlink that binding before retargeting it.');
			if (hierarchy.some(map => map.childMaps.some(b => b.childMapId === child.document.mapId && (map.mapId !== expected.document.mapId || b.objectId !== objectId)))) throw new Error('This Village already has a parent binding. Unlink that association explicitly before retargeting the independent map.');
		}
		// These checks consume hierarchy only. Preserve continuity on the small projection so rebind refusal
		// is identical, without copying the parent's spatial layers to throw the copy away.
		const next = bindChildMap({ ...hierarchyMaps([expected.document])[0]!, childMaps: expected.document.childMaps }, objectId, child.document.mapId);
		const siblings = hierarchy.filter(map => map.mapId !== expected.document.mapId && map.mapId !== child.document.mapId);
		const binding = inspectHierarchy([...siblings, next, ...hierarchyMaps([child.document])], owner).find(item => item.parentMapId === next.mapId && item.objectId === objectId);
		if (binding?.status !== 'valid') throw new Error(binding?.reason ?? 'Child binding needs repair.');
	}
	async bindChild<D extends MapRecord>(owner: MapsOwnerScope, expected: MapSnapshot<D>, objectId: string, child: MapRecordSnapshot, canProceed: () => boolean): Promise<MapSnapshot<D>> {
		return this.exclusive(async () => {
			const inventory = await this.records(owner, new Set([expected.document.mapId, child.document.mapId])), catalog = await this.summaryInventory(owner), currentChild = inventory.maps.find(map => map.document.mapId === child.document.mapId);
			if (!currentChild || currentChild.content !== child.content || currentChild.path !== child.path) throw new Error('Child map changed or disappeared. Reload and review.');
			this.validateChild(owner, inventory, expected, objectId, child, catalog.maps.map(map => map.hierarchy));
			let next: MapRecord = bindChildMap(expected.document, objectId, child.document.mapId);
			// An interrupted creation can leave the exact generated child on disk before its parent binding.
			// Explicitly binding that surviving child finishes the same accepted link, without regenerating it.
			const held = !isImageMap(child.document) ? child.document.generator.v2?.inherited : undefined;
			if (!isImageMap(next) && !isImageMap(child.document) && held?.parentMapId === next.mapId && held.parentObjectId === objectId && !next.childMaps.find(b => b.objectId === objectId)?.continuity) {
				next = setContinuity(next, objectId, establishContinuity(next, objectId, child.document, held.transform, held.anchors.map(a => a.ref)));
				if (linkStatus(next, objectId, child.document).state !== 'current') throw new Error('The surviving child geography needs review before its binding can be completed. Nothing was changed.');
				next = withProjection(next, objectId, child.document);
			}
			const guard = this.inventoryGuard(catalog);
			const attempted = structuredClone(next); attempted.revision = expected.document.revision + 1;
			try { return await this.saveRecordLocked(owner, expected, next, canProceed, guard) as MapSnapshot<D>; }
			catch (error) {
				try { await this.restoreLocked(expected, serializeMapRecord(attempted)); }
				catch (failure) {
					let repair = 'Review the surviving parent and child files.';
					try { repair = await this.repairRecord(owner, { parentPath: expected.path, childPath: child.path, mapBefore: expected.content, mapAttempted: serializeMapRecord(attempted), failure: String(failure) }); } catch { /* Paths remain disclosed. */ }
					throw new Error(`Child binding needs repair: ${expected.path}, ${child.path}. ${repair} ${String(failure)}`);
				}
				throw error;
			}
		});
	}
	/** Creation and parent binding share one queue. Failure removes only exact attempted map bytes, never Lore. */
	async createChild<D extends MapRecord>(owner: MapsOwnerScope, expected: MapSnapshot<D>, objectId: string, document: MapDocument, canProceed: () => boolean,
		/** For a linked child: puts the continuity record on the new binding, so parent and record are one guarded write. */ link?: (bound: D, child: MapDocument) => D): Promise<MapSnapshot<D>> {
		return this.exclusive(async () => {
			const inventory = await this.records(owner, new Set([expected.document.mapId])), catalog = await this.summaryInventory(owner);
			if (catalog.maps.some(map => map.mapId === document.mapId)) throw new Error('This child map ID already exists. No competing map will be created.');
			const content = serializeMap(document);
			this.validateChild(owner, inventory, expected, objectId, { path: '', content, document, stale: false }, catalog.maps.map(map => map.hierarchy));
			const prepared = document.generator.v2 ? freezeRead({ document: structuredClone(document), content }) : undefined;
			if (!canProceed()) throw new Error('Child creation cancelled or scope changed.');
			const child = await this.createLocked(owner, document, canProceed, prepared);
			const bound = bindChildMap(expected.document, objectId, document.mapId), next = link ? link(bound, child.document) : bound, attempted = structuredClone(next); attempted.revision = expected.document.revision + 1;
			try {
				const updated = await this.records(owner, new Set([expected.document.mapId, child.document.mapId])), currentCatalog = await this.summaryInventory(owner), guard = this.inventoryGuard(currentCatalog);
				this.validateChild(owner, updated, expected, objectId, child, currentCatalog.maps.map(map => map.hierarchy));
				return await this.saveRecordLocked(owner, expected, next, canProceed, guard) as MapSnapshot<D>;
			} catch (error) {
				const failures: string[] = [];
				try { await this.restoreLocked(expected, serializeMapRecord(attempted)); } catch (failure) { failures.push(String(failure)); }
				if (!failures.length) try {
					const file = this.vault.getAbstractFileByPath(child.path);
					if (!(file instanceof TFile) || await this.vault.read(file) !== child.content) throw new Error('The attempted child changed and was preserved.');
					await this.discard(file);
				} catch (failure) { failures.push(String(failure)); }
				if (failures.length) {
					let repair = 'Review the surviving parent and child files.';
					try { repair = await this.repairRecord(owner, { parentPath: expected.path, childPath: child.path, mapBefore: expected.content, mapAttempted: serializeMapRecord(attempted), childAttempted: child.content, failures }); } catch { /* Surviving paths are still disclosed. */ }
					throw new Error(`Child creation needs repair: ${expected.path}, ${child.path}. ${repair} ${failures.join(' ')}`);
				}
				throw error;
			}
		});
	}
	/** A linked child regenerated from its parent area's current geography, and the record that says so on the parent, as one
	 * transaction: the child's inherited block may change only here. A parent that changed meanwhile refuses before anything
	 * is written; a parent save that fails restores the exact child bytes. */
	/** A primary given its first procedural source as a child map, as one transaction with its parent's binding: a City's or Village's image
	 * converted, or an empty map of any child scale (`isEmptySettlementMap`, `isEmptyLandscapeMap`) generated. A settlement is always linked to
	 * its Region; a Region, Country or Continent as `createChild` would make it. Its identity is kept; a failed step restores both files. */
	async convertImageChild<D extends MapRecord>(owner: MapsOwnerScope, parent: MapSnapshot<D>, objectId: string, expected: MapRecordSnapshot, proposed: MapDocument, canProceed: () => boolean,
		link?: (bound: D, child: MapDocument) => D): Promise<MapSnapshot<D>> {
		return this.exclusive(async () => {
			const image = isImageMap(expected.document) ? expected.document : null, landscape = isEmptyLandscapeMap(expected.document), held = proposed.generator.v2?.inherited;
			if (!image && !landscape && !isEmptySettlementMap(expected.document)) throw new Error('Only an empty map, or a City or Village image, is given a procedural source this way.');
			const source = image ? this.imageSourceGuard(owner, image.image) : { current: () => true, release: () => {} }, currentSource = () => canProceed() && source.current();
			try {
				const identity = proposed.mapId === expected.document.mapId && proposed.locationPath === expected.document.locationPath && sameMapData(proposed.owner, expected.document.owner),
					anchored = !!held && held.parentMapId === parent.document.mapId && held.parentObjectId === objectId && !!link;
				if (landscape ? !identity || proposed.scale !== expected.document.scale || proposed.generator.id !== `${proposed.scale}-v2` || !proposed.layers.length || (held || link) && !anchored
					: !identity || !anchored || proposed.scale !== 'city' || proposed.generator.id !== 'city-v2' || isImageMap(parent.document) || parent.document.generator.id !== 'region-v2')
					throw new Error(landscape ? 'Filling an empty map needs its own identity and the area it was generated for. Nothing was saved.' : 'Settlement source conversion needs its ordinary reviewed Region anchor and primary identity.');
				const { catalog: owned, current: child, refusal } = await this.sourceAudit(owner, expected.document, imageConversionRefusal), guard = this.inventoryGuard(owned), above = await this.records(owner, new Set([parent.document.mapId])), currentParent = above.maps[0];
				if (owned.issues.length || above.issues.length || !child || !this.readCurrent(child) || child.content !== expected.content || child.path !== expected.path || !currentParent || currentParent.content !== parent.content || !this.scopeCurrent(expected)) throw new Error('The map or its parent changed. Reload and review; nothing was saved.');
				if (refusal) throw new Error(refusal);
				const document = structuredClone(proposed); document.revision = expected.document.revision + 1;
				const content = serializeMap(document), bound = bindChildMap(parent.document, objectId, document.mapId), next = link ? link(bound, document) : bound, parentAttempt = structuredClone(next); parentAttempt.revision = parent.document.revision + 1;
				const parentContent = serializeMapRecord(parentAttempt); let attempted = false;
				try {
					attempted = true; const saved = await this.commitRecord(owner, expected, child, document, guard, currentSource, undefined, true);
					const catalog = await this.summaryInventory(owner), selected = await this.records(owner, new Set([parent.document.mapId, document.mapId]));
					this.validateChild(owner, selected, parent, objectId, saved, catalog.maps.map(m => m.hierarchy));
					return await (landscape ? this.saveRecordLocked(owner, parent, next, currentSource, this.inventoryGuard(catalog)) : this.saveLocked(owner, parent as MapSnapshot, next as MapDocument, currentSource)) as MapSnapshot<D>;
				} catch (error) {
					const failures: string[] = [];
					try { await this.restoreLocked(parent, parentContent); } catch (failure) { failures.push(String(failure)); }
					if (attempted) try { await this.restoreLocked(expected, content); } catch (failure) { failures.push(String(failure)); }
					if (failures.length) { const repair = await this.repairRecord(owner, { action: landscape ? 'Empty map generation' : 'Settlement source conversion', parentPath: parent.path, childPath: expected.path, parentBefore: parent.content, parentAttempted: parentContent, childBefore: expected.content, childAttempted: content, failures }); throw new AggregateError([error, ...failures], `${landscape ? 'Generating this map' : 'Settlement conversion'} needs repair: ${repair}. Later edits and image assets were preserved.`); }
					throw error;
				}
			} finally { source.release(); }
		});
	}
	async syncChild(owner: MapsOwnerScope, parent: MapSnapshot, child: MapSnapshot, proposed: MapDocument, link: (parent: MapDocument, child: MapDocument) => MapDocument, canProceed: () => boolean): Promise<{ parent: MapSnapshot; child: MapSnapshot }> {
		return this.exclusive(async () => {
			const current = (await this.documents(owner, new Set([parent.document.mapId]))).maps.find(map => map.document.mapId === parent.document.mapId);
			if (!current || current.path !== parent.path || current.content !== parent.content) throw new Error('The parent map changed. Reload and review before regenerating this map from it.');
			if (parent.document.scale === 'country' && proposed.scale === 'region') {
				const inputs = new Map([[parent.document.mapId, parent], [child.document.mapId, child]]), planned = new Map([[parent.document.mapId, link(parent.document, proposed)], [child.document.mapId, proposed]]);
				await this.planAutomaticRoutes(owner, inputs, planned, canProceed);
				const saved = await this.saveConnectedPlansLocked(owner, child, inputs, planned, canProceed);
				return { parent: await this.load(owner, parent.document.mapId), child: saved };
			}
			const saved = await this.saveLocked(owner, child, proposed, canProceed, false, true);
			try { return { parent: await this.saveLocked(owner, parent, link(parent.document, saved.document), canProceed), child: saved }; }
			catch (error) {
				try { await this.restoreLocked(child, saved.content); }
				catch (failure) {
					let repair = 'Review the surviving parent and child files.';
					try { repair = await this.repairRecord(owner, { parentPath: parent.path, childPath: child.path, childBefore: child.content, childAttempted: saved.content, failure: String(failure) }); } catch { /* Paths remain disclosed. */ }
					throw new Error(`Linked regeneration needs repair: ${parent.path}, ${child.path}. ${repair} ${String(failure)}`);
				}
				throw error;
			}
		});
	}
	/** A parent generated around child maps that existed first, and those children with their accepted copies of what it
	 * hands down, as one transaction. `children` are saved first and `link` then writes their records on the parent, so each
	 * record names the saved child. A parent or child that changed meanwhile, or a binding the hierarchy does not hold,
	 * refuses before anything is written; a later failure restores the exact bytes of every child already saved. A child's
	 * geography is never part of this: only its inherited block may differ from what it held. The one exception is named by
	 * `border`: a child whose border was changed on the parent may lose land at that border, and nothing else. */
	async adoptChildren(owner: MapsOwnerScope, parent: MapSnapshot, proposed: MapDocument, children: readonly { expected: MapSnapshot; proposed: MapDocument; border?: boolean }[],
		link: (parent: MapDocument, saved: readonly MapDocument[]) => MapDocument, canProceed: () => boolean, upgradeV2 = false): Promise<MapSnapshot> {
		if (upgradeV2 && (!upgradesToV2(parent.document, proposed) || !proposed.layers.length)) throw new Error('Invalid V2 upgrade.');
		return this.exclusive(async () => {
			const inventory = await this.documents(owner, new Set([parent.document.mapId, ...children.map(child => child.expected.document.mapId)])), catalog = await this.summaryInventory(owner); if (inventory.issues.length) throw new Error('Maps inventory needs repair before linking.');
			// A Country holds Region maps; a Continent holds Country and Region maps; a World holds Continent maps.
			const world = parent.document.scale === 'world', continent = parent.document.scale === 'continent', self = world ? 'World' : continent ? 'Continent' : 'Country', part = world ? 'Continent' : continent ? 'child' : 'Region';
			const current = (snapshot: MapSnapshot) => { const now = inventory.maps.find(map => map.document.mapId === snapshot.document.mapId); return !!now && now.path === snapshot.path && now.content === snapshot.content; };
			if (!current(parent)) throw new Error('This map changed. Reload and review before generating it around its Region maps.');
			for (const child of children) {
				if (!current(child.expected)) throw new Error(`A ${part} map changed or disappeared while its ${self} was generated. Reload and review; nothing was saved.`);
				// The geography a child holds is its own: a link gives it the copy of what its parent hands down, layer keys that say so, and the parent's linked places.
				const adoptedNodes = new Set(child.proposed.generator.v2?.inherited?.anchors.filter(a => (a.ref.type === 'route-crossing' || a.ref.type === 'route-node') && a.attributes?.sourceMapId === child.proposed.mapId).map(a => a.attributes?.sourceNodeId));
				const adoptedEdges = new Set(child.proposed.generator.v2?.inherited?.anchors.filter(a => a.ref.type === 'route-corridor' && a.attributes?.sourceMapId === child.proposed.mapId && a.attributes.class === 'primary').map(a => a.attributes?.sourceEdgeId));
				const strip = (doc: MapDocument) => JSON.stringify(doc.layers.filter(layer => layer.kind !== 'subdivisions').map(layer => ({ ...layer, generatedWith: undefined,
					...(layer.routes ? { routes: { ...layer.routes, nodes: layer.routes.nodes.map(n => adoptedNodes.has(n.id) ? { ...n, role: undefined, lineage: undefined, crossing: undefined } : n),
						connections: layer.routes.connections.map(c => ({ ...c, ...(c.attempt ? { attempt: { ...c.attempt, inputs: { ...c.attempt.inputs, layers: c.attempt.inputs.layers.map(r => ({ ...r, key: undefined })) } } } : {}) })),
						edges: layer.routes.edges.map(e => ({ ...e, ...(adoptedEdges.has(e.id) ? { placementState: undefined } : {}), inputs: { ...e.inputs, layers: e.inputs.layers.map(r => ({ ...r, key: undefined })) } })) } } : {}) })));
				if (child.border ? !borderOnly(child.expected.document, child.proposed) : strip(child.proposed) !== strip(child.expected.document)) throw new Error(world ? 'Linking a Continent map to its World may not change the Continent’s geography. Nothing was saved.' : continent ? 'Linking a child map to its Continent may not change the child map’s geography. Nothing was saved.' : 'Linking a Region map to its Country may not change the Region’s geography. Nothing was saved.');
			}
			const others = catalog.maps.filter(map => map.mapId !== parent.document.mapId && !children.some(child => child.expected.document.mapId === map.mapId)).map(map => map.hierarchy);
			const statuses = inspectHierarchy([...others, ...hierarchyMaps([proposed, ...children.map(child => child.proposed)])], owner);
			for (const child of children) {
				const binding = statuses.find(item => item.parentMapId === proposed.mapId && item.childMapId === child.proposed.mapId);
				if (binding?.status !== 'valid') throw new Error(binding?.reason ?? `A ${part} map is not bound to an area of this ${self}.`);
			}
			if (!canProceed()) throw new Error('Generation cancelled or scope changed. Nothing was saved.');
			if (proposed.scale === 'country') {
				const inputs = new Map([[parent.document.mapId, parent], ...children.map(c => [c.expected.document.mapId, c.expected] as const)]);
				const planned = new Map([[parent.document.mapId, link(proposed, children.map(c => c.proposed))], ...children.map(c => [c.expected.document.mapId, c.proposed] as const)]);
				await this.planAutomaticRoutes(owner, inputs, planned, canProceed);
				return this.saveConnectedPlansLocked(owner, parent, inputs, planned, canProceed, upgradeV2);
			}
			const saved: MapSnapshot[] = [];
			try {
				for (const child of children) saved.push(await this.saveLocked(owner, child.expected, child.proposed, canProceed, false, true));
				return await this.saveLocked(owner, parent, link(proposed, saved.map(snapshot => snapshot.document)), canProceed, upgradeV2);
			} catch (error) {
				const failures: string[] = [];
				for (const [k, snapshot] of saved.entries()) try { await this.restoreLocked(children[k]!.expected, snapshot.content); } catch (failure) { failures.push(String(failure)); }
				if (failures.length) {
					let repair = 'Review the surviving parent and child files.';
					try { repair = await this.repairRecord(owner, { parentPath: parent.path, childPaths: children.map(child => child.expected.path), childrenBefore: children.map(child => child.expected.content), childrenAttempted: saved.map(snapshot => snapshot.content), failures }); } catch { /* Paths remain disclosed. */ }
					throw new Error(`Linking Region maps needs repair: ${parent.path}, ${children.map(child => child.expected.path).join(', ')}. ${repair} ${failures.join(' ')}`);
				}
				throw error;
			}
		});
	}
	/** One child and its parent written as a pair for an explicit link action: the child first, then the parent, which may be
	 * derived from the saved child. Both snapshots must be what the store holds now; a parent save that fails restores the
	 * exact child bytes, and a restoration that fails leaves a repair record naming both files. */
	private async pairLocked(owner: MapsOwnerScope, action: string, parent: MapSnapshot, child: MapSnapshot | null, proposedChild: MapDocument | null, proposedParent: (saved: MapDocument | null) => MapDocument, canProceed: () => boolean, detach: string | null, guardPair = false): Promise<{ parent: MapSnapshot; child: MapSnapshot | null }> {
		if (!canProceed()) throw new Error(`${action} cancelled or scope changed. Nothing was saved.`);
		// Route-only continuity can prepare both exact proposals before the first write.
		const preparedParent = guardPair ? proposedParent(proposedChild ? { ...proposedChild, revision: child!.document.revision + 1 } : null) : null;
		const readyParent = preparedParent ? prepareMap(preparedParent, parent.document.revision + 1) : undefined, attemptedParent = readyParent?.content ?? null;
		const readyChild = guardPair && proposedChild ? prepareMap(proposedChild, child!.document.revision + 1) : undefined;
		const saved = child && proposedChild ? await this.saveLocked(owner, child, proposedChild, canProceed, false, true, null, undefined, false, false, readyChild) : null;
		let parentAttempted = false;
		try {
			const guard = guardPair ? this.inventoryGuard({ maps: [parent, ...(saved ? [saved] : [])] }) : undefined;
			if (guardPair && saved) { const file = this.vault.getAbstractFileByPath(saved.path); if (!(file instanceof TFile) || await this.vault.read(file) !== saved.content || !guard!()) throw new Error('A route participant changed during synchronization.'); }
			parentAttempted = true;
			const accepted = await this.saveLocked(owner, parent, preparedParent ?? proposedParent(saved?.document ?? null), canProceed, false, false, detach, guard, false, false, readyParent);
			if (guardPair) for (const snapshot of [accepted, ...(saved ? [saved] : [])]) {
				const file = this.vault.getAbstractFileByPath(snapshot.path);
				if (!canProceed() || this.disposed || !(file instanceof TFile) || !this.scopeCurrent(snapshot) || await this.vault.read(file) !== snapshot.content) throw new Error('Route synchronization cancelled or changed before acceptance.');
			}
			return { parent: accepted, child: saved };
		}
		catch (error) {
			const failures: string[] = [];
			if (guardPair && parentAttempted && attemptedParent) try {
				const file = this.vault.getAbstractFileByPath(parent.path);
				if (!(file instanceof TFile)) throw new Error('The parent map disappeared during rollback.');
				if (await this.vault.read(file) !== parent.content) await this.restoreLocked(parent, attemptedParent);
			} catch (failure) { failures.push(`${parent.path}: ${String(failure)}`); }
			if (child && saved) try { await this.restoreLocked(child, saved.content); }
			catch (failure) { failures.push(`${child.path}: ${String(failure)}`); }
			if (failures.length) {
				let repair = 'Review the surviving parent and child files.';
				try { repair = await this.repairRecord(owner, { parentPath: parent.path, childPath: child?.path, parentBefore: parent.content, parentAttempted: attemptedParent,
					childBefore: child?.content, childAttempted: saved?.content, failures }); } catch { /* Paths remain disclosed. */ }
				throw new Error(`${action} needs repair: ${parent.path}, ${child?.path ?? ''}. ${repair} ${failures.join(' ')}`);
			}
			throw error;
		}
	}
	/** Both documents of a link as the store holds them now, against the snapshots a leaf acted on. A leaf passes its own
	 * snapshot and the store's for the other map; either one overtaken by another leaf or an external edit refuses here. */
	private async linkedPair(owner: MapsOwnerScope, action: string, parent: MapSnapshot, objectId: string, child: MapSnapshot | null): Promise<void> {
		// These two maps alone are read whole, and the catalog answers for the rest. All maps of an owner at once can take more memory than Obsidian's window has: with 258 maps, many of them at Ultra, it crashed here.
		const childId = parent.document.childMaps.find(binding => binding.objectId === objectId)?.childMapId, inventory = await this.documents(owner, new Set([parent.document.mapId, ...(childId ? [childId] : [])])); if (inventory.issues.length) throw new Error(`Maps inventory needs repair before ${action}.`);
		const current = (snapshot: MapSnapshot) => { const now = inventory.maps.find(map => map.document.mapId === snapshot.document.mapId); return !!now && now.path === snapshot.path && now.content === snapshot.content; };
		if (!current(parent)) throw new Error(`The parent map changed. Reload and review before ${action}. Nothing was saved.`);
		const stored = inventory.maps.find(map => map.document.mapId === childId);
		if (child ? child.document.mapId !== childId || !current(child) : !!stored) throw new Error(`The child map changed or disappeared. Reload and review before ${action}. Nothing was saved.`);
	}
	/** **Detach geography**: the one transaction that ends a link. The record on the parent becomes `detached`, the parent's
	 * protected block and the child's inherited block are released, and nothing else of either map changes (`planDetach`).
	 * `child` is null only when the child map file no longer exists. Hierarchy, navigation and Lore are not touched. */
	async detachChild(owner: MapsOwnerScope, parent: MapSnapshot, objectId: string, child: MapSnapshot | null, canProceed: () => boolean): Promise<{ parent: MapSnapshot; child: MapSnapshot | null }> {
		return this.exclusive(async () => {
			await this.linkedPair(owner, 'detaching', parent, objectId, child);
			const plan = planDetach(parent.document, objectId, child?.document ?? null);
			return this.pairLocked(owner, 'Detach geography', parent, child, plan.child, () => plan.parent, canProceed, objectId);
		});
	}
	/** The same for a child whose parent map no longer exists: only its own inherited block can be released. */
	async releaseChild(owner: MapsOwnerScope, child: MapSnapshot, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(async () => {
			const catalog = await this.summaryInventory(owner), held = child.document.generator.v2?.inherited;
			if (held && catalog.maps.some(map => map.mapId === held.parentMapId)) throw new Error('This map’s parent map exists. Detach geography ends the link on both maps together.');
			if (!canProceed()) throw new Error('Detach geography cancelled or scope changed. Nothing was saved.');
			return this.saveLocked(owner, child, planRelease(child.document), canProceed, false, true);
		});
	}
	/** **Regenerate border**: a child fitted to the border its area has on the parent now (`fitBorder`), and the renewed record
	 * on the parent, as one transaction. The fit is generated before the queue is entered, so both snapshots are compared
	 * with what the store holds first. `link` gives the parent as it is saved, without the block it may have held for a child
	 * that existed first: the area is what the two maps agree on from here. */
	async fitChild(owner: MapsOwnerScope, parent: MapSnapshot, child: MapSnapshot, objectId: string, proposed: MapDocument, link: (saved: MapDocument) => MapDocument, canProceed: () => boolean): Promise<{ parent: MapSnapshot; child: MapSnapshot }> {
		return this.exclusive(async () => {
			await this.linkedPair(owner, 'regenerating the border', parent, objectId, child);
			const saved = await this.pairLocked(owner, 'Regenerate border', parent, child, proposed, renewed => link(renewed!), canProceed, objectId);
			return { parent: saved.parent, child: saved.child! };
		});
	}
	/** **Propagate to parent**: a linked Location moved on a top-down child is carried to the parent at the same physical place,
	 * and the link is renewed so both maps agree (`planPropagation`, which also holds every refusal). One transaction. */
	async propagateChild(owner: MapsOwnerScope, parent: MapSnapshot, child: MapSnapshot, canProceed: () => boolean): Promise<{ parent: MapSnapshot; child: MapSnapshot; places: number }> {
		return this.exclusive(async () => {
			const objectId = child.document.generator.v2?.inherited?.parentObjectId ?? '';
			await this.linkedPair(owner, 'propagating', parent, objectId, child);
			const plan = planPropagation(parent.document, child.document);
			const saved = await this.pairLocked(owner, 'Propagate to parent', parent, child, plan.child, renewed => plan.link(plan.parent, renewed!), canProceed, null);
			return { parent: saved.parent, child: saved.child!, places: plan.places.length };
		});
	}
	/** Route review/adoption uses the same child-first transaction, exact rollback and owner queue. */
	async synchronizeRoutes(owner: MapsOwnerScope, parent: MapSnapshot, child: MapSnapshot, adopt: boolean, canProceed: () => boolean, /** Called when both proposals are made and saving begins. */ saving?: () => Promise<void>): Promise<{ parent: MapSnapshot; child: MapSnapshot; crossings: number }> {
		return this.exclusive(async () => {
			const inventory = await this.documents(owner, new Set([parent.document.mapId, child.document.mapId]));
			if (inventory.issues.length || [parent, child].some(s => !inventory.maps.some(m => m.path === s.path && m.content === s.content))) throw new Error('A route continuity participant changed. Reload and review; nothing was saved.');
			const plan = planRouteSynchronization(parent.document, child.document, adopt, canProceed); await saving?.();
			let saved: { parent: MapSnapshot; child: MapSnapshot | null }, succeeded = false;
			this.synchronizingLocations = true;
			try { saved = await this.pairLocked(owner, adopt ? 'Adopt route crossings' : 'Sync route crossings', parent, child, plan.child, renewed => plan.link(renewed!), canProceed, null, true); succeeded = true; }
			finally { this.synchronizingLocations = false; this.emit({ reason: succeeded ? 'synchronize' : 'external', paths: [parent.path, child.path] }); }
			return { parent: saved.parent, child: saved.child!, crossings: plan.crossings };
		});
	}
	/** Tells every leaf that shows one of these maps to take up its stored state, after an update that wrote them in steps. */
	announce(paths: readonly string[]): void { if (!this.disposed && paths.length) this.emit({ reason: 'synchronize', paths }); }
	retains(mapId: string): boolean { return this.references.has(mapId); }
	/** The stored text of a map for the background sync, by path or ID; null when it is not a map of this owner that takes part in a link.
	 * `handed` names what an open parent hands down, without reading its text; null when the map is not open. */
	async followSource(owner: MapsOwnerScope, path: string | null, mapId?: string): Promise<{ mapId: string; path: string; content: string; handed: string | null } | null> {
		const catalog = await this.summaryInventory(owner); if (catalog.issues.length) return null;
		const map = catalog.maps.find(item => path === null ? item.mapId === mapId : item.path === path), file = map && this.vault.getAbstractFileByPath(map.path);
		if (!map || !(file instanceof TFile) || path !== null && !map.hierarchy.childMaps.some(binding => binding.childMapId)) return null;
		const open = this.loaded.get(map.mapId)?.document, handed = open && isGeneratedMap(open) ? JSON.stringify([open.objects.map(object => [object.id, object.kind, object.name, object.lorePath, object.placementState, object.geometry]), open.layers.map(layer => [layer.id, layer.revision])]) : null;
		return { mapId: map.mapId, path: map.path, content: await this.vault.read(file), handed };
	}
	/** Stores what the background worker made of a linked pair: the child first, then its parent's record, each only over the exact
	 * text the worker read. Nothing is compared, validated or expanded again here, because the worker wrote both texts through
	 * the strict serializer and read them back; a map that is open gets its new state without being parsed. False when either
	 * file or the scope changed meanwhile: then nothing was written. A failed second write restores the child's exact bytes. */
	async followLinked(owner: MapsOwnerScope, pair: FollowedPair, canProceed: () => boolean): Promise<boolean> {
		return this.exclusive(async () => {
			const { parent, child } = pair, folder = this.folder(owner), of = (path: string) => { const file = this.vault.getAbstractFileByPath(path); return file instanceof TFile && folder?.children.includes(file) ? file : null; }, above = of(parent.path), below = of(child.path);
			if (!canProceed() || !above || !below || !this.pairOf(await this.summaryInventory(owner), pair)) return false;
			if (await this.vault.read(above) !== parent.before || await this.vault.read(below) !== child.before || !canProceed()) return false;
			const attempted: { path: string; before: string; after: string }[] = [], held = this.loaded.get(parent.mapId), open = held && held.content === parent.before && isGeneratedMap(held.document) ? held.document : null, reads = { parent: this.catalog.get(parent.path) };
			this.following = true; let done = false;
			try {
				for (const [file, side] of [[below, child], [above, parent]] as const) await this.processMap(file, observed => {
					if (this.disposed || !canProceed() || of(side.path) !== file || observed !== side.before) throw new Error('A linked map changed while it was synced in the background.');
					attempted.push({ path: side.path, before: side.before, after: side.after.content }); return side.after.content;
				});
				this.acceptFollowed(below, child.mapId, child.after, child.after.document ?? null);
				this.acceptFollowed(above, parent.mapId, parent.after, open ? { ...open, revision: parent.after.revision, childMaps: parent.after.childMaps } : null);
				// The status is known: neither map has to be expanded to show it. The parent's other links were not touched.
				const now = this.catalog.get(parent.path)!; for (const answer of this.continuityAnswers.values()) if (answer.parent === reads.parent) answer.parent = now;
				this.continuityAnswers.set(JSON.stringify([owner, parent.mapId, pair.objectId]), { parent: now, childId: child.mapId, child: this.catalog.get(child.path), answer: { status: pair.status, around: pair.around } });
				await this.summaryInventory(owner); done = true;
			} catch (error) {
				const failures: string[] = [];
				for (const write of attempted.reverse()) try { await this.restoreLocked({ path: write.path, content: write.before }, write.after); } catch (failure) { failures.push(`${write.path}: ${String(failure)}`); }
				if (failures.length) throw new Error(`A background sync needs repair. ${await this.repairRecord(owner, { action: 'Background sync', maps: attempted, failures })}`);
				if (attempted.length) throw error; return false;
			} finally { this.following = false; if (!done && attempted.length) this.emit({ reason: 'external', paths: [parent.path, child.path] }); }
			this.emit({ reason: 'synchronize', paths: [parent.path, child.path], followed: { parentMapId: parent.mapId, childMapId: child.mapId, childPath: child.path, before: parent.before } });
			return true;
		});
	}
	/** Whether the catalog still holds this pair as one valid owner's parent and child. */
	private pairOf(catalog: { maps: readonly MapSummary[]; issues: MapsInventory['issues'] }, pair: FollowedPair): boolean {
		const above = catalog.maps.find(map => map.mapId === pair.parent.mapId), below = catalog.maps.find(map => map.mapId === pair.child.mapId);
		return !catalog.issues.length && above?.path === pair.parent.path && below?.path === pair.child.path && above.hierarchy.childMaps.some(binding => binding.objectId === pair.objectId && binding.childMapId === pair.child.mapId)
			&& pair.parent.after.revision === above.revision + 1 && pair.child.after.revision === below.revision + 1;
	}
	private acceptFollowed(file: TFile, mapId: string, after: FollowResult['parent'] | FollowResult['child'], document: MapDocument | null): void {
		const read: SummaryRead = { file, mtime: file.stat.mtime, size: file.stat.size, compactOnly: true, task: Promise.resolve(freezeRead(after.summary)) };
		this.catalog.set(file.path, read); this.rememberRead(file.path, read); if (!document) return;
		const held = freezeRead(this.stampSnapshot({ path: file.path, content: after.content, document, stale: false })); this.readProofs.set(held, read);
		this.parsed.set(file.path, { file, mtime: file.stat.mtime, size: file.stat.size, task: Promise.resolve(held), settled: true, weight: after.content.length * 12, mapId });
		if (this.references.has(mapId)) this.loaded.set(mapId, { ...held });
	}
	/** A leaf's own snapshot of a parent map, carried across a background sync that changed only its record of the link; null when it is not that map as it was before. */
	relinked(snapshot: MapSnapshot, before: string): MapSnapshot | null {
		const now = this.loaded.get(snapshot.document.mapId); if (!now || now.stale || now.path !== snapshot.path || snapshot.content !== before || !isGeneratedMap(now.document)) return null;
		return this.stampSnapshot({ path: now.path, content: now.content, document: { ...snapshot.document, revision: now.document.revision, childMaps: structuredClone(now.document.childMaps) }, stale: false });
	}
	/** **Sync from parent** where only places or natural areas changed: the child takes them on the ground it has (`planPlaceSynchronization`), in the same transaction as roads. */
	async synchronizePlaces(owner: MapsOwnerScope, parent: MapSnapshot, child: MapSnapshot, canProceed: () => boolean, saving?: () => Promise<void>): Promise<{ parent: MapSnapshot; child: MapSnapshot; changed: number }> {
		return this.exclusive(async () => {
			const objectId = child.document.generator.v2?.inherited?.parentObjectId ?? '';
			await this.linkedPair(owner, 'taking places from it', parent, objectId, child);
			const plan = planPlaceSynchronization(parent.document, child.document); if (!plan) throw new Error('There are no places to take from the parent map. Nothing was changed.'); await saving?.();
			let saved: { parent: MapSnapshot; child: MapSnapshot | null }, succeeded = false;
			this.synchronizingLocations = true;
			try { saved = await this.pairLocked(owner, 'Sync from parent', parent, child, plan.child, renewed => plan.link(renewed!), canProceed, null, true); succeeded = true; }
			finally { this.synchronizingLocations = false; this.emit({ reason: succeeded ? 'synchronize' : 'external', paths: [parent.path, child.path] }); }
			return { parent: saved.parent, child: saved.child!, changed: plan.changed };
		});
	}
	async save(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean = () => true): Promise<MapSnapshot> {
		return this.exclusive(async () => { const saved = await this.saveConnectedLocked(owner, expected, proposed, canProceed); await this.projectLocked(owner, expected, saved, canProceed); return saved; });
	}
	/** A linked City map whose streets or municipal boundary were just saved, and what its Region shows of it (`maps-city-projection.ts`),
	 * as one transaction. The Region is read only when the save could have changed the projection and is written only when the
	 * projection's content did change. Unrelated profile edits, views, placements and
	 * regeneration that projects the same leave the Region file untouched. The City map is the authority, so a Region that is missing, needs repair or no longer
	 * links this map is left alone; failure deriving or writing the projection restores the exact City bytes, as a failed sync does. */
	private async projectLocked(owner: MapsOwnerScope, before: MapSnapshot, saved: MapSnapshot, canProceed: () => boolean): Promise<void> {
		const held = saved.document.generator.v2?.inherited; if (!held || !projectionInputsChanged(before.document, saved.document)) return;
		const inventory = await this.documents(owner, new Set([held.parentMapId])), parent = inventory.issues.length ? undefined : inventory.maps.find(map => map.document.mapId === held.parentMapId);
		if (!parent) return;
		try {
			const next = withProjection(parent.document, held.parentObjectId, saved.document);
			if (next !== parent.document) await this.saveLocked(owner, parent, next, canProceed);
		}
		catch (error) {
			try { await this.restoreLocked(before, saved.content); }
			catch (failure) {
				let repair = 'Review the surviving Region and City files.';
				try { repair = await this.repairRecord(owner, { parentPath: parent.path, childPath: before.path, childBefore: before.content, childAttempted: saved.content, failure: String(failure) }); } catch { /* Paths remain disclosed. */ }
				throw new Error(`City projection needs repair: ${parent.path}, ${before.path}. ${repair} ${String(failure)}`);
			}
			throw error;
		}
	}
	/** Read only maps reached through the requested point lineage. Warm sibling geometry is never expanded. */
	private async locationInputs(owner: MapsOwnerScope, expected: MapSnapshot, ids: ReadonlySet<string>): Promise<Map<string, MapSnapshot>> {
		const maps = new Map<string, MapSnapshot>(), visited = new Set<string>(), queue = [...ids].map(objectId => ({ mapId: expected.document.mapId, objectId }));
		const first = await this.documents(owner, new Set([expected.document.mapId]));
		if (first.issues.length) throw new Error('Maps inventory needs repair before synchronizing Locations.');
		const catalog = await this.summaryInventory(owner), hierarchy = catalog.maps.map(map => map.hierarchy), statuses = inspectHierarchy(hierarchy, owner,
			path => this.vault.getAbstractFileByPath(path) instanceof TFile);
		if (catalog.issues.length) throw new Error('Maps inventory needs repair before synchronizing Locations.');
		const current = first.maps[0];
		if (!current || !this.scopeCurrent(expected) || current.content !== expected.content || current.path !== expected.path) throw new Error('This map changed before Location synchronization. Reload and review.');
		maps.set(expected.document.mapId, expected);
		while (queue.length) {
			const node = queue.shift()!, key = `${node.mapId}/${node.objectId}`; if (visited.has(key)) continue; visited.add(key);
			const doc = maps.get(node.mapId)!.document, neighbours = locationNeighbours(doc, node.objectId);
			const missing = new Set(neighbours.filter(n => !maps.has(n.mapId)).map(n => n.mapId));
			if (missing.size) {
				const inventory = await this.documents(owner, missing); if (inventory.issues.length) throw new Error('Maps inventory needs repair before synchronizing Locations.');
				for (const snapshot of inventory.maps) maps.set(snapshot.document.mapId, snapshot);
				if ([...missing].some(id => !maps.has(id))) throw new Error('A connected map is missing. Detach or repair its geography first.');
			}
			for (const neighbour of neighbours) {
				const parentId = neighbour.side === 'parent' ? neighbour.mapId : node.mapId, childId = neighbour.side === 'child' ? neighbour.mapId : node.mapId;
				const status = statuses.find(s => s.parentMapId === parentId && s.objectId === neighbour.parentObjectId);
				if (status?.status !== 'valid' || statuses.filter(s => s.childMapId === childId).length !== 1) throw new Error('Connected Location hierarchy needs repair before synchronization.');
				const other = maps.get(neighbour.mapId)!.document, anchor = neighbour.side === 'child' ? other.generator.v2?.inherited?.anchors.find(a => a.ref.type === 'location' && a.ref.source.featureId === node.objectId) : undefined;
				const objectId = neighbour.objectId ?? (anchor ? inheritedLocationId(anchor) : undefined);
				if (!objectId) throw new Error('A connected Location has no accepted child representation. Sync or detach geography first.');
				queue.push({ mapId: neighbour.mapId, objectId });
			}
		}
		return maps;
	}
	/** The same places on every map that shows them (`sharedPlaceReader`), and those maps as they are now. `inputs` gains the ones it does not hold. */
	private async placeInputs(owner: MapsOwnerScope, expected: MapSnapshot, objectIds: readonly string[], inputs: Map<string, MapSnapshot>): Promise<{ placesOf: (objectId: string) => PlaceRef[]; exists: (mapId: string) => boolean }> {
		const catalog = await this.summaryInventory(owner), read = sharedPlaceReader(catalog.maps.map(map => map.hierarchy)), ids = new Set(catalog.maps.map(map => map.mapId));
		const places = new Map(objectIds.map(id => [id, read(expected.document.mapId, id).map((place): PlaceRef => ({ mapId: place.map.mapId, objectId: place.object.id }))]));
		const missing = new Set([...places.values()].flat().map(place => place.mapId).filter(id => !inputs.has(id)));
		if (missing.size) { const inventory = await this.documents(owner, missing); if (inventory.issues.length || inventory.maps.length !== missing.size) throw new Error('A map that shows this place needs repair. Nothing was changed.'); for (const snapshot of inventory.maps) inputs.set(snapshot.document.mapId, snapshot); }
		// The summaries are of the accepted files; an expected snapshot that is no longer one of them is refused by the save itself.
		const present = (place: PlaceRef) => inputs.get(place.mapId)!.document.objects.some(object => object.id === place.objectId);
		return { placesOf: id => (places.get(id) ?? []).filter(present), exists: id => ids.has(id) };
	}
	/** What giving this place that note (or none) meets on each map that shows it, this one first. Read only; the save checks it all again. */
	async reviewNote(owner: MapsOwnerScope, expected: MapSnapshot, objectId: string, lorePath?: string, kind?: string): Promise<SharedNote[]> {
		const inputs = new Map([[expected.document.mapId, expected]]), { placesOf, exists } = await this.placeInputs(owner, expected, [objectId], inputs);
		return placesOf(objectId).map(place => { const doc = inputs.get(place.mapId)!.document, held = doc.objects.find(object => object.id === place.objectId)?.lorePath, refusal = noteRefusal(doc, place.objectId, lorePath, kind, exists);
			return { ...place, locationPath: doc.locationPath, ...(held ? { lorePath: held } : {}), ...(refusal ? { refusal } : {}) }; });
	}
	/** Gives a place one note on every map that shows it, where only some of them have it. The same transaction as linking. */
	async shareNote(owner: MapsOwnerScope, expected: MapSnapshot, change: NoteChange & { lorePath: string }, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(async () => {
			const inputs = new Map([[expected.document.mapId, expected]]), { placesOf, exists } = await this.placeInputs(owner, expected, [change.objectId], inputs), planned = new Map([[expected.document.mapId, structuredClone(expected.document)]]);
			if (placesOf(change.objectId).length < 2) throw new Error('No other map shows this place any more. Reload and review. Nothing was changed.');
			planSharedPlaces(new Map([...inputs].map(([id, snapshot]) => [id, snapshot.document])), planned, expected.document.mapId, [change], [], placesOf, exists);
			return this.saveConnectedPlansLocked(owner, expected, inputs, planned, canProceed);
		});
	}
	/** Transient constraints for a reroll; final acceptance reads and guards the chain again. */
	async locationPlacement(owner: MapsOwnerScope, expected: MapSnapshot): Promise<{ accepts: (objectId: string, point: MapPoint) => boolean; movable: (objectId: string) => boolean }> {
		const ids = connectedLocationIds(expected.document), inputs = await this.locationInputs(owner, expected, ids), maps = new Map([...inputs].map(([id, s]) => [id, s.document]));
		const readers = new Map<string, (point: MapPoint) => boolean>(), movable = new Set<string>(), context: LocationReadContext = new Map();
		// A place that moved into the area of another linked child would be one that child was never given: it keeps out.
		const shared = new Map<string, { areaId: string; polygons: PolygonArea[] }[]>(), sharedOf = (mapId: string) => { let list = shared.get(mapId); if (!list) { const doc = maps.get(mapId)!; list = sharedAreaIds(doc).flatMap(areaId => { const outline = acceptedOutline(doc, areaId); return outline ? [{ areaId, polygons: outline.polygons }] : []; }); shared.set(mapId, list); } return list; };
		for (const id of ids) {
			// A place this map has dropped, which its child map has still to drop, is none to move.
			const g = expected.document.objects.find(o => o.id === id)?.geometry; if (!g && !expected.document.objects.some(o => o.id === id && (o.lorePath || o.origin === 'authored'))) continue; if (g?.type !== 'point') throw new Error('A connected Location needs placement review.');
			const chain = locationChain(maps, expected.document.mapId, id, g.point, context), constraints = chain.edges.map(edge => ({ node: chain.positions.get(`${edge.parent.mapId}/${edge.anchor.ref.source.featureId}`)!, polygons: edge.polygons }));
			const nodes = [...chain.positions.values()], closed = nodes.flatMap(node => sharedOf(node.mapId).filter(area => !chain.edges.some(edge => edge.parent.mapId === node.mapId && edge.areaId === area.areaId) && !holdsPoint(area.polygons, node.point)).map(area => ({ node, polygons: area.polygons })));
			if ([...chain.positions.values()].every(node => { const object = maps.get(node.mapId)!.objects.find(o => o.id === node.objectId)!; return object.origin === 'generated' && object.placementState === 'generated'; })) movable.add(id);
			readers.set(id, point => {
				const at = (node: { point: MapPoint; scale: MapPoint }): MapPoint => node.point.map((v, k) => v + (point[k]! - g.point[k]!) * node.scale[k]!) as MapPoint;
				return nodes.every(node => at(node).every(v => Number.isFinite(v) && v >= 0 && v <= 1))
					&& constraints.every(c => c.polygons.some(a => inside(at(c.node), a.outer) && !a.holes.some(h => inside(at(c.node), h)))) && !closed.some(c => holdsPoint(c.polygons, at(c.node)));
			});
		}
		return { accepts: (objectId, point) => readers.get(objectId)?.(point) ?? false, movable: objectId => movable.has(objectId) };
	}
	/** Extend the existing connected-save proposal, reading only affected Country/Region participants.
	 * Planning is synchronous and explicit within the author's save; no event-driven propagation loop. */
	private async planAutomaticRoutes(owner: MapsOwnerScope, inputs: Map<string, MapSnapshot>, planned: Map<string, MapDocument>, canProceed: () => boolean): Promise<void> {
		const read = async (id: string) => {
			if (!inputs.has(id)) {
				const inventory = await this.documents(owner, new Set([id]));
				if (inventory.issues.length || inventory.maps.length !== 1) throw new Error('A linked route participant is missing or needs repair. Nothing was saved.');
				inputs.set(id, inventory.maps[0]!);
			}
			return planned.get(id) ?? inputs.get(id)!.document;
		};
		const countries = new Set<string>();
		for (const [id, doc] of [...planned]) {
			const before = inputs.get(id)!.document;
			if (sameMapData(routesLayer(before)?.routes, routesLayer(doc)?.routes)) continue;
			if (doc.scale === 'country') { countries.add(id); continue; }
			const held = doc.generator.v2?.inherited;
			if (doc.scale !== 'region' || !held) continue;
			const refs = (d: MapDocument) => regionRouteCandidates(d).map(a => [a.ref.id, a.ref.hash]);
			if (sameMapData(refs(before), refs(doc)) || !regionRouteCandidates(doc).length) continue;
			const parent = await read(held.parentMapId);
			if (parent.scale !== 'country') continue;
			const adoption = planRouteSynchronization(parent, doc, true, canProceed);
			planned.set(id, adoption.child); planned.set(parent.mapId, adoption.link(adoption.child)); countries.add(parent.mapId);
		}
		for (const id of countries) {
			let parent = planned.get(id)!;
			const physicalChanged = parent.layers.filter(l => ['boundary', 'elevation', 'water', 'rivers', 'climate', 'terrain'].includes(l.kind)).some(layer => {
				const before = inputs.get(id)!.document.layers.find(l => l.id === layer.id);
				return before?.revision !== layer.revision || before.generatedWith?.key !== layer.generatedWith?.key;
			});
			for (const binding of parent.childMaps) {
				const record = binding.continuity;
				if (record?.mode !== 'linked' || !binding.childMapId) continue;
				const refs = parentAnchors(parent, binding.objectId, record.transform, contractOf(record)).filter(a => isRouteAnchor(a.ref.type)).map(a => [a.ref.id, a.ref.hash]);
				if (!planned.has(binding.childMapId) && sameMapData(refs, record.inheritedFeatureRefs.filter(r => isRouteAnchor(r.type)).map(r => [r.id, r.hash]))) continue;
				const child = await read(binding.childMapId);
				if (child.scale !== 'region') continue;
				// A whole parent refresh can change a sibling's ground or footprint. Route-only
				// acceptance cannot consume that geography on its behalf: keep the accepted child
				// for the existing Sync from parent / Regenerate border decision instead of
				// blocking the very parent refresh that resolves protected physical review.
				// So with a child that still waits for its border: its roads come with the border, and this map's own places and roads need not wait for that.
				const area = areaFootprint(parent, binding.objectId), waits = !!area && footprintHash(area.polygons) !== record.footprintHash;
				if (waits || physicalChanged && continuityStatus(parent, binding.objectId, child).reasons.some(reason => !reason.scope)) continue;
				const sync = planRouteSynchronization(parent, child, false, canProceed);
				parent = sync.link(sync.child); planned.set(child.mapId, sync.child);
			}
			planned.set(id, parent);
		}
	}
	/** Called inside the existing owner queue, including Lore's guarded placement transaction. */
	async saveConnectedLocked(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean, /** What the author agreed to where this edit links a note. */ note: Pick<NoteChange, 'kind' | 'replaces'> = {}): Promise<MapSnapshot> {
		if (!sameMapData(expected.document.generator.v2?.inherited, proposed.generator.v2?.inherited)) throw new Error('This map’s footprint, extent and inherited features come from its parent area and cannot be changed here. Nothing was saved.');
		const changed = new Set(connectedChanges(expected.document, proposed).map(o => o.id));
		const routeChange = !sameMapData(routesLayer(expected.document)?.routes, routesLayer(proposed)?.routes)
			&& (proposed.scale === 'country' && proposed.childMaps.some(b => b.continuity?.mode === 'linked') || proposed.scale === 'region' && !!proposed.generator.v2?.inherited);
		// A note linked or unlinked here is linked or unlinked wherever the same place is shown, and a name given here is its name there.
		const notes = noteChanges(expected.document, proposed).map(change => ({ ...note, ...change })), names = nameChanges(expected.document, proposed), noted = new Map([[expected.document.mapId, expected]]);
		const shared = notes.length || names.length ? await this.placeInputs(owner, expected, [...notes, ...names].map(change => change.objectId), noted) : null, elsewhere = (change: { objectId: string }) => shared!.placesOf(change.objectId).length > 1;
		const sharedNotes = shared ? notes.filter(elsewhere) : [], sharedNames = shared ? names.filter(elsewhere) : [];
		if (!changed.size && !routeChange && !sharedNotes.length && !sharedNames.length) return this.saveLocked(owner, expected, proposed, canProceed);
		// Ordinary authoring cannot remove or move a received anchor before automatic planning.
		for (const node of routesLayer(expected.document)?.routes?.nodes ?? []) if (node.lineage) {
			const next = routesLayer(proposed)?.routes?.nodes.find(n => n.id === node.id);
			if (!next?.lineage || next.lineage.mapId !== node.lineage.mapId || next.lineage.crossingId !== node.lineage.crossingId || next.point.some((v, k) => Math.abs(v - node.point[k]!) > 2e-9))
				throw new Error('This change would discard or move an accepted route crossing. Sync routes or detach geography first. Nothing was saved.');
		}
		if (!canProceed() || this.disposed) throw new Error('Location synchronization cancelled or scope changed.');
		if (changed.size && !sameMapData(expected.document.generator.v2?.recipe.extent, proposed.generator.v2?.recipe.extent)) throw new Error('Sync the physical frame before moving connected Locations. Nothing was saved.');
		const inputs = changed.size ? await this.locationInputs(owner, expected, changed) : new Map([[expected.document.mapId, expected]]);
		const planned = changed.size ? planLocationSynchronization(new Map([...inputs].map(([id, s]) => [id, s.document])), expected.document, structuredClone(proposed)) : new Map([[expected.document.mapId, structuredClone(proposed)]]);
		if (shared && (sharedNotes.length || sharedNames.length)) {
			for (const [id, snapshot] of noted) if (!inputs.has(id)) inputs.set(id, snapshot);
			planSharedPlaces(new Map([...inputs].map(([id, snapshot]) => [id, snapshot.document])), planned, expected.document.mapId, sharedNotes, sharedNames, shared.placesOf, shared.exists);
		}
		if (changed.size || routeChange) {
			for (const [id, doc] of planned) planned.set(id, reconcileRouteLocations(inputs.get(id)!.document, doc, { canProceed }));
			await this.planAutomaticRoutes(owner, inputs, planned, canProceed);
		}
		if (!changed.size && planned.size === 1) return this.saveLocked(owner, expected, proposed, canProceed);
		return this.saveConnectedPlansLocked(owner, expected, inputs, planned, canProceed);
	}
	/** The existing connected-save transaction also accepts preplanned linked generation.
	 * Its inherited blocks have already passed the generation/adoption authority checks. */
	private async saveConnectedPlansLocked(owner: MapsOwnerScope, expected: MapSnapshot, inputs: Map<string, MapSnapshot>, planned: Map<string, MapDocument>, canProceed: () => boolean, upgradeV2 = false): Promise<MapSnapshot> {
		const attempts: { expected: MapSnapshot; proposed: MapDocument; prepared: PreparedMap; content: string }[] = [];
		// Records name the revisions this transaction will actually accept, including newly
		// adopted children whose input revision has not yet been incremented by storage.
		for (const doc of planned.values()) for (const binding of doc.childMaps) {
			const child = binding.childMapId && planned.get(binding.childMapId);
			if (child && binding.continuity?.mode === 'linked') binding.continuity.childMapRevision = inputs.get(child.mapId)!.document.revision + 1;
		}
		// Validate and reconcile every document before the first write. Only reached maps are cloned.
		for (const [id, doc] of [...planned].sort((a, b) => Number(a[1].scale === 'country') - Number(b[1].scale === 'country'))) {
			const before = inputs.get(id)!, next = doc;
			const prepared = prepareMap(next, before.document.revision + 1);
			attempts.push({ expected: before, proposed: next, prepared, content: prepared.content });
		}
		const written: typeof attempts = [], saved = new Map<string, MapSnapshot>(); let synchronized = false;
		this.synchronizingLocations = true;
		try {
			for (const attempt of attempts) {
				const chainGuard = this.inventoryGuard({ maps: attempts.map(a => saved.get(a.expected.document.mapId) ?? a.expected) });
				// Check every not-yet-written participant immediately before each guarded process.
				for (const remaining of attempts) {
					const current = saved.get(remaining.expected.document.mapId) ?? remaining.expected, file = this.vault.getAbstractFileByPath(current.path);
					if (!(file instanceof TFile) || !this.scopeCurrent(current) || await this.vault.read(file) !== current.content) throw new Error('A connected map changed during synchronization. Nothing was accepted.');
				}
				written.push(attempt);
				saved.set(attempt.expected.document.mapId, await this.saveLocked(owner, attempt.expected, attempt.proposed, canProceed, upgradeV2 && attempt.expected.document.mapId === expected.document.mapId, true, null, chainGuard, false, false, attempt.prepared));
			}
			if (!canProceed() || this.disposed) throw new Error('Location synchronization cancelled before acceptance.');
			const acceptedGuard = this.inventoryGuard({ maps: [...saved.values()] });
			for (const snapshot of saved.values()) { const file = this.vault.getAbstractFileByPath(snapshot.path); if (!(file instanceof TFile) || !this.scopeCurrent(snapshot) || await this.vault.read(file) !== snapshot.content) throw new Error('A connected map changed before acceptance.'); }
			if (!acceptedGuard() || !canProceed()) throw new Error('A connected map changed before acceptance.');
			synchronized = true;
		} catch (error) {
			const failures: string[] = [];
			for (const attempt of written.reverse()) try {
				const file = this.vault.getAbstractFileByPath(attempt.expected.path);
				if (!(file instanceof TFile) || !this.scopeCurrent(attempt.expected)) throw new Error('A participant moved or was replaced during rollback.');
				if (await this.vault.read(file) !== attempt.expected.content) await this.restoreLocked(attempt.expected, attempt.content);
			} catch (failure) {
				const file = this.vault.getAbstractFileByPath(attempt.expected.path);
				if (!(file instanceof TFile) || !this.scopeCurrent(attempt.expected) || await this.vault.read(file) !== attempt.expected.content) failures.push(`${attempt.expected.path}: ${String(failure)}`);
			}
			if (failures.length) {
				const repair = await this.repairRecord(owner, { action: 'Connected map synchronization', maps: attempts.map(a => ({ path: a.expected.path, before: a.expected.content, attempted: a.content })), failures });
				throw new Error(`Connected map synchronization needs repair. Later edits were preserved. ${repair}`);
			}
			throw error;
		} finally {
			this.synchronizingLocations = false;
			if (!synchronized) this.emit({ reason: 'external', paths: attempts.map(a => a.expected.path) });
		}
		this.emit({ reason: 'synchronize', paths: attempts.map(a => a.expected.path) });
		return saved.get(expected.document.mapId)!;
	}
	/** The explicit V1 to V2 upgrade of a Region or a Country only; ordinary save continues to refuse generator identity changes. */
	async upgradeRegionV2(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean): Promise<MapSnapshot> {
		if (!upgradesToV2(expected.document, proposed) || !proposed.layers.length) throw new Error('Invalid V2 upgrade.');
		return this.exclusive(() => this.saveLocked(owner, expected, proposed, canProceed, true));
	}
	/** An accepted Azgaar import onto the empty, independent map it was reviewed for. The owner's catalog is asked again here, so a
	 * map that gained content or a parent since the preview refuses; a failure leaves the map as it was. */
	async applyAzgaarImport(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(async () => {
			const { catalog, refusal } = await this.sourceAudit(owner, expected.document, azgaarTargetRefusal); if (catalog.issues.length) throw new Error('Maps inventory needs repair before import.');
			if (refusal) throw new Error(refusal);
			if (!proposed.generator.v2?.imported) throw new Error('This proposal is not an import.');
			return this.saveLocked(owner, expected, proposed, canProceed, true);
		});
	}
	/** Convert to procedural: the one save that may replace imported ground, after its review. A parent or child sharing that ground refuses. */
	async convertImported(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(async () => {
			const { catalog, refusal } = await this.sourceAudit(owner, expected.document, linkedGeographyRefusal); if (catalog.issues.length) throw new Error('Maps inventory needs repair before conversion.');
			if (refusal) throw new Error(refusal);
			if (!expected.document.generator.v2?.imported || proposed.generator.v2?.imported || !proposed.layers.length) throw new Error('This proposal is not a conversion of an imported map.');
			return this.saveLocked(owner, expected, proposed, canProceed, true);
		});
	}
	/** Why this map cannot use an influence drawing now, or null. Authoritative only for the moment it reads: Apply and generation ask again. */
	async influenceAccess(owner: MapsOwnerScope, expected: MapSnapshot): Promise<string | null> {
		const catalog = await this.summaryInventory(owner);
		return influenceRefusal(expected.document, catalog.maps.map(map => map.links), catalog.issues);
	}
	/** **Apply**: saves the drawing, or removes it when all grids are neutral, and touches nothing else. Layers it would change derive stale through their keys; only an explicit generation changes geography. */
	async applyInfluence(owner: MapsOwnerScope, expected: MapSnapshot, grids: InfluenceGrids, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(async () => {
			const refusal = await this.influenceAccess(owner, expected); if (refusal) throw new Error(`${refusal} Nothing was saved.`);
			return this.saveLocked(owner, expected, withInfluence(expected.document, grids), canProceed, false, false, null, undefined, false, true);
		});
	}
	/** Removing a dormant drawing needs no physical-authoring eligibility: it changes no geography. */
	async removeInfluence(owner: MapsOwnerScope, expected: MapSnapshot, canProceed: () => boolean): Promise<MapSnapshot> {
		return this.exclusive(() => this.saveLocked(owner, expected, withInfluence(expected.document, {}), canProceed, false, false, null, undefined, false, true));
	}
	async restoreLocked(expected: Pick<StoredSnapshot, 'path' | 'content'>, attempted: string): Promise<void> {
		const file = this.vault.getAbstractFileByPath(expected.path); if (!(file instanceof TFile)) throw new Error(`${expected.path} moved or disappeared during rollback.`);
		await this.processMap(file, observed => {
			if (observed !== expected.content && observed !== attempted) throw new Error(`${expected.path} changed during rollback; review its revisions.`);
			return expected.content;
		}); this.changed(expected.path);
	}
	async repairRecord(owner: MapsOwnerScope, record: Record<string, unknown>): Promise<string> {
		const path = `${owner.folder}/repair-${crypto.randomUUID()}.json`;
		await this.vault.create(path, JSON.stringify({ kind: 'saga-maps-repair', ...record }, null, 2) + '\n'); return path;
	}
	/** Called only from this store's serialized queue, including cross-file transactions. */
	async saveLocked(owner: MapsOwnerScope, expected: MapSnapshot, proposed: MapDocument, canProceed: () => boolean, upgradeV2 = false, inheritance = false,
		/** The explicit detach transaction only: the object whose link this save ends. Nothing else may end one. */ detach: string | null = null, transactionGuard?: () => boolean, atomicEdit = false, /** The Apply transaction only: nothing else may edit a drawing. */ influenceEdit = false,
		/** This proposal as a paired save already validated and wrote it out before its first write. */ prepared?: PreparedMap): Promise<MapSnapshot> {
		// Every sibling still needs full validated catalog preflight, but ordinary saves
		// consume only this map's geometry. Re-expanding evicted siblings on each layer
		// toggle defeats the idle budget and repeats the whole cold owner validation.
		const inventory = await this.documents(owner, new Set([expected.document.mapId]));
		if (inventory.issues.length) throw new Error(inventory.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
		const current = inventory.maps.find(map => map.document.mapId === expected.document.mapId);
		if (!current) throw new Error('Map disappeared or needs repair.');
		const catalog = await this.summaryInventory(owner);
		if (catalog.issues.length) throw new Error(catalog.issues.map(issue => `${issue.path}: ${issue.message}`).join('\n'));
		if (!this.readCurrent(current)) throw new Error('Map changed during save preflight. Reload and review.');
		const guard = this.inventoryGuard(catalog), exists = new Set(catalog.maps.map(map => map.mapId));
		if (!this.scopeCurrent(expected) || current.content !== expected.content || current.path !== expected.path || current.document.revision !== expected.document.revision) throw new Error('Map changed externally or in another leaf. Reload and review before saving.');
		// Imported ground changes only in the two explicit transactions above, whatever path a proposal came from.
		const held = expected.document.generator.v2?.imported, explicit = upgradeV2 && (held ? !proposed.generator.v2?.imported : !expected.document.layers.length);
		if ((held || proposed.generator.v2?.imported) && !explicit && importedGroundChanged(expected.document, proposed)) throw new Error(`${IMPORTED_REFUSAL} Nothing was saved.`);
		// A drawing changes only through Apply, and goes to sleep only with the link that binds its map. Generation never edits it.
		const drawn = expected.document.generator.v2?.influence, drawing = proposed.generator.v2?.influence;
		if (!influenceEdit && !sameMapData(drawn, drawing) && !(drawn && sameMapData(dormantConfig({ influence: drawn }).influence, drawing))) throw new Error('An influence drawing changes only through Apply. Nothing was saved.');
		// Consuming a drawing needs the complete relationship state, which another map may hold. The validated catalog read above has it.
		if (drawing?.state === 'active' && proposed.layers.some(layer => layer.generatedWith?.key !== expected.document.layers.find(item => item.id === layer.id)?.generatedWith?.key)) {
			const refusal = influenceRefusal(expected.document, catalog.maps.map(map => map.links), catalog.issues);
			if (refusal) throw new Error(`${refusal} Nothing was saved.`);
		}
		if (proposed.mapId !== expected.document.mapId || proposed.locationPath !== expected.document.locationPath
			|| proposed.scale !== expected.document.scale || (proposed.generator.id !== expected.document.generator.id && !(upgradeV2 && upgradesToV2(expected.document, proposed))) || proposed.generator.version !== expected.document.generator.version
			|| JSON.stringify(proposed.owner) !== JSON.stringify(expected.document.owner)) throw new Error('Map identity cannot change through an ordinary save.');
		// Independent extent changes regenerate free routes; retained protected geometry fixes that frame.
		// Explicit linked frame transactions transport it through the accepted old/new transforms.
		// An explicit purge/reset removes them rather than transporting them, and may change the frame.
		const protectedRoutes = routesLayer(expected.document)?.routes?.edges;
		if (!inheritance && protectedRoutes?.some(edge => edge.placementState === 'pinned' || edge.origin === 'authored') && JSON.stringify(proposed.generator.v2?.recipe.extent) !== JSON.stringify(expected.document.generator.v2?.recipe.extent)) {
			const retainedRoutes = new Set(routesLayer(proposed)?.routes?.edges.map(edge => edge.id) ?? []);
			if (protectedRoutes.some(edge => retainedRoutes.has(edge.id) && (edge.placementState === 'pinned' || edge.origin === 'authored')))
				throw new Error('Pinned and Authored routes fix this map’s physical frame. Route transport for extent changes is not supported yet; nothing was saved.');
		}
		// Linked geography ends only by an explicit detach. While the child map exists, no edit, unlink, hand-over or regeneration may drop its record.
		const broken = continuityBreaks(expected.document, proposed).filter(id => exists.has(expected.document.childMaps.find(binding => binding.objectId === id)?.childMapId ?? ''));
		if (broken.length) throw new Error('This change would discard linked geography: the child map of this area shows the same ground and is kept continuous with it. Nothing was saved. Keep the child map bound; an explicit detach is the only way to end the link (Detach geography, on the linked area or on its child map), and a link whose child map file no longer exists can be unlinked.');
		// A record becomes detached in the explicit detach transaction and nowhere else, and that transaction changes nothing else of it.
		for (const binding of expected.document.childMaps) {
			const next = proposed.childMaps.find(item => item.objectId === binding.objectId)?.continuity; if (binding.continuity?.mode !== 'linked' || next?.mode !== 'detached') continue;
			// (`detach` names the object of an explicit link transaction; only Detach geography proposes this record.)
			if (detach !== binding.objectId || !sameMapData(next, { ...binding.continuity, mode: 'detached', continuityRevision: binding.continuity.continuityRevision + 1 })) throw new Error('Linked geography ends only through Detach geography, on the linked area or on its child map. Nothing was saved.');
		}
		if (!inheritance && JSON.stringify(proposed.generator.v2?.inherited) !== JSON.stringify(expected.document.generator.v2?.inherited)) throw new Error('This map’s footprint, extent and inherited features come from its parent area and cannot be changed here. Nothing was saved.');
		if (!inheritance && detach === null) for (const node of routesLayer(expected.document)?.routes?.nodes ?? []) if (node.lineage) {
			const next = routesLayer(proposed)?.routes?.nodes.find(n => n.id === node.id);
			if (!next?.lineage || next.lineage.mapId !== node.lineage.mapId || next.lineage.crossingId !== node.lineage.crossingId || next.point.some((v, k) => Math.abs(v - node.point[k]!) > 2e-9))
				throw new Error('This change would discard or move an accepted route crossing. Sync routes or detach geography first. Nothing was saved.');
		}
		// A Region map this map was generated around stays its fixed ground while the two are linked and the Region map exists.
		const unprotected = (expected.document.generator.v2?.protected ?? []).filter(block => block.objectId !== detach && expected.document.childMaps.some(binding => binding.objectId === block.objectId && binding.continuity?.mode === 'linked')
			&& exists.has(block.childMapId) && !proposed.generator.v2?.protected?.some(next => next.objectId === block.objectId && next.childMapId === block.childMapId));
		if (unprotected.length) throw new Error('This change would stop keeping an existing Region map as fixed ground of this map, and would generate other geography where that Region lies. Nothing was saved.');
		proposed = reconcileRouteLocations(expected.document, proposed, { canProceed });
		const revision = expected.document.revision + 1, ready = prepared && proposed.generator.v2 && sameMapData({ ...proposed, revision }, prepared.document) ? prepared : undefined;
		const document = ready?.document ?? structuredClone(proposed); document.revision = revision;
		recordCountryPointChanges(expected.document, document);
		const acceptedRoutes = routesLayer(expected.document)?.routes;
		let routeEdit = !!document.generator.v2 && !sameMapData(routesLayer(expected.document), routesLayer(document));
		if (!routeEdit && acceptedRoutes?.nodes.some(n => n.objectId)) {
			// An impossible/protected move keeps the graph for derived review, but its Location write needs the same final cancellation/rollback gate.
			const attached = new Set(acceptedRoutes.nodes.flatMap(n => n.objectId ? [n.objectId] : []));
			const before = new Map(expected.document.objects.filter(o => attached.has(o.id)).map(o => [o.id, o.geometry]));
			routeEdit = document.objects.some(o => attached.has(o.id) && !sameMapData(before.get(o.id), o.geometry));
		}
		return this.commitRecord(owner, expected, current, document, guard, canProceed, transactionGuard, routeEdit || atomicEdit, ready?.content);
	}
	/** One exact-byte final writer for both source modes. Source-specific proposal
	 * gates run above it; this is also the existing procedural rollback boundary. */
	private async commitRecord<D extends MapRecord>(owner: MapsOwnerScope, expected: MapRecordSnapshot, current: MapRecordSnapshot, document: D,
		guard: () => boolean, canProceed: () => boolean, transactionGuard?: () => boolean, routeEdit = false, /** This very document's validated text, when it is already written out. */ ready?: string): Promise<MapSnapshot<D>> {
		const content = ready ?? serializeMapRecord(document), file = this.vault.getAbstractFileByPath(expected.path);
		if (!(file instanceof TFile) || !this.folder(owner)?.children.includes(file)) throw new Error('The map moved outside its owner folder.');
		let attemptedWrite = false;
		try {
			await this.processMap(file, observed => {
				// Matching bytes are the already validated current snapshot; reuse its revision without unpacking geometry again.
				if (!guard() || transactionGuard && !transactionGuard() || !canProceed() || this.disposed || !this.scopeCurrent(expected) || observed !== expected.content || current.document.revision !== expected.document.revision) throw new Error('Map save cancelled or stale. Reload and review.');
				attemptedWrite = true; return content;
			});
			if (routeEdit && (!canProceed() || this.disposed)) throw new Error('Route edit cancelled before acceptance.');
		} catch (error) {
			if (routeEdit) this.changed(expected.path);
			if (routeEdit && attemptedWrite) {
				try { await this.restoreLocked(expected, content); }
				catch (failure) {
					const observed = await this.vault.read(file);
					// Native process may restore exact bytes and then reject; those bytes still prove rollback.
					if (observed !== expected.content) {
						await this.repairRecord(owner, { action: 'Route edit rollback', path: expected.path, before: expected.content, attempted: content, observed, failure: String(failure) });
						throw new Error(`Route edit failed and rollback needs repair. Later edits were preserved. ${String(failure)}`);
					}
				}
			}
			throw error;
		}
		const snapshot = this.stampSnapshot({ path: expected.path, content, document, stale: false }); this.acceptReferenced(snapshot); this.emit({ reason: 'write', paths: [snapshot.path] }); return this.cloneSnapshot(snapshot);
	}
}
