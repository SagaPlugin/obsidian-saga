import { TFile, TFolder, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredPathContains, effectivePlanningRootOf } from '../../core/projects';
import { saveConfigurationSnapshot } from '../../planning/planning-file-operations';
import { moveSettingsVersions } from '../../planning/knowledge/knowledge-configuration';
import { KnowledgeRecovery, type KnowledgePending } from '../../planning/knowledge/knowledge-recovery';
import { createFileViaTemporaryRename } from '../../shared/safe-file-create';
import { trashVaultEntry } from '../../shared/vault-trash';
import { newHistoryId } from '../history/lore-history-model';
import { HistoryVaultIO, type HistoryJournal, type HistoryParticipant } from '../history/storage/lore-history-transaction';
import {
	collectionBytes, isFormerRelationship, minimalVersion, newCollection, parseCollection, presentedLabel, relationshipClaims, relationshipPathKey, requireRelationships, sameRelationshipOwner,
	type LoreRelationship, type RelationshipClaim, type RelationshipCollection, type RelationshipEndpoint, type RelationshipOwner, type RelationshipSide, type RelationshipType
} from './relationship-model';
import { RELATIONSHIPS_DOCUMENT, relationshipScope } from './relationship-owner';
import { MAPS_FOLDER, isMapFileName, mapBytes, mapFileName, parseMap, type RelationshipMap } from './relationship-map';
import { eventAnchorKey, relationshipEventIndex, type RelationshipEventChange } from './relationship-history';
import { saveWithTargets, type KnowledgeTarget, type KnowledgeTargetAnchor } from '../../planning/knowledge/knowledge-authority';
import { anchorKey } from '../../planning/knowledge/knowledge-model';

/** One map document as read: its validated map, or why it cannot be read (kept for repair, never rewritten). */
export interface RelationshipMapEntry { mapId: string; file: TFile; bytes: string; map: RelationshipMap | null; error?: string }

/** One read of the active owner's collection. `collection` is null while the owner has none: nothing has been written. */
export interface RelationshipSnapshot {
	readonly projectId: string;
	readonly owner: RelationshipOwner;
	readonly claim: RelationshipClaim | null;
	readonly collection: RelationshipCollection | null;
	/** Why this owner cannot hold relationships yet (no usable Planning root); reading still works. */
	readonly unavailable: string | null;
}
/** A relationship as one of its notes sees it, under its Latest label. `ended` marks a former relationship. */
export interface NoteRelationship {
	readonly relationship: LoreRelationship; readonly type: RelationshipType; readonly side: RelationshipSide;
	readonly label: string; readonly counterpart: RelationshipEndpoint; readonly ended: boolean;
}
interface Proof {
	key: string; generation: number; file: TFile | null; bytes: string | null; lookup?: Map<string, NoteRelationship[]>; provisional?: RelationshipCollection;
	events?: ReadonlyMap<string, readonly RelationshipEventChange[]>;
}

/**
 * The Lore relationship authority's storage (docs/lore-relationships.md). It keeps at most one validated snapshot, for
 * the active project's owner, and derives a per-note lookup from it, so Lore Details navigation never re-reads the
 * collection. Only events on claimed collection paths, a changed owner, root or claim, rename maintenance (which writes
 * through the vault) and its own saves invalidate it. An owner without a claim reads nothing. Nothing runs on load.
 */
export class RelationshipStorage {
	readonly recovery: KnowledgeRecovery;
	private cached: { snapshot: RelationshipSnapshot; proof: Proof } | null = null;
	private reading: Promise<RelationshipSnapshot> | null = null;
	private readonly proofs = new WeakMap<RelationshipSnapshot, Proof>();
	private generation = 0;
	private disposed = false;
	/** While a save of ours runs, invalidation is recorded but announced once when it ends. */
	private quiet = 0;
	private readonly listeners = new Set<() => void>();
	constructor(private plugin: SagaPlugin, private barrier: (action: () => Promise<void>) => Promise<void>) {
		this.recovery = new KnowledgeRecovery(plugin.app, {
			label: 'Relationships',
			pending: () => plugin.settings.relationshipPending ?? [],
			setPending: value => this.setPending(value),
			configuration: () => JSON.stringify([plugin.settings.projects, plugin.settings.series, plugin.settings.activeProjectId]),
			configurationRecovery: (journal, action) => plugin.recoverKnowledgeConfiguration(journal, action),
		});
	}
	private get app(): App { return this.plugin.app; }

