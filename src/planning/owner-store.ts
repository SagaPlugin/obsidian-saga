import { TFile, TFolder, type TAbstractFile, type Vault } from 'obsidian';
import {
	configuredPathContains, configuredPathKey, configuredRootParent, effectivePlanningRootOf, validateProjectRoots,
	type ProjectSeriesConfiguration, type VaultPathKind, type VaultRename
} from '../core/projects';
import { historyTree, LoreHistoryTransactions, HistoryVaultIO, parseHistoryTransaction, serializeHistoryTransaction, type HistoryParticipant } from '../lore/history/storage/lore-history-transaction';

/**
 * An owner-scoped store in the effective Planning root that refers to Lore notes by path: Knowledge's ledger and the
 * Lore relationship collection. A settings claim binds the store's folder and document identity to its project or
 * Series; the folder moves with Planning-root changes and fresh-Series conversion through the configuration journal.
 * The functions here are Knowledge's original owner, transition, rename and move rules, parameterised by the store so a
 * second store follows exactly the same contract. Messages name the store (`label`), so Knowledge's are unchanged.
 */
export interface StoreOwner { kind: 'project' | 'series'; id: string }
export interface StoreClaim { owner: StoreOwner; folder: string }
export interface StoreReference { path: string; needsRepair?: true }
/** Documents of one kind kept in a subfolder beside the main document (the relationship collection's maps). They take
 * part in moves, owner changes and rename maintenance like the main document; Knowledge has none. */
export interface StoreCompanion<C extends StoreClaim, E> {
	/** The subfolder's name inside the store folder. */
	folder: string;
	/** Whether a file name in the subfolder is one of these documents. */
	matches(name: string): boolean;
	parse(bytes: string, claim?: C): E;
	bytes(document: E): string;
	setOwner(document: E, owner: StoreOwner): void;
	references(document: E): StoreReference[][];
	bumpRevision(document: E): void;
}
export interface OwnerStore<C extends StoreClaim, D, E = never> {
	/** Names the store in messages: `Knowledge`, `Relationships`. */
	label: string;
	/** What one document is called in messages: `ledger`, `collection`. */
	noun: string;
	/** The default folder name under the Planning root. */
	folderName: string;
	/** The one document's file name inside the folder. */
	documentName: string;
	/** The stored claims field of the configuration, unvalidated. */
	stored(state: ProjectSeriesConfiguration): unknown;
	/** Validates a stored claims value; an absent value is no claims. */
	claims(value: unknown): C[];
	/** Other stores' claimed folders, which this store's folder may never take. */
	foreign(state: ProjectSeriesConfiguration): readonly StoreClaim[];
	/** Strict parse against the claim, refusing a foreign or malformed document. */
	parse(bytes: string, claim?: C): D;
	/** Canonical bytes of a validated document. */
	bytes(document: D): string;
	setOwner(document: D, owner: StoreOwner): void;
	/** Every reference list with its own uniqueness constraint, as the live objects to update in place. */
	references(document: D): StoreReference[][];
	bumpRevision(document: D): void;
	companion?: StoreCompanion<C, E>;
}
export interface OwnerStoreScope<C extends StoreClaim> { owner: StoreOwner; folder: string; claim: C | null }
export interface OwnerStoreTransition<C extends StoreClaim> { before: C; after: C }
export interface OwnerStoreRename extends VaultRename { file: TAbstractFile }

export function requireStore(condition: unknown, reason: string): asserts condition {
	if (!condition) throw new Error(reason);
}
export function sameStoreOwner(a: StoreOwner, b: StoreOwner): boolean { return a.kind === b.kind && a.id === b.id; }
/** The folders an unvalidated claims value names, only to keep other stores off them. */
export function claimedFolders(value: unknown): StoreClaim[] {
	return Array.isArray(value) ? (value as unknown[]).filter((claim): claim is StoreClaim => !!claim && typeof claim === 'object'
		&& typeof (claim as StoreClaim).folder === 'string') : [];
}
const child = (root: string, name: string) => [configuredPathKey(root), name].filter(Boolean).join('/');

