import { MarkdownView, TFile, TFolder, type App } from 'obsidian';
import { configuredPathContains, configuredPathKey } from '../../../core/projects';
import { HISTORY_EVENT_PROPERTY, HISTORY_PROPERTY, historyActiveState, historyDigest, historyId, newHistoryId, parseHistory, requireHistory, sameHistoryOwner, serializeHistory, type HistoryDocument } from '../lore-history-model';
import { assertHistoryCatalog, readHistoryProperty } from '../lore-history-properties';
import { readObsidianPropertyTypes } from '../../types/lore-property-types';
import { parseHistorySections } from '../lore-history-sections';
import type { HistoryOwnerScope } from './lore-history-owner';
import type { EffectiveLoreIndex } from '../../lore-index';
import type { LoreApplicabilityPreparation, SafeLoreEdit } from '../../lore-preparation';
import type { LoreTypeCatalog } from '../../types/lore-type-identity';
import type { LoreLinkDocuments } from '../../linking/lore-link-documents';
import { HistoryVaultIO, LoreHistoryTransactions, parseHistoryTransaction, type HistoryConfigurationIO, type HistoryJournal, type HistoryParticipant } from './lore-history-transaction';
import { createFileViaTemporaryRename, ensureVaultFolder } from '../../../shared/safe-file-create';
import type { HistoryOperationProposal } from '../editing/lore-history-operations';
import { validateTimelineEventPublication } from '../../../timeline/events/timeline-event';
import { trashVaultEntry } from '../../../shared/vault-trash';
import { deleteHistoryState, historyStateAfterDeletion, restoreHistoryState } from '../editing/lore-history-restore';
import { inspectIdentityProperty, buildIdentityProperty } from '../../../shared/identity-property';
import { inspectEventId, buildEventIdEdit } from '../../../timeline/events/timeline-event-identity';