	/** A consumer's subscription. The cached snapshot is released with the last one. */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => { this.listeners.delete(listener); if (!this.listeners.size) this.release(); };
	}
	private emit() { for (const listener of [...this.listeners]) listener(); }
	private release() { this.cached = null; this.reading = null; }
	invalidate() { this.generation++; this.release(); if (!this.quiet) this.emit(); }
	dispose() { this.disposed = true; this.invalidate(); this.listeners.clear(); this.mapListeners.clear(); this.mapsCache = null; }
	/** Vault events: only a claimed collection, its folder or an ancestor of it concerns relationships. */
	collectionChanged(path: string) {
		const claims = this.plugin.settings.relationshipClaims;
		if (!Array.isArray(claims) || !claims.length) return;
		const folders = claims.flatMap(claim => typeof claim?.folder === 'string' ? [claim.folder] : []);
		// A map's own change concerns map consumers only: arranging cards never invalidates the collection snapshot.
		if (folders.some(folder => configuredPathContains(folder + '/' + MAPS_FOLDER, path))) { this.invalidateMaps(); return; }
		if (folders.some(folder => configuredPathContains(path, folder) || configuredPathContains(folder, path))) { this.invalidate(); this.invalidateMaps(); }
	}
	private mapsGeneration = 0;
	private mapsCache: { key: string; generation: number; entries: Promise<RelationshipMapEntry[]> } | null = null;
	private readonly mapListeners = new Set<() => void>();
	/** Map consumers (the workspace); the map list is released with the last one. */
	subscribeMaps(listener: () => void): () => void {
		this.mapListeners.add(listener);
		return () => { this.mapListeners.delete(listener); if (!this.mapListeners.size) this.mapsCache = null; };
	}
	private invalidateMaps() { this.mapsGeneration++; this.mapsCache = null; if (!this.quiet) for (const listener of [...this.mapListeners]) listener(); }
	/** The owner's maps, read once per change of the maps folder. Nothing is read for an owner without a collection. */
	maps(snapshot: RelationshipSnapshot): Promise<RelationshipMapEntry[]> {
		if (!snapshot.claim) return Promise.resolve([]);
		const key = this.identity(snapshot.projectId);
		if (this.mapsCache?.key === key && this.mapsCache.generation === this.mapsGeneration) return this.mapsCache.entries;
		const claim = snapshot.claim, generation = this.mapsGeneration;
		const entries = (async () => {
			const folder = this.app.vault.getAbstractFileByPath(this.scope(snapshot.projectId).folder + '/' + MAPS_FOLDER);
			if (!(folder instanceof TFolder)) return [];
			const result: RelationshipMapEntry[] = [];
			for (const file of folder.children) {
				if (!(file instanceof TFile)) continue;
				const mapId = file.name.replace(/\.json$/u, ''), bytes = await this.app.vault.read(file);
				if (!isMapFileName(file.name)) { result.push({ mapId, file, bytes, map: null, error: 'Not a relationship map: ' + file.name }); continue; }
				try {
					const map = parseMap(bytes, claim);
					result.push(map.mapId === mapId ? { mapId, file, bytes, map } : { mapId, file, bytes, map: null, error: 'The map’s file name and identity differ.' });
				} catch (error) { result.push({ mapId, file, bytes, map: null, error: error instanceof Error ? error.message : String(error) }); }
			}
			return result.sort((a, b) => (a.map?.name ?? a.mapId).localeCompare(b.map?.name ?? b.mapId));
		})();
		if (this.mapListeners.size) this.mapsCache = { key, generation, entries };
		return entries;
	}
	/**
	 * Creates (`entry` null) or replaces one map document as one guarded write. Hidden relationships that no longer exist
	 * are dropped. A map needs its collection, so an owner without one first publishes the starter catalogue.
	 */
	saveMap(snapshot: RelationshipSnapshot, entry: RelationshipMapEntry | null, map: RelationshipMap, current: () => boolean): Promise<RelationshipMapEntry> {
		return this.serialized(async () => {
			const proof = this.proofs.get(snapshot), owner = this.ownerKey(snapshot.projectId);
			const guard = () => !this.disposed && current() && this.plugin.settings.activeProjectId === snapshot.projectId && owner === this.ownerKey(snapshot.projectId);
			requireRelationships(proof && guard() && proof.key === this.identity(snapshot.projectId), 'The active project or its relationships changed. Reopen the map.');
			this.assertAvailable(snapshot.owner);
			this.quiet++;
			try {
				if (!snapshot.claim) await this.write(snapshot, proof, collection => collection, guard);
				const scope = this.scope(snapshot.projectId);
				requireRelationships(scope.claim && scope.claim.collectionId === map.collectionId && sameRelationshipOwner(map.owner, scope.owner), 'This map belongs to another collection.');
				const known = new Set((snapshot.collection ?? proof.provisional)?.relationships.map(r => r.id) ?? []);
				const next: RelationshipMap = { ...map, hiddenRelationships: map.hiddenRelationships.filter(id => known.has(id)), revision: entry?.map ? entry.map.revision + 1 : 1 };
				const bytes = mapBytes(next), folderPath = scope.folder + '/' + MAPS_FOLDER, path = folderPath + '/' + mapFileName(map.mapId);
				if (entry) {
					const file = this.app.vault.getAbstractFileByPath(path);
					requireRelationships(file instanceof TFile && file === entry.file && await this.app.vault.read(file) === entry.bytes && guard(), 'The map changed since it was opened. Reopen it and try again.');
					await this.app.vault.process(file, actual => { requireRelationships(actual === entry.bytes && guard(), 'Map save conflict. Reopen the map.'); return bytes; });
				} else {
					if (!this.app.vault.getAbstractFileByPath(folderPath)) await this.app.vault.createFolder(folderPath);
					const folder = this.app.vault.getAbstractFileByPath(folderPath);
					requireRelationships(folder instanceof TFolder && !this.app.vault.getAbstractFileByPath(path) && guard(), 'The maps folder is unavailable or the map already exists.');
					await createFileViaTemporaryRename(this.app, { destinationPath: folderPath, finalPath: path, content: bytes, pendingPrefix: 'saga_relationship_map_pending', publicationGuard: guard,
						validateBeforeRename: () => requireRelationships(guard() && !this.app.vault.getAbstractFileByPath(path), 'The map destination became occupied.') });
				}
				const written = this.app.vault.getAbstractFileByPath(path);
				requireRelationships(written instanceof TFile && await this.app.vault.read(written) === bytes, 'The map write needs review.');
				return { mapId: next.mapId, file: written, bytes, map: next };
			} finally { this.quiet--; this.invalidateMaps(); if (!snapshot.claim) this.invalidate(); }
		});
	}
	/** Deletes a map document (to the trash): the presentation only; notes and relationships are untouched. */
	deleteMap(snapshot: RelationshipSnapshot, entry: RelationshipMapEntry, current: () => boolean): Promise<void> {
		return this.serialized(async () => {
			requireRelationships(current() && this.plugin.settings.activeProjectId === snapshot.projectId && this.app.vault.getAbstractFileByPath(entry.file.path) === entry.file
				&& await this.app.vault.read(entry.file) === entry.bytes, 'The map changed since it was opened. Reopen it and try again.');
			this.quiet++;
			try { await trashVaultEntry(this.app, entry.file); }
			finally { this.quiet--; this.invalidateMaps(); }
		});
	}
	/** Settings changes: the snapshot follows only its owner, roots and claim. */
	configurationChanged() {
		if (this.cached && this.cached.proof.key !== this.identity(this.cached.snapshot.projectId)) this.invalidate();
	}
	/** The owner and root a save is guarded by. A first save changes the claim and the pending locator itself. */
	private ownerKey(projectId: string) {
		const settings = this.plugin.settings, project = settings.projects.find(p => p.id === projectId);
		const owner = project?.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: projectId };
		return JSON.stringify([projectId, settings.activeProjectId, owner, project ? effectivePlanningRootOf(settings, projectId) ?? null : null]);
	}
	/** What a snapshot depends on: owner and root, the owner's claim and any pending journal. */
	private identity(projectId: string) {
		const settings = this.plugin.settings, project = settings.projects.find(p => p.id === projectId);
		const owner: RelationshipOwner = project?.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: projectId };
		const claims = Array.isArray(settings.relationshipClaims) ? settings.relationshipClaims : [];
		return JSON.stringify([this.ownerKey(projectId), claims.find(claim => claim?.owner?.kind === owner.kind && claim.owner.id === owner.id) ?? null, this.pendingFor(owner)]);
	}
	private ownerOf(projectId: string): RelationshipOwner {
		const project = this.plugin.settings.projects.find(p => p.id === projectId);
		requireRelationships(project, 'That project no longer exists.');
		return project.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: projectId };
	}
	pendingFor(owner: RelationshipOwner): boolean {
		const settings = this.plugin.settings, concerns = (p: KnowledgePending) => sameRelationshipOwner(p.owner, owner) || sameRelationshipOwner(p.resultOwner, owner);
		return (settings.relationshipPending ?? []).some(concerns) || (settings.knowledgePending ?? []).some(p => p.ownerTransition && concerns(p));
	}
	/** An interrupted relationship journal, or a Knowledge-held owner move that carried the collection, blocks writes. */
	assertAvailable(owner: RelationshipOwner) {
		this.recovery.assertAvailable(owner);
		const move = this.plugin.settings.knowledgePending?.find(p => p.ownerTransition && (sameRelationshipOwner(p.owner, owner) || sameRelationshipOwner(p.resultOwner, owner)));
		requireRelationships(!move, 'Review pending Knowledge operation ' + move?.operationId + ' before changing this owner.');
	}
	/** The claimed collection of a project's owner, for manuscript restructuring; null while the owner has none. */
	collectionOf(projectId: string): { path: string; claim: RelationshipClaim } | null {
		const scope = this.scope(projectId);
		if (!scope.claim) return null;
		this.assertAvailable(scope.claim.owner);
		return { path: scope.folder + '/' + RELATIONSHIPS_DOCUMENT, claim: scope.claim };
	}
	private scope(projectId: string) {
		const entry = (p: string) => p === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(p);
		return relationshipScope(this.plugin.settings, projectId, p => entry(p) instanceof TFolder ? 'folder' : entry(p) ? 'file' : 'missing',
			p => { const folder = entry(p); return folder instanceof TFolder ? folder.children.map(f => f.name) : []; });
	}

	/** The active project's owner's snapshot, read once and reused until invalidated. */
	snapshot(projectId: string): Promise<RelationshipSnapshot> {
		const key = this.identity(projectId);
		if (this.cached && this.cached.proof.key === key && this.cached.proof.generation === this.generation) return Promise.resolve(this.cached.snapshot);
		if (this.reading) return this.reading.then(() => this.snapshot(projectId), () => this.snapshot(projectId));
		const reading = this.read(projectId, key).finally(() => { if (this.reading === reading) this.reading = null; });
		this.reading = reading;
		return reading;
	}
	private async read(projectId: string, key: string): Promise<RelationshipSnapshot> {
		requireRelationships(!this.disposed, 'Relationships closed.');
		const generation = this.generation, owner = this.ownerOf(projectId);
		requireRelationships(!this.pendingFor(owner), 'Relationships need recovery. Run “Review interrupted Relationships operation”.');
		const claim = relationshipClaims(this.plugin.settings.relationshipClaims).find(c => sameRelationshipOwner(c.owner, owner)) ?? null;
		let unavailable: string | null = null, file: TFile | null = null, bytes: string | null = null, collection: RelationshipCollection | null = null;
		if (claim) {
			const scope = this.scope(projectId), path = scope.folder + '/' + RELATIONSHIPS_DOCUMENT, found = this.app.vault.getAbstractFileByPath(path);
			requireRelationships(found instanceof TFile && found.path === path && found.parent?.children.filter(f => f.name.toLowerCase() === RELATIONSHIPS_DOCUMENT).length === 1,
				'The claimed relationship collection is missing or ambiguous: ' + path + '. Restore its original file.');
			file = found; bytes = await this.app.vault.read(found); collection = parseCollection(bytes, claim);
			requireRelationships(this.app.vault.getAbstractFileByPath(path) === found, 'Relationships changed while opening.');
		} else if (!effectivePlanningRootOf(this.plugin.settings, projectId)) unavailable = 'Configure a Planning root for this project to add relationships.';
		requireRelationships(!this.disposed && generation === this.generation && key === this.identity(projectId), 'Relationships changed while opening.');
		const snapshot: RelationshipSnapshot = { projectId, owner, claim, collection, unavailable };
		const proof: Proof = { key, generation, file, bytes };
		this.proofs.set(snapshot, proof);
		if (this.listeners.size) this.cached = { snapshot, proof };
		return snapshot;
	}
	/** The catalogue a dialog offers: the collection, or before first use the starter catalogue that the first save writes. */
	catalogue(snapshot: RelationshipSnapshot): RelationshipCollection {
		const proof = this.proofs.get(snapshot);
		requireRelationships(proof, 'Reopen the relationships of this note.');
		return snapshot.collection ?? (proof.provisional ??= newCollection(snapshot.owner));
	}
	/** The note's relationships from either side, in catalogue order, from a lookup built once per snapshot. */
	relationshipsOf(snapshot: RelationshipSnapshot, path: string): readonly NoteRelationship[] {
		const proof = this.proofs.get(snapshot);
		if (!proof || !snapshot.collection) return [];
		if (!proof.lookup) {
			const lookup = new Map<string, NoteRelationship[]>(), types = new Map(snapshot.collection.types.map(type => [type.id, type]));
			for (const relationship of snapshot.collection.relationships) {
				const type = types.get(relationship.typeId)!;
				for (const side of ['source', 'target'] as const) {
					const key = relationshipPathKey(relationship[side].path), list = lookup.get(key) ?? [];
					list.push({ relationship, type, side, label: presentedLabel(type, side), counterpart: side === 'source' ? relationship.target : relationship.source, ended: isFormerRelationship(relationship) });
					lookup.set(key, list);
				}
			}
			proof.lookup = lookup;
		}
		return proof.lookup.get(relationshipPathKey(path)) ?? [];
	}
	/** Every relationship change anchored to an Event, from an index built once per snapshot on first use. Reads no chronology. */
	eventChanges(snapshot: RelationshipSnapshot, projectId: string, eventId: string): readonly RelationshipEventChange[] {
		const proof = this.proofs.get(snapshot);
		if (!proof || !snapshot.collection) return [];
		proof.events ??= relationshipEventIndex(snapshot.collection);
		return proof.events.get(eventAnchorKey(projectId, eventId)) ?? [];
	}

	private async serialized<T>(action: () => Promise<T>): Promise<T> {
		let done = false, result!: T;
		await this.barrier(async () => { requireRelationships(!this.disposed, 'Relationships closed.'); result = await action(); done = true; });
		requireRelationships(done, 'The relationship change was cancelled by unload.'); return result;
	}
	/**
	 * Applies `change` to the reviewed collection (the starter catalogue on first use) and publishes it as one guarded
	 * revision. Refuses when the owner, claim or bytes changed since `snapshot`, or when a newly named note is not in
	 * the owner's Lore index; a refusal writes nothing.
	 */
	save(snapshot: RelationshipSnapshot, change: (collection: RelationshipCollection) => RelationshipCollection, current: () => boolean): Promise<void> {
		return this.serialized(async () => {
			const proof = this.proofs.get(snapshot), owner = this.ownerKey(snapshot.projectId);
			const guard = () => !this.disposed && current() && this.plugin.settings.activeProjectId === snapshot.projectId && owner === this.ownerKey(snapshot.projectId);
			requireRelationships(proof && guard() && proof.key === this.identity(snapshot.projectId), 'The active project or its relationships changed. Reopen this relationship and try again.');
			this.quiet++;
			try { await this.write(snapshot, proof, change, guard); }
			finally { this.quiet--; this.invalidate(); }
		});
	}
	/**
	 * `save` for a change anchored to Events or Scenes that may not have an ID yet: Knowledge's guarded identity path reads
	 * or assigns each ID, then the collection is published through the same guarded write. `change` receives the anchors
	 * in target order. A failure after an ID was written names it, so a retry reuses it.
	 */
	saveWithTargets(snapshot: RelationshipSnapshot, targets: readonly KnowledgeTarget[],
		change: (collection: RelationshipCollection, anchors: readonly KnowledgeTargetAnchor[]) => RelationshipCollection, current: () => boolean): Promise<void> {
		if (!targets.length) return this.save(snapshot, collection => change(collection, []), current);
		const proof = this.proofs.get(snapshot), owner = this.ownerKey(snapshot.projectId);
		const guard = () => !this.disposed && current() && this.plugin.settings.activeProjectId === snapshot.projectId && owner === this.ownerKey(snapshot.projectId);
		return saveWithTargets(this.plugin, snapshot.owner, targets, {
			serialized: action => this.serialized(action),
			configuration: () => this.ownerKey(snapshot.projectId),
			assertReviewed: async () => {
				requireRelationships(proof && guard() && proof.key === this.identity(snapshot.projectId), 'The active project or its relationships changed. Reopen this relationship and try again.');
				this.assertAvailable(snapshot.owner);
			},
			build: (anchors, prepared) => {
				const base = structuredClone(snapshot.collection ?? proof!.provisional ?? newCollection(snapshot.owner));
				const next = change(base, anchors);
				collectionBytes({ ...next, version: minimalVersion(next.relationships) });
				const used = new Set(next.relationships.flatMap(r => [r.history?.start, ...r.history?.earlier?.map(p => p.until) ?? [], r.history?.ended]).flatMap(c => c ? [anchorKey(c.anchor)] : []));
				for (const anchor of prepared) requireRelationships(used.has(anchorKey(anchor)), 'Choose a change for this Event or Scene.');
				return next;
			},
			publish: async (next, valid) => {
				this.quiet++;
				try { await this.write(snapshot, proof!, () => structuredClone(next), () => guard() && valid()); }
				finally { this.quiet--; this.invalidate(); }
			},
			review: 'Review the relationship before retrying.', failure: 'The relationship was not saved.',
		}, current);
	}
	private async write(snapshot: RelationshipSnapshot, proof: Proof, change: (collection: RelationshipCollection) => RelationshipCollection, guard: () => boolean) {
		{
			this.assertAvailable(snapshot.owner);
			const scope = this.scope(snapshot.projectId);
			requireRelationships(sameRelationshipOwner(scope.owner, snapshot.owner) && JSON.stringify(scope.claim) === JSON.stringify(snapshot.claim), 'The relationship owner changed. Reopen this relationship.');
			const base = structuredClone(snapshot.collection ?? proof.provisional ?? newCollection(snapshot.owner));
			const next = change(structuredClone(base));
			next.revision = snapshot.collection ? base.revision + 1 : 1;
			// The lowest version that holds the content (D7): the first change makes version 2, removing the last makes 1.
			next.version = minimalVersion(next.relationships);
			// A note named anew must be an eligible Lore note of this owner; retained references may stay unresolved.
			const known = new Set(base.relationships.flatMap(r => [r.source, r.target].map(end => r.id + '\0' + end.path + '\0' + String(end.needsRepair))));
			const named = next.relationships.flatMap(r => [r.source, r.target].filter(end => !known.has(r.id + '\0' + end.path + '\0' + String(end.needsRepair))).map(end => end.path));
			if (named.length) await this.plugin.loreIndex.whenIdle();
			for (const path of named) requireRelationships(this.plugin.loreIndex.get(path)?.path === path && this.app.vault.getAbstractFileByPath(path) instanceof TFile,
				'Choose a Lore note of this project: ' + path + ' is not in its Lore root.');
			const after = collectionBytes(next);
			requireRelationships(guard(), 'The relationships changed while saving. Reopen this relationship.');
			const path = scope.folder + '/' + RELATIONSHIPS_DOCUMENT;
			if (snapshot.claim) {
				const file = this.app.vault.getAbstractFileByPath(path);
				requireRelationships(file instanceof TFile && file === proof.file && await this.app.vault.read(file) === proof.bytes && guard(), 'The relationships changed since you opened them. Reopen and try again.');
				await this.app.vault.process(file, bytes => {
					requireRelationships(bytes === proof.bytes && guard() && this.app.vault.getAbstractFileByPath(path) === file, 'Relationship save conflict. Reopen and try again.');
					return after;
				});
				requireRelationships(await this.app.vault.read(file) === after, 'The relationship write needs review.');
			} else await this.publishFirst(snapshot, scope.folder, path, next, after, guard);
		}
	}
	/** First use journals the claim and the collection together, as Knowledge's first ledger. */
	private async publishFirst(snapshot: RelationshipSnapshot, folder: string, path: string, collection: RelationshipCollection, after: string, guard: () => boolean) {
		const operationId = newHistoryId('operation');
		const stored = this.claimProjection(await this.plugin.loadData() as Record<string, unknown>);
		requireRelationships(JSON.stringify(stored.relationshipClaims) === JSON.stringify(this.plugin.settings.relationshipClaims) && guard(), 'Relationships configuration changed.');
		const claim: RelationshipClaim = { owner: snapshot.owner, folder, collectionId: collection.collectionId };
		const claims = relationshipClaims([...relationshipClaims(stored.relationshipClaims), claim]);
		const participants: HistoryParticipant[] = [
			{ kind: 'configuration', path: 'data.json', before: JSON.stringify(stored), after: JSON.stringify({ ...stored, relationshipClaims: claims }), attempted: false, outcome: 'unobserved' },
			{ kind: 'file', role: 'relationships', path, before: null, after, identity: collection.collectionId, nativeBefore: null, attempted: false, outcome: 'unobserved',
				temporaryPath: folder + '/__saga_relationships_pending_' + operationId + '.tmp' },
		];
		const journal: HistoryJournal = {
			kind: 'saga-lore-history-transaction', schemaVersion: 1, owner: snapshot.owner, configurationIdentity: this.recoveryConfiguration(), operationId,
			action: 'relationships-create', eventId: null, stateIds: [], status: 'prepared', revision: 1, participants,
		};
		await this.recovery.execute(folder, journal, this.io(false), guard, true);
	}
	private recoveryConfiguration() { const s = this.plugin.settings; return JSON.stringify([s.projects, s.series, s.activeProjectId]); }
	private claimProjection(stored: Record<string, unknown>): Record<string, unknown> {
		return stored.relationshipClaims === undefined ? {} : { relationshipClaims: stored.relationshipClaims };
	}
	private moves(expected?: string) {
		if (!expected) return false;
		const shape = JSON.parse(expected) as Record<string, unknown>;
		return Array.isArray(shape.commentChanges);
	}
	/** First publication owns just the claims field; an owner move uses the shared settings move projection. */
	private async readConfiguration(expected?: string): Promise<unknown> {
		if (this.moves(expected)) return this.plugin.knowledge.readConfiguration(expected);
		return this.claimProjection(await this.plugin.loadData() as Record<string, unknown>);
	}
	private writeConfiguration(data: Record<string, unknown>, expected?: string): Promise<void> {
		if (Array.isArray(data.commentChanges)) return this.plugin.knowledge.writeConfiguration(data, expected);
		return this.plugin.withSettingsWrite(async write => {
			const stored = await this.plugin.loadData() as Record<string, unknown>;
			requireRelationships(Object.keys(data).every(key => key === 'relationshipClaims'), 'Unexpected Relationships configuration.');
			requireRelationships(expected === undefined || JSON.stringify(this.claimProjection(stored)) === expected, 'Relationships configuration changed before writing.');
			const claims = data.relationshipClaims === undefined ? undefined : relationshipClaims(data.relationshipClaims);
			const next = { ...stored };
			if (claims) next.relationshipClaims = claims; else delete next.relationshipClaims;
			await saveConfigurationSnapshot(next, () => this.plugin.loadData(), write);
			if (claims) this.plugin.settings.relationshipClaims = claims; else delete this.plugin.settings.relationshipClaims;
		});
	}
	private setPending(pending: KnowledgePending[]) {
		return this.plugin.withSettingsWrite(async write => {
			const stored = await this.plugin.loadData() as Record<string, unknown>;
			requireRelationships(JSON.stringify(stored.relationshipPending) === JSON.stringify(this.plugin.settings.relationshipPending), 'Relationships recovery locators changed on disk.');
			const next = { ...stored };
			if (pending.length) next.relationshipPending = pending; else delete next.relationshipPending;
			await saveConfigurationSnapshot(next, () => this.plugin.loadData(), write);
			if (pending.length) this.plugin.settings.relationshipPending = pending; else delete this.plugin.settings.relationshipPending;
			const verified = await this.plugin.loadData() as Record<string, unknown>;
			requireRelationships(JSON.stringify(verified.relationshipPending) === JSON.stringify(next.relationshipPending), 'Relationships recovery reservation did not verify.');
		});
	}
	/** The journal I/O for first publication, owner moves and their recovery. */
	io(ownerMove: boolean) {
		return new HistoryVaultIO(this.app.vault, undefined, {
			versions: ownerMove ? moveSettingsVersions : undefined,
			read: expected => this.readConfiguration(expected),
			write: (data, expected) => this.writeConfiguration(data as Record<string, unknown>, expected),
		}, file => trashVaultEntry(this.app, file), undefined, async (p, guard) => {
			requireRelationships(p.role === 'relationships', 'Unexpected Relationships publication target.');
			const folder = p.path.slice(0, p.path.lastIndexOf('/'));
			await createFileViaTemporaryRename(this.app, {
				destinationPath: folder, finalPath: p.path, content: p.after, pendingPrefix: 'saga_relationships_pending', journalPendingPath: p.temporaryPath, publicationGuard: guard,
				validateBeforeRename: () => {
					const parent = this.app.vault.getAbstractFileByPath(folder);
					requireRelationships(parent instanceof TFolder && !parent.children.some(f => f.name.toLowerCase() === RELATIONSHIPS_DOCUMENT), 'Publication destination became occupied.');
				},
			});
		});
	}
	recover(id: string, choice: 'rollback' | 'complete') {
		return this.serialized(async () => {
			const movesOwner = this.plugin.settings.relationshipPending?.find(p => p.operationId === id)?.ownerTransition ?? false;
			try { await this.recovery.recover(id, choice, this.io(movesOwner), () => !this.disposed); }
			finally {
				this.invalidate();
				if (movesOwner) this.plugin.notifyProjectConfigurationSaved();
			}
		});
	}
}