function assertDomain<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, state: ProjectSeriesConfiguration, root: string, folder: string, owner: StoreOwner, claims: C[]) {
	const key = folder.toLowerCase(), record = (owner.kind === 'project' ? state.projects : state.series).find(record => record.id === owner.id);
	requireStore(configuredPathKey(configuredRootParent(folder)) === configuredPathKey(root), 'Return the ' + store.label + ' folder to its claimed Planning root.');
	const reserved = [record?.mapsFolderName ?? 'Maps', record?.loreHistoryFolderName ?? 'Lore history'];
	for (const project of state.projects) if (effectivePlanningRootOf(state, project.id)?.toLowerCase() === root.toLowerCase())
		reserved.push(...[project.planningFolderName, project.legacyPlanningFolderName].filter((s): s is string => !!s));
	requireStore(!reserved.some(name => child(root, name).toLowerCase() === key) && !claims.some(c => !sameStoreOwner(c.owner, owner) && c.folder.toLowerCase() === key)
		&& !store.foreign(state).some(c => c.folder.toLowerCase() === key),
		'The proposed ' + store.label + ' folder is already reserved: ' + folder);
}
export function ownerStoreScope<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, state: ProjectSeriesConfiguration, projectId: string,
	kind: (p: string) => VaultPathKind, children: (p: string) => readonly string[]): OwnerStoreScope<C> {
	const project = state.projects.find(p => p.id === projectId), root = effectivePlanningRootOf(state, projectId);
	requireStore(project && root && kind(root) === 'folder', 'Choose an existing Planning root for ' + store.label + '.');
	const issue = validateProjectRoots(state.projects, kind, state.series).find(i => i.projectId === projectId && ['standalonePlanningRoot', 'seriesMembership'].includes(i.kind)
		|| project.seriesId && i.seriesId === project.seriesId && i.kind === 'seriesPlanningRoot');
	requireStore(!issue, issue?.message ?? 'Invalid Planning root.');
	const owner: StoreOwner = project.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: projectId };
	const claims = store.claims(store.stored(state)), claim = claims.find(c => sameStoreOwner(c.owner, owner)) ?? null;
	const folder = claim?.folder ?? child(root, store.folderName);
	assertDomain(store, state, root, folder, owner, claims);
	const variants = children(root).filter(n => n.toLowerCase() === folder.split('/').pop()!.toLowerCase());
	requireStore(claim ? variants.length === 1 && child(root, variants[0]!) === folder && kind(folder) === 'folder' : !variants.length && kind(folder) === 'missing',
		claim ? 'Claimed ' + store.label + ' folder is missing or ambiguous: ' + folder : 'An unclaimed entry occupies ' + folder + '. Review it before creating ' + store.label + '.');
	return { owner, folder, claim };
}
export function planOwnerStoreTransitions<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, before: ProjectSeriesConfiguration, next: ProjectSeriesConfiguration,
	kind?: (p: string) => VaultPathKind, children?: (p: string) => readonly string[]): OwnerStoreTransition<C>[] {
	if (!store.stored(before)) return [];
	const projectRootsChanged = before.projects.some(old => {
		const project = next.projects.find(p => p.id === old.id);
		return project && (project.seriesId !== old.seriesId || project.standalonePlanningRoot !== old.standalonePlanningRoot);
	});
	const seriesRootsChanged = before.series.some(old => {
		const series = next.series.find(s => s.id === old.id); return series && series.planningRoot !== old.planningRoot;
	});
	if (!projectRootsChanged && !seriesRootsChanged) return [];
	const claims = store.claims(store.stored(before)), changes: OwnerStoreTransition<C>[] = [];
	for (const claim of claims) {
		const oldProject = claim.owner.kind === 'project' && before.projects.find(p => p.id === claim.owner.id);
		const oldSeries = claim.owner.kind === 'series' && before.series.find(s => s.id === claim.owner.id);
		const project = oldProject && next.projects.find(p => p.id === oldProject.id);
		let owner = claim.owner, root: string | undefined;
		const oldRoot = oldProject ? oldProject.standalonePlanningRoot : oldSeries ? oldSeries.planningRoot : undefined;
		if (project) {
			if (project.seriesId) {
				if (oldProject.seriesId || before.series.some(s => s.id === project.seriesId)) continue;
				owner = { kind: 'series', id: project.seriesId }; root = next.series.find(s => s.id === project.seriesId)?.planningRoot;
			} else root = project.standalonePlanningRoot;
		} else if (oldSeries && next.series.some(s => s.id === oldSeries.id)) root = next.series.find(s => s.id === oldSeries.id)?.planningRoot;
		else continue; // Removed owner keeps the absolute locator, including across restart.
		if (oldRoot === root && sameStoreOwner(owner, claim.owner)) continue;
		requireStore(root && oldRoot && (!kind || kind(root) === 'folder'), 'Choose an existing Planning root before moving claimed ' + store.label + '.');
		requireStore(configuredPathKey(configuredRootParent(claim.folder)) === configuredPathKey(oldRoot), 'Repair the ' + store.label + ' locator before moving it.');
		const folder = child(root, claim.folder.split('/').pop()!);
		assertDomain(store, next, root, folder, owner, claims.filter(c => c !== claim));
		requireStore(!claims.some(c => c !== claim && sameStoreOwner(c.owner, owner)), 'The destination owner already claims ' + store.label + '.');
		if (folder !== claim.folder) requireStore(!configuredPathContains(claim.folder, folder) && (!kind || kind(folder) === 'missing')
			&& !children?.(root).some(n => child(root, n).toLowerCase() === folder.toLowerCase()), store.label + ' move destination is occupied: ' + folder);
		changes.push({ before: claim, after: { ...claim, owner, folder } });
	}
	return changes;
}