export function inspectHistoryAssociation(content: string, key: typeof HISTORY_PROPERTY | typeof HISTORY_EVENT_PROPERTY = HISTORY_PROPERTY): string | null {
	return key === HISTORY_EVENT_PROPERTY ? inspectEventId(content) : inspectIdentityProperty(content, key, 'history');
}
export function buildHistoryAssociation(content: string, id: string, key: typeof HISTORY_PROPERTY | typeof HISTORY_EVENT_PROPERTY = HISTORY_PROPERTY, checked = true): SafeLoreEdit | null {
	return key === HISTORY_EVENT_PROPERTY ? buildEventIdEdit(content, id, checked) : buildIdentityProperty(content, id, key, 'history', checked);
}
export interface HistorySnapshot { readonly path: string; readonly content: string; readonly document: HistoryDocument; }
export interface HistoryEventWrite { file: TFile; source: string; snapshot: HistorySnapshot | null; proposal: HistoryOperationProposal; current: () => boolean; }
interface SnapshotProof { file: TFile; epoch: number; scope: string; }
interface CompanionRead { file: TFile; epoch: number; scope: string; configuration: string; task: Promise<HistorySnapshot>; }
export interface HistoryAssociationInventory { associations: Map<string, string[]>; markerOwners: Map<string, string[]>; companions: { path: string; historyId: string; lorePath: string; status: 'associated' | 'orphan' | 'conflict' }[]; issues: { path: string; message: string }[]; }
export interface HistoryStorageHost {
	beforeExclusive?(owner: HistoryOwnerScope): void;
	configurationIdentity(): string;
	ownerCurrent(owner: HistoryOwnerScope): boolean;
	catalog(owner: HistoryOwnerScope): LoreTypeCatalog;
	barrier(action: () => Promise<void>): Promise<void>;
	configuration?: HistoryConfigurationIO;
	sceneDocuments?: () => LoreLinkDocuments;
}
/** Lazy owner storage. No startup traversal, save-time snapshots, or full Lore content scans. */
export class LoreHistoryStorage {
	readonly transactions: LoreHistoryTransactions;
	private queues = new Map<string, Promise<void>>();
	private cache = new Map<string, HistorySnapshot>();
	private cacheInputs = new WeakMap<HistorySnapshot, Omit<CompanionRead, 'task'>>();
	private reading = new Map<string, CompanionRead>();
	private proofs = new WeakMap<HistorySnapshot, SnapshotProof>();
	private epoch = 0;
	private disposed = false;
	constructor(private app: App, private index: EffectiveLoreIndex, private preparation: LoreApplicabilityPreparation, private host: HistoryStorageHost) {
		this.transactions = new LoreHistoryTransactions(app.vault, new HistoryVaultIO(app.vault, preparation, host.configuration, file => trashVaultEntry(app, file), host.sceneDocuments, async (p, guard) => {
			await createFileViaTemporaryRename(app, { destinationPath: p.path.slice(0, p.path.lastIndexOf('/')) || '/', finalPath: p.path, content: p.after,
				pendingPrefix: p.role === 'event' ? 'saga_timeline_event_pending' : 'saga_lore_pending', journalPendingPath: p.temporaryPath, publicationGuard: guard, validateBeforeRename: () => { if (p.role === 'event') validateTimelineEventPublication(app, p.path); requireHistory(guard(), 'Publication changed.'); } });
		}));
	}
	dispose(): void { this.disposed = true; this.changed(); this.queues.clear(); this.reading.clear(); }
	changed(path?: string): void {
		this.epoch++;
		if (!path) this.cache.clear();
		else for (const cached of this.cache.keys()) if (configuredPathContains(path, cached) || configuredPathContains(cached, path)) this.cache.delete(cached);
	}
	async configurationTransition(action: () => Promise<void>): Promise<void> {
		this.changed(); try { await action(); } finally { this.changed(); }
	}
	/** Template control writes share the existing barrier without a Lore owner. */
	async templateControlWrite(action: () => Promise<void>): Promise<void> {
		await this.host.barrier(async () => { requireHistory(!this.disposed, 'Template writer was disposed.'); await action(); });
	}
	/** Draft material shares the owner/configuration barrier, without acquiring
	 * accepted-state snapshot authority or invalidating a sibling draft's queue. */
	async retainDraft(owner: HistoryOwnerScope, action: (current: () => boolean) => Promise<void>): Promise<void> {
		await this.host.barrier(async () => {
			const configuration = this.host.configurationIdentity();
			const current = () => this.valid(owner) && configuration === this.host.configurationIdentity();
			requireHistory(current(), 'Draft owner moved; existing recovery material is retained.'); await action(current);
		});
	}
	private scope(owner: HistoryOwnerScope): string { return JSON.stringify(owner); }
	private valid(owner: HistoryOwnerScope): boolean { return !this.disposed && this.host.ownerCurrent(owner); }
	/** Also enters the existing project/configuration barrier; idle queues release their owner references. */
	async exclusive<T>(owner: HistoryOwnerScope, action: () => Promise<T>): Promise<T> {
		const key = `${owner.kind}:${owner.id}`, identity = this.host.configurationIdentity(), epoch = this.epoch;
		let result!: T;
		await this.host.barrier(async () => {
			this.host.beforeExclusive?.(owner);
			requireHistory(this.valid(owner) && this.host.configurationIdentity() === identity && this.epoch === epoch, 'Queued history authority changed.');
			const previous = this.queues.get(key) ?? Promise.resolve(), task = previous.then(async () => { requireHistory(this.valid(owner), 'History owner changed.'); result = await action(); });
			const settled = task.catch(() => {}); this.queues.set(key, settled);
			try { await task; } finally { if (this.queues.get(key) === settled) this.queues.delete(key); }
		});
		return result;
	}
	async read(owner: HistoryOwnerScope, id: string): Promise<HistorySnapshot> {
		requireHistory(this.valid(owner) && historyId(id, 'history'), 'Invalid History owner/ID.');
		await this.transactions.assertAvailable(owner.folder, owner);
		return this.readCompanion(owner, id);
	}
	private async readCompanion(owner: HistoryOwnerScope, id: string): Promise<HistorySnapshot> {
		const path = `${owner.folder}/${id}.json`, file = this.app.vault.getAbstractFileByPath(path);
		requireHistory(file instanceof TFile, 'Existing history association has no companion; repair required.');
		const epoch = this.epoch, scope = this.scope(owner), configuration = this.host.configurationIdentity();
		let pending = this.reading.get(path);
		if (!pending || pending.file !== file || pending.epoch !== epoch || pending.scope !== scope || pending.configuration !== configuration) {
			pending = { file, epoch, scope, configuration, task: this.loadCompanion(owner, id, path, file, epoch, scope, configuration) };
			this.reading.set(path, pending);
		}
		const held = pending;
		try {
			const cached = await held.task;
			requireHistory(this.valid(owner) && epoch === this.epoch && configuration === this.host.configurationIdentity() && file.path === path && this.app.vault.getAbstractFileByPath(path) === file, 'History changed during read.');
			// Only immutable accepted inputs are shared; every caller owns its copy/proof.
			const snapshot = structuredClone(cached); this.proofs.set(snapshot, { file, epoch, scope }); return snapshot;
		} finally { if (this.reading.get(path) === held) this.reading.delete(path); }
	}
	private async loadCompanion(owner: HistoryOwnerScope, id: string, path: string, file: TFile, epoch: number, scope: string, configuration: string): Promise<HistorySnapshot> {
		const current = () => this.valid(owner) && epoch === this.epoch && configuration === this.host.configurationIdentity() && file.path === path && this.app.vault.getAbstractFileByPath(path) === file;
		const content = await this.app.vault.read(file);
		requireHistory(current(), 'History changed during read.');
		let cached = this.cache.get(path);
		const inputs = cached && this.cacheInputs.get(cached);
		if (!cached || cached.content !== content || inputs?.scope !== scope || inputs.configuration !== configuration || inputs.file !== file) {
			const document = parseHistory(content, owner); requireHistory(document.historyId === id, 'Companion filename/ID mismatch.');
			for (const capture of document.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest, 'Recovery capture digest mismatch.');
			requireHistory(current(), 'History changed during validation.');
			cached = { path, content, document };
			this.cacheInputs.set(cached, { file, epoch, scope, configuration });
		}
		this.cache.delete(path); this.cache.set(path, cached);
		while (this.cache.size > 16 || [...this.cache.values()].reduce((sum, value) => sum + value.content.length * 2, 0) > 16 * 1024 * 1024) this.cache.delete(this.cache.keys().next().value!);
		return cached;
	}
	async inventory(owner: HistoryOwnerScope): Promise<HistoryAssociationInventory> {
		requireHistory(this.valid(owner), 'History owner is unavailable.'); assertHistoryCatalog(this.host.catalog(owner));
		await this.transactions.assertAvailable(owner.folder, owner);
		await this.index.whenIdle();
		requireHistory(this.index.effectiveScope.status === 'ready' && this.index.effectiveScope.root === owner.loreRoot, 'Wait for the scoped Lore index before using History.');
		const epoch = this.epoch, associations = new Map<string, string[]>(), markerOwners = new Map<string, string[]>(), issues: HistoryAssociationInventory['issues'] = [], companions: HistoryAssociationInventory['companions'] = [];
		const open = new Map<string, TFile>();
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) if (leaf.view instanceof MarkdownView && leaf.view.file && configuredPathContains(owner.loreRoot, leaf.view.file.path)) open.set(leaf.view.file.path, leaf.view.file);
		const paths = new Set([...this.index.all().map(note => note.path), ...open.keys()]);
		for (const path of paths) {
			try {
				const file = open.get(path), content = file ? await this.preparation.readAuthoritative(file) : this.index.content(path);
				requireHistory(content !== undefined && this.index.get(path)?.applicability.kind !== 'malformed', 'Lore metadata/content is unsettled or malformed.');
				const id = inspectHistoryAssociation(content); if (id) associations.set(id, [...associations.get(id) ?? [], path]);
			} catch (error) { issues.push({ path, message: error instanceof Error ? error.message : 'Unreadable Lore association.' }); }
		}
		const folder = this.app.vault.getAbstractFileByPath(owner.folder);
		if (folder) {
			requireHistory(folder instanceof TFolder, 'History storage is not a folder.');
			for (const file of [...folder.children]) {
				if (file instanceof TFolder && (file.name === 'transactions' || file.name === 'drafts')) continue;
				try {
					requireHistory(file instanceof TFile && file.extension === 'json', 'Unknown History storage entry.');
					const snapshot = await this.readCompanion(owner, file.basename), doc = snapshot.document, lorePath = `${configuredPathKey(owner.loreRoot) ? `${configuredPathKey(owner.loreRoot)}/` : ''}${doc.loreLocator.relativePath}`;
					const notes = associations.get(doc.historyId) ?? [];
					for (const item of doc.items) if (item.kind === 'section') markerOwners.set(item.markerId, [...markerOwners.get(item.markerId) ?? [], doc.historyId]);
					companions.push({ path: file.path, historyId: doc.historyId, lorePath, status: notes.length === 0 ? 'orphan' : notes.length === 1 && notes[0] === lorePath ? 'associated' : 'conflict' });
				} catch (error) { issues.push({ path: file.path, message: error instanceof Error ? error.message : 'Unreadable history.' }); }
			}
		}
		for (const [id, notes] of associations) if (notes.length !== 1 || !companions.some(companion => companion.historyId === id)) issues.push({ path: notes.join(', '), message: notes.length > 1 ? 'Copied History ID refuses shared writes.' : 'Missing or invalid history companion; repair required.' });
		for (const [marker, histories] of markerOwners) if (histories.length > 1) issues.push({ path: owner.folder, message: `Copied section marker ${marker} occurs in multiple histories; explicit repair required.` });
		requireHistory(epoch === this.epoch && this.valid(owner), 'Association inventory changed during read.');
		return { associations, markerOwners, companions, issues };
	}
	/** Explicit owner-scoped repair entry point for note/configuration/reference edits. */
	async recover(owner: HistoryOwnerScope, path: string, choice: 'rollback' | 'complete', canProceed: () => boolean, authorizeAnchor?: (journal: HistoryJournal) => boolean, expectedJournal?: string): Promise<void> {
		return this.exclusive(owner, async () => {
			const configuration = this.host.configurationIdentity();
			const guard = () => this.valid(owner) && canProceed() && this.host.configurationIdentity() === configuration;
			requireHistory(path.startsWith(`${owner.folder}/transactions/`) && historyId(path.slice(path.lastIndexOf('/') + 1, -5), 'operation'), 'Foreign recovery journal path.');
			const file = this.app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Missing recovery journal.');
			const bytes = await this.app.vault.read(file), reviewed = parseHistoryTransaction(bytes);
			requireHistory(expectedJournal === undefined || bytes === expectedJournal, 'Creation recovery changed since review.');
			if (choice === 'complete' && 'participants' in reviewed && reviewed.action === 'initialize' && reviewed.participants.some(p => p.kind === 'file' && p.temporaryPath)) {
				const lore = reviewed.participants.find(p => p.kind === 'file' && p.role === 'lore'), companion = reviewed.participants.find(p => p.kind === 'file' && p.role === 'history');
				requireHistory(lore?.kind === 'file' && companion?.kind === 'file' && reviewed.participants.length === 2 && lore.identity === companion.identity, 'Invalid creation recovery pairing.');
				const doc = parseHistory(companion.after, owner), registry = await readObsidianPropertyTypes(this.app);
				requireHistory(doc.lastOperationId === reviewed.operationId && doc.loreLocator.relativePath === lore.path.slice(configuredPathKey(owner.loreRoot).length + (owner.loreRoot === '/' ? 0 : 1))
					&& inspectHistoryAssociation(lore.after) === doc.historyId && !parseHistorySections(lore.after, doc.items).issues.length, 'Invalid creation recovery note.');
				for (const capture of doc.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest && guard(), 'Invalid creation recovery baseline.');
				for (const item of doc.items) if (item.kind === 'property') readHistoryProperty(lore.after, item, this.host.catalog(owner), registry);
			}
			if ('participants' in reviewed && reviewed.action === 'event-states') for (const p of reviewed.participants) if (p.kind === 'file' && p.role === 'history') {
				const doc = parseHistory(p.after, owner);
				for (const capture of doc.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest && guard(), 'Invalid Event recovery capture.');
			}
			try { await this.transactions.recover(path, choice, guard, journal => JSON.stringify(journal) === JSON.stringify(reviewed) && sameHistoryOwner(journal.owner, owner) && journal.action !== 'owner-transition'
				&& (journal.action === 'event-states' ? authorizeAnchor?.(journal) === true : authorizeAnchor?.(journal) || journal.participants.every(p => p.kind === 'file' && (p.role === 'history' ? p.path === `${owner.folder}/${p.identity}.json` && historyId(p.identity, 'history') && parseHistory(p.after, owner).historyId === p.identity
					: p.role === 'lore' && configuredPathContains(owner.loreRoot, p.path) && (p.nativeBefore !== null || journal.action === 'initialize' && p.before === null && !!p.temporaryPath) && inspectHistoryAssociation(p.after) === p.identity)))); }
			finally { this.changed(); }
		});
	}
	/** Fresh template initialization: publication and companion share one journal.
	 * No existing-note authority or capture is manufactured for an absent file. */
	async create(owner: HistoryOwnerScope, path: string, proposal: HistoryOperationProposal, canProceed: () => boolean, preflight: () => Promise<void>): Promise<TFile> {
		const prepared = structuredClone(proposal);
		return this.exclusive(owner, async () => {
			const configuration = this.host.configurationIdentity();
			const guard = () => this.valid(owner) && this.host.configurationIdentity() === configuration && canProceed();
			requireHistory(guard() && configuredPathContains(owner.loreRoot, path), 'Fresh Lore owner changed.');
			await preflight();
			const doc = prepared.document, content = serializeHistory(doc), inventory = await this.inventory(owner);
			parseHistory(content, owner);
			requireHistory(!inventory.issues.length && !inventory.companions.some(c => c.lorePath === path || c.historyId === doc.historyId)
				&& !this.app.vault.getAbstractFileByPath(path) && guard(), 'Fresh Lore/history destination needs repair or changed.');
			requireHistory(doc.revision === 1 && doc.states.length === 1 && doc.states[0]!.kind === 'baseline' && doc.states[0]!.anchor.kind === 'unanchored'
				&& doc.loreLocator.relativePath === path.slice(configuredPathKey(owner.loreRoot).length + (owner.loreRoot === '/' ? 0 : 1))
				&& inspectHistoryAssociation(prepared.noteAfter) === doc.historyId && !parseHistorySections(prepared.noteAfter, doc.items).issues.length
				&& doc.items.every(item => item.kind !== 'section' || !inventory.markerOwners.has(item.markerId)), 'Invalid fresh history initialization.');
			for (const capture of doc.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest && guard(), 'Invalid fresh baseline.');
			const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId: doc.lastOperationId, owner: { kind: owner.kind, id: owner.id }, configurationIdentity: configuration,
				action: 'initialize', revision: 1, status: 'prepared', stateIds: doc.states.map(state => state.id), eventId: null, participants: [
					{ kind: 'file', role: 'history', path: `${owner.folder}/${doc.historyId}.json`, before: null, nativeBefore: null, after: content, identity: doc.historyId, attempted: false, outcome: 'unobserved' },
					{ kind: 'file', role: 'lore', path, temporaryPath: `${path.slice(0, path.lastIndexOf('/') + 1)}__saga_lore_pending_${doc.lastOperationId}.tmp`, before: null, nativeBefore: null, after: prepared.noteAfter, identity: doc.historyId, attempted: false, outcome: 'unobserved' },
				] };
			await preflight(); requireHistory(guard(), 'Fresh Lore preparation changed.');
			const transaction = new LoreHistoryTransactions(this.app.vault, new HistoryVaultIO(this.app.vault, this.preparation, this.host.configuration, file => trashVaultEntry(this.app, file), this.host.sceneDocuments, async (p, publicationGuard) => {
				await createFileViaTemporaryRename(this.app, { destinationPath: path.slice(0, path.lastIndexOf('/')) || '/', finalPath: p.path, content: p.after, pendingPrefix: 'saga_lore_pending',
					journalPendingPath: p.temporaryPath, publicationGuard, validateBeforeRename: async () => { await preflight(); requireHistory(publicationGuard(), 'Lore publication inputs changed.'); } });
			}));
			try { await transaction.execute(owner.folder, journal, guard); } finally { this.changed(); }
			const file = this.app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Created Lore is unavailable; inspect its journal.'); return file;
		});
	}
	/** Explicitly restore an undone/removed note association to its one retained
	 * locator. This never initializes, merges or rewrites an archive. */
	async reconnect(owner: HistoryOwnerScope, id: string, file: TFile, expectedSource: string, current: () => boolean): Promise<void> {
		const capture = await this.preparation.captureForHistory(file, current);
		requireHistory(capture.content === expectedSource && inspectHistoryAssociation(capture.content) === null && capture.valid(), 'Reconnection source changed.');
		await this.exclusive(owner, async () => {
			const configuration = this.host.configurationIdentity(), path = file.path;
			const guard = () => this.valid(owner) && current() && file.path === path && this.app.vault.getAbstractFileByPath(path) === file && configuration === this.host.configurationIdentity();
			const inventory = await this.inventory(owner), candidates = inventory.companions.filter(companion => companion.lorePath === path);
			requireHistory(!inventory.issues.length && candidates.length === 1 && candidates[0]!.historyId === id && candidates[0]!.status === 'orphan' && !inventory.associations.has(id), 'Reconnection requires one unclaimed retained archive at this exact locator.');
			const saved = await this.read(owner, id), after = buildHistoryAssociation(capture.content, id)!.content;
			requireHistory(capture.valid() && guard(), 'Reconnection changed during review.');
			const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId: newHistoryId('operation'), owner: { kind: owner.kind, id: owner.id }, configurationIdentity: configuration,
				action: 'reference-maintenance', revision: 1, status: 'prepared', stateIds: saved.document.states.map(state => state.id), eventId: null,
				participants: [{ kind: 'file', role: 'lore', path, before: capture.content, nativeBefore: capture.content, after, identity: id, attempted: false, outcome: 'unobserved' }] };
			try { await this.transactions.execute(owner.folder, journal, guard); } finally { this.changed(); }
		});
	}
	/** Commit prepared ID/marker/companion edits through the same durable protocol. */
	private async prepareWrite(owner: HistoryOwnerScope, expected: HistorySnapshot | null, document: HistoryDocument, file: TFile, expectedNote: string, noteAfter = expectedNote, canProceed: () => boolean = () => true,
		options: { action?: HistoryJournal['action']; allowDetachedSections?: boolean }, inventoryInput?: HistoryAssociationInventory): Promise<{ participants: HistoryParticipant[]; guard: () => boolean; stateIds: string[] }> {
		const configuration = this.host.configurationIdentity(), filePath = file.path;
		const guard = () => this.valid(owner) && this.host.configurationIdentity() === configuration && canProceed() && file.path === filePath && this.app.vault.getAbstractFileByPath(filePath) === file;
		requireHistory(guard() && configuredPathContains(owner.loreRoot, filePath), 'Lore note is outside this owner.');
		const inventory = inventoryInput ?? await this.inventory(owner);
		requireHistory(!inventory.issues.length && !inventory.companions.some(companion => companion.status === 'conflict'), `History associations need repair: ${inventory.issues.map(issue => issue.message).join(' ')}`);
		const current = await this.preparation.readAuthoritative(file); requireHistory(current === expectedNote && guard(), 'Native Lore changed before History write.');
		const beforeId = inspectHistoryAssociation(current), afterId = inspectHistoryAssociation(noteAfter);
		requireHistory(afterId === document.historyId && document.loreLocator.relativePath === filePath.slice(configuredPathKey(owner.loreRoot).length + (owner.loreRoot === '/' ? 0 : 1)), 'History locator/association mismatch.');
		const path = `${owner.folder}/${document.historyId}.json`, content = serializeHistory(document);
		parseHistory(content, owner);
		const structure = parseHistorySections(noteAfter, document.items);
		requireHistory(document.items.every(item => item.kind !== 'section' || !(inventory.markerOwners.get(item.markerId) ?? []).some(id => id !== document.historyId)), 'Copied section marker belongs to another history; explicit repair required.');
		const detachedEdit = options.allowDetachedSections && (options.action === 'configure' || noteAfter === current && (options.action === 'edit' || options.action === 'delete-state' || options.action === 'reassign'));
		requireHistory(!structure.issues.some(issue => issue.reason !== 'missing-marker' || !detachedEdit && document.items.some(item => item.kind === 'section' && item.enabled && item.markerId === issue.markerId))
			&& structure.sections.every(section => !section.markerId || document.items.some(item => item.kind === 'section' && item.markerId === section.markerId)), 'Section identities need explicit repair before writing History.');
		for (const capture of document.recoveryCaptures) requireHistory(await historyDigest(capture.exactFullMarkdown) === capture.sourceDigest && guard(), 'Invalid recovery capture.');
		let deletedIds: string[] = [];
		if (expected) {
			const proof = this.proofs.get(expected); requireHistory(proof && proof.epoch === this.epoch && proof.scope === this.scope(owner) && expected.path === path && this.app.vault.getAbstractFileByPath(path) === proof.file && beforeId === document.historyId, 'Stale/foreign History snapshot.');
			const old = parseHistory(expected.content, owner); requireHistory(old.revision + 1 === document.revision && old.historyId === document.historyId && old.lastOperationId !== document.lastOperationId, 'History revision/operation changed.');
			for (const cell of old.values) requireHistory(document.values.some(next => next.id === cell.id && JSON.stringify(next) === JSON.stringify(cell)), 'Historical value cells are immutable and retained.');
			for (const capture of old.recoveryCaptures) requireHistory(document.recoveryCaptures.some(next => JSON.stringify(next) === JSON.stringify(capture)), 'Recovery captures cannot be discarded.');
			for (const item of old.items) requireHistory(document.items.some(next => next.id === item.id && next.kind === item.kind), 'Disabling/deleting a live heading cannot purge its historical item.');
			if (options.action === 'delete-state') {
				const removed = old.states.filter(state => !document.states.some(next => next.id === state.id));
				requireHistory(removed.length === 1 && removed[0]!.kind !== 'baseline', 'Only one saved state may be explicitly deleted.');
				const isCurrent = removed[0]!.id === historyActiveState(old)?.id;
				requireHistory(noteAfter === (isCurrent ? restoreHistoryState(current, old, historyStateAfterDeletion(old, removed[0]!.id)) : current), 'Deletion may only revert the current note to the latest remaining saved state.');
				const permitted = structuredClone(old); permitted.revision = document.revision; permitted.lastOperationId = document.lastOperationId;
				deleteHistoryState(permitted, removed[0]!.id);
				requireHistory(JSON.stringify(permitted) === JSON.stringify(document), 'State deletion cannot alter other records, items or recovery material.'); deletedIds = [removed[0]!.id];
			} else if (options.action === 'reset-initial') {
				const baseline = document.states.find(state => state.kind === 'baseline')!, previous = old.states.find(state => state.kind === 'baseline')!;
				const capture = document.recoveryCaptures.find(capture => capture.id === baseline.recoveryCaptureId);
				requireHistory(noteAfter === current && baseline.id === previous.id && baseline.operationId === document.lastOperationId
					&& capture?.purpose === 'initial' && capture.sourcePath === filePath && capture.exactFullMarkdown === current
					&& !old.recoveryCaptures.some(saved => saved.id === capture.id), 'Reset requires a fresh authoritative initial capture.');
				const permitted = structuredClone(old); permitted.revision = document.revision; permitted.lastOperationId = document.lastOperationId;
				const target = permitted.states.find(state => state.id === previous.id)!;
				target.values = baseline.values; target.recoveryCaptureId = baseline.recoveryCaptureId; target.operationId = baseline.operationId; target.authoredAt = baseline.authoredAt;
				target.persistentItems = old.items.filter(item => !item.enabled).map(item => item.id);
				for (const item of old.items.filter(item => !item.enabled)) requireHistory(baseline.values[item.id] === previous.values[item.id], 'Reset must retain disabled values.');
				const added = document.values.filter(cell => !old.values.some(saved => saved.id === cell.id));
				requireHistory(added.length === old.items.filter(item => item.enabled).length && added.every(cell => old.items.some(item => item.enabled && item.id === cell.itemId && baseline.values[item.id] === cell.id)), 'Reset may append only the initial state\'s enabled values.');
				permitted.values.push(...added); permitted.recoveryCaptures.push(capture);
				requireHistory(JSON.stringify(permitted) === JSON.stringify(document), 'Reset cannot alter later states, configuration or retained recovery material.');
			} else for (const state of old.states) requireHistory(document.states.some(next => next.id === state.id), 'Historical records cannot be purged.');
		} else {
			requireHistory(beforeId === null && document.revision === 1 && !this.app.vault.getAbstractFileByPath(path) && !inventory.associations.has(document.historyId) && !inventory.companions.some(companion => companion.lorePath === filePath), 'Existing/missing/copied History cannot be reinitialized.');
			const baseline = document.states.find(state => state.kind === 'baseline');
			requireHistory(document.recoveryCaptures.some(capture => capture.id === baseline?.recoveryCaptureId && capture.purpose === 'initial' && capture.exactFullMarkdown === expectedNote && capture.sourcePath === filePath), 'Initialization requires a complete authoritative raw baseline.');
		}
		const stored = await this.app.vault.read(file), nativeGuard = this.preparation.guardAuthoritative(file, current, options.action !== 'event-states');
		const participants: HistoryParticipant[] = [];
		if (noteAfter !== current || stored !== current) participants.push({ kind: 'file', role: 'lore', path: filePath, before: stored, nativeBefore: current, after: noteAfter, identity: document.historyId, attempted: false, outcome: 'unobserved' });
		participants.push({ kind: 'file', role: 'history', path, before: expected?.content ?? null, nativeBefore: null, after: content, identity: document.historyId, attempted: false, outcome: 'unobserved' });
		requireHistory(nativeGuard() && guard(), 'Native source changed during preflight.');
		return { participants, guard: noteAfter === current && stored === current ? () => guard() && nativeGuard() : guard, stateIds: [...deletedIds, ...document.states.map(state => state.id)] };
	}
	/** All requested captures and Event/Scene metadata share one owner lock and journal. */
	async writeEvent(owner: HistoryOwnerScope, operationId: string, eventId: string, writes: readonly HistoryEventWrite[], extra: readonly HistoryParticipant[], current: () => boolean,
		publish?: (p: Extract<HistoryParticipant, { kind: 'file' }>, guard: () => boolean) => Promise<void>,
		compose?: (journal: HistoryJournal, current: () => boolean) => Promise<void>): Promise<void> {
		await this.exclusive(owner, async () => {
			const configuration = this.host.configurationIdentity();
			const guard = () => this.valid(owner) && this.host.configurationIdentity() === configuration && current();
			const inventory = await this.inventory(owner);
			const participants: HistoryParticipant[] = [], stateIds: string[] = [], guards: (() => boolean)[] = [];
			for (const write of [...writes].sort((a, b) => a.file.path.localeCompare(b.file.path))) {
				requireHistory(write.proposal.document.lastOperationId === operationId && write.current() && guard(), 'Event capture changed.');
				const prepared = await this.prepareWrite(owner, write.snapshot, write.proposal.document, write.file, write.source, write.proposal.noteAfter, guard, { action: 'event-states' }, inventory);
				guards.push(prepared.guard); stateIds.push(...prepared.stateIds); participants.push(...prepared.participants);
				if (!prepared.participants.some(p => p.kind === 'file' && p.role === 'lore')) participants.push({ kind: 'file', role: 'lore', path: write.file.path, before: write.source, nativeBefore: write.source, after: write.source, identity: write.proposal.document.historyId, attempted: false, outcome: 'unobserved' });
			}
			participants.push(...structuredClone(extra));
			requireHistory(writes.length > 0 && writes.every(write => write.current()) && guards.every(check => check()) && guard(), 'Event participants changed during preparation.');
			const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId, owner: { kind: owner.kind, id: owner.id }, configurationIdentity: configuration,
				action: 'event-states', revision: 1, status: 'prepared', stateIds, eventId, participants };
			const transactions = publish ? new LoreHistoryTransactions(this.app.vault, new HistoryVaultIO(this.app.vault, this.preparation, this.host.configuration, file => trashVaultEntry(this.app, file), this.host.sceneDocuments, publish)) : this.transactions;
			const verified = () => guard() && guards.every(check => check());
			try {
				if (compose) {
					// The joint journal lives in Knowledge, so its setup only creates that domain.
					requireHistory(verified(), 'Event participants changed before History folder setup.');
					await ensureVaultFolder(this.app, owner.folder, 'Lore History');
					requireHistory(verified(), 'Event participants changed during History folder setup.');
					await compose(journal, verified);
				} else await transactions.execute(owner.folder, journal, verified);
			} finally { this.changed(); }
		});
	}
	/** Commit prepared ID/marker/companion edits through the same durable protocol. */
	async write(owner: HistoryOwnerScope, expected: HistorySnapshot | null, document: HistoryDocument, file: TFile, expectedNote: string, noteAfter = expectedNote, canProceed: () => boolean = () => true,
		options: { action?: HistoryJournal['action']; allowDetachedSections?: boolean } = {}): Promise<HistorySnapshot> {
		return this.exclusive(owner, async () => {
			const prepared = await this.prepareWrite(owner, expected, document, file, expectedNote, noteAfter, canProceed, options);
			const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId: document.lastOperationId, owner: { kind: owner.kind, id: owner.id }, configurationIdentity: this.host.configurationIdentity(), action: options.action ?? (expected ? 'configure' : 'initialize'), revision: 1, status: 'prepared', stateIds: prepared.stateIds, eventId: null, participants: prepared.participants };
			try { await this.transactions.execute(owner.folder, journal, prepared.guard); } finally { this.changed(); }
			return this.read(owner, document.historyId);
		});
	}
}