export async function preflightOwnerStoreMove<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, vault: Vault, move: OwnerStoreTransition<C>) {
	const folder = vault.getAbstractFileByPath(move.before.folder);
	const companion = store.companion;
	requireStore(folder instanceof TFolder && folder.children.every(f => f instanceof TFile && f.name === store.documentName || f instanceof TFolder && f.name === 'transactions'
		|| !!companion && f instanceof TFolder && f.name === companion.folder && f.children.every(c => c instanceof TFile && companion.matches(c.name))),
		'The claimed ' + store.label + ' folder is missing or contains unrecognized files. Review it before moving.');
	const file = vault.getAbstractFileByPath(folder.path + '/' + store.documentName);
	requireStore(file instanceof TFile && file.parent === folder, 'Claimed ' + store.label + ' ' + store.noun + ' is missing.');
	store.parse(await vault.read(file), move.before);
	if (companion) { const extra = vault.getAbstractFileByPath(folder.path + '/' + companion.folder);
		if (extra instanceof TFolder) for (const document of extra.children) if (document instanceof TFile) companion.parse(await vault.read(document), move.before); }
	await new LoreHistoryTransactions(vault, new HistoryVaultIO(vault)).assertAvailable(folder.path, move.before.owner);
	if (move.before.folder !== move.after.folder) {
		const parent = move.after.folder.slice(0, move.after.folder.lastIndexOf('/'));
		const destination = parent ? vault.getAbstractFileByPath(parent) : vault.getRoot();
		requireStore(destination instanceof TFolder && !destination.children.some(f => f.name.toLowerCase() === move.after.folder.split('/').pop()!.toLowerCase()), store.label + ' destination is no longer free.');
	}
}
export async function ownerStoreMoveParticipant<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, vault: Vault, move: OwnerStoreTransition<C>, operationId: string): Promise<HistoryParticipant> {
	await preflightOwnerStoreMove(store, vault, move);
	const entries = await historyTree(vault, move.before.folder), afterEntries = structuredClone(entries);
	for (const entry of afterEntries) if (entry.kind === 'file') {
		if (entry.path === store.documentName) {
			const document = store.parse(entry.content!, move.before);
			if (!sameStoreOwner(move.before.owner, move.after.owner)) { store.setOwner(document, move.after.owner); entry.content = store.bytes(document); }
		} else if (store.companion && entry.path.startsWith(store.companion.folder + '/')) {
			const document = store.companion.parse(entry.content!, move.before);
			if (!sameStoreOwner(move.before.owner, move.after.owner)) { store.companion.setOwner(document, move.after.owner); entry.content = store.companion.bytes(document); }
		} else {
			const record = parseHistoryTransaction(entry.content!);
			requireStore(entry.path === 'transactions/' + record.operationId + '.json' && 'receipt' in record && sameStoreOwner(record.owner, move.before.owner), 'Unrecognized ' + store.label + ' recovery data.');
			if (!sameStoreOwner(move.before.owner, move.after.owner)) {
				record.owner = move.after.owner; record.resultOwner = move.after.owner; record.revision++; entry.content = serializeHistoryTransaction(record);
			}
		}
	}
	return { kind: 'rename', path: move.before.folder, to: move.after.folder, entries, afterEntries, journalOperationId: operationId, attempted: false, outcome: 'unobserved' };
}

export function movedPath(path: string, renames: readonly VaultRename[]) {
	return renames.reduce((value, r) => value === r.oldPath || value.startsWith(r.oldPath + '/') ? r.newPath + value.slice(r.oldPath.length) : value, path);
}
/** Replace only witnessed paths. A rename arriving at a stationary reference's
 * path proves that its former target has been displaced. */
function referenceMove(ref: StoreReference, renames: readonly OwnerStoreRename[]) {
	let path = ref.path;
	for (const rename of renames) {
		const next = movedPath(path, [rename]);
		if (next === path && configuredPathContains(rename.newPath, path)) return { path: ref.path, repair: true };
		path = next;
	}
	return { path, repair: false };
}

interface ReferenceMove { ref: StoreReference; path: string; repair: boolean }

/** Each reference list has its own uniqueness constraint. One note may hold several references in a list (a learner's
 * history of learning and forgetting, a note in several relationships), so a destination is contested only when
 * references from different original paths arrive at it. A contested destination reserves the original paths too,
 * until every retained reference fits without merging two notes' assignments. */
function retainContestedPaths(moves: ReferenceMove[]) {
	const destinations = new Map<string, Set<ReferenceMove>>(), contested: Set<ReferenceMove>[] = [], queued = new Set<Set<ReferenceMove>>();
	const origins = (occupants: Set<ReferenceMove>) => new Set([...occupants].map(move => move.ref.path.toLowerCase())).size;
	const reserve = (move: ReferenceMove) => {
		const key = move.path.toLowerCase(), occupants = destinations.get(key) ?? new Set<ReferenceMove>();
		occupants.add(move); destinations.set(key, occupants);
		if (origins(occupants) > 1 && !queued.has(occupants)) { queued.add(occupants); contested.push(occupants); }
	};
	for (const move of moves) reserve(move);
	while (contested.length) {
		const occupants = contested.pop()!;
		queued.delete(occupants);
		for (const move of [...occupants]) {
			if (move.path === move.ref.path) continue;
			occupants.delete(move);
			move.repair = true;
			move.path = move.ref.path;
			reserve(move);
		}
	}
}

export function renamedStoreClaims<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, claims: C[] | undefined, renames: readonly OwnerStoreRename[]) {
	if (!claims?.length || !renames.length) return claims;
	const next = claims.map(claim => { const folder = movedPath(claim.folder, renames); return folder === claim.folder ? claim : { ...claim, folder }; });
	return next.some((claim, i) => claim !== claims[i]) ? store.claims(next) : claims;
}
export async function verifiedRenamedStoreClaims<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, vault: Vault, claims: C[] | undefined, renames: readonly OwnerStoreRename[]) {
	const next = renamedStoreClaims(store, claims, renames);
	if (!next || next === claims) return claims;
	for (const [i, claim] of next.entries()) if (claim !== claims?.[i]) {
		const path = claim.folder + '/' + store.documentName, file = vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || file.path !== path) throw new Error('Review the moved ' + store.label + ' folder: ' + claim.folder);
		store.parse(await vault.read(file), claim);
		if (vault.getAbstractFileByPath(path) !== file) throw new Error(store.label + ' moved during locator verification.');
	}
	return next;
}
/** Called once per native rename batch inside the configuration queue, also when the owner has no open surface. */
export async function maintainOwnerStoreReferences<C extends StoreClaim, D, E>(store: OwnerStore<C, D, E>, vault: Vault, before: ProjectSeriesConfiguration, after: ProjectSeriesConfiguration,
	renames: readonly OwnerStoreRename[], current: (owner: StoreOwner) => boolean, following: () => readonly OwnerStoreRename[] = () => []) {
	const stored = store.stored(before);
	if (!Array.isArray(stored) || !stored.length || !renames.length) return;
	for (const claim of store.claims(stored)) {
		const root = claim.owner.kind === 'project' ? before.projects.find(p => p.id === claim.owner.id)?.standaloneLoreRoot
			: before.series.find(s => s.id === claim.owner.id)?.loreRoot;
		const nextRoot = claim.owner.kind === 'project' ? after.projects.find(p => p.id === claim.owner.id)?.standaloneLoreRoot
			: after.series.find(s => s.id === claim.owner.id)?.loreRoot;
		if (!root || !renames.some(r => configuredPathContains(root, r.oldPath) || configuredPathContains(r.oldPath, root)
			|| nextRoot && (configuredPathContains(nextRoot, r.newPath) || configuredPathContains(r.newPath, nextRoot)))) continue;
		const folder = movedPath(claim.folder, renames);
		// The main document, then each companion document (a relationship map), each with its own reference lists.
		const documents: { relative: string; parse: (bytes: string) => unknown; references: (document: unknown) => StoreReference[][]; finish: (document: unknown) => string }[] = [
			{ relative: store.documentName, parse: bytes => store.parse(bytes, claim), references: document => store.references(document as D),
				finish: document => { store.bumpRevision(document as D); return store.bytes(document as D); } },
		];
		const companion = store.companion, extra = companion && vault.getAbstractFileByPath(movedPath(folder + '/' + companion.folder, following()));
		if (companion && extra instanceof TFolder) for (const entry of extra.children) if (entry instanceof TFile && companion.matches(entry.name))
			documents.push({ relative: companion.folder + '/' + entry.name, parse: bytes => companion.parse(bytes, claim), references: document => companion.references(document as E),
				finish: document => { companion.bumpRevision(document as E); return companion.bytes(document as E); } });
		for (const entry of documents) {
			const fileAt = (later: readonly OwnerStoreRename[]) => vault.getAbstractFileByPath(movedPath(folder + '/' + entry.relative, later));
			const file = fileAt(following());
			if (!(file instanceof TFile)) throw new Error('Restore the claimed ' + store.label + ' ' + store.noun + ' before repairing its Lore references.');
			const bytes = await vault.read(file), document = entry.parse(bytes);
			const groups = entry.references(document)
				.map(refs => refs.map(ref => ({ ref, ...(ref.needsRepair ? { path: ref.path, repair: true } : referenceMove(ref, renames)) })));
			if (!groups.some(group => group.some(move => !move.ref.needsRepair && (move.repair || move.path !== move.ref.path)))) continue;
			await vault.process(file, actual => {
				// Publish only this batch. Later native events can prove where its objects now
				// live, and their own batch will advance these intermediate paths exactly once.
				const later = following(), chain = [...renames, ...later];
				if (!current(claim.owner) || actual !== bytes || fileAt(later) !== file) throw new Error(store.label + ' changed during Lore reference maintenance.');
				for (const group of groups) {
					for (const move of group) {
						if (move.repair || move.path === move.ref.path) continue;
						let previous = move.ref.path;
						const proved = chain.every((rename, i) => {
							const next = movedPath(previous, [rename]);
							if (next === previous) return true;
							previous = next;
							return vault.getAbstractFileByPath(movedPath(rename.newPath, chain.slice(i + 1))) === rename.file;
						});
						if (!proved || !nextRoot || !configuredPathContains(nextRoot, move.path) || !(vault.getAbstractFileByPath(previous) instanceof TFile)) {
							move.repair = true;
							move.path = move.ref.path;
						}
					}
					retainContestedPaths(group);
					for (const move of group) {
						if (move.repair) move.ref.needsRepair = true;
						else move.ref.path = move.path;
					}
				}
				return entry.finish(document);
			});
		}
	}
}
