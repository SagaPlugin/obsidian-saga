import { FileSystemAdapter } from 'obsidian';
import type { App } from 'obsidian';
import { checkedVaultPath } from '../shared/checked-vault-path';
import {
	collisionKey, isCaptureId, isSafeRelativePath, isStoreProjectId, parseSnapshotManifest, serializeSnapshotManifest,
	type SnapshotEntryKind, type SnapshotManifestV1,
} from './snapshot-manifest';

/**
 * Protected snapshot storage (SR-23): `.saga/snapshots/<project id>/<capture uuid>/` under the vault root.
 * Obsidian does not index dot-folders, so nothing here emits vault events or reaches vault consumers. The store is
 * reached only through the `DataAdapter`, and every path is checked first (no symlink/junction redirection, no
 * traversal). Nothing watches it: callers list it when asked.
 */
export const SNAPSHOT_STORE_ROOT = '.saga/snapshots';
export const SNAPSHOT_MANIFEST_NAME = 'manifest.json';
export const SNAPSHOT_STAGED_MANIFEST_NAME = 'manifest.staged.json';
/** The previous manifest while a label edit swaps in the new one; never part of a valid package. */
export const SNAPSHOT_PREVIOUS_MANIFEST_NAME = 'manifest.previous.json';
export const SNAPSHOT_CONTENT_NAME = 'content';
const PENDING = /^pending-([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/u;
const MAX_MANIFEST_BYTES = 32 * 1024 * 1024;

export type TrashOption = 'system' | 'local' | 'none';

/** The `DataAdapter` subset the store uses. */
export interface SnapshotStoreAdapter {
	exists(path: string): Promise<boolean>;
	stat(path: string): Promise<{ type: 'file' | 'folder'; size: number; ctime: number; mtime: number } | null>;
	list(path: string): Promise<{ files: string[]; folders: string[] }>;
	readBinary(path: string): Promise<ArrayBuffer>;
	writeBinary(path: string, data: ArrayBuffer): Promise<void>;
	mkdir(path: string): Promise<void>;
	rename(from: string, to: string): Promise<void>;
	rmdir(path: string, recursive: boolean): Promise<void>;
	trashSystem(path: string): Promise<boolean>;
	trashLocal(path: string): Promise<void>;
	remove(path: string): Promise<void>;
}

export interface SnapshotStoreHost {
	adapter: SnapshotStoreAdapter;
	/** Rejects an unsafe or redirected vault path (`checkedVaultPath` semantics); `missingLeaf` allows an absent last segment. */
	check(path: string, missingLeaf: boolean): Promise<void>;
	/** Obsidian's Deleted files setting. */
	trashOption(): TrashOption;
}

export type SnapshotPackageStatus = 'available' | 'changed' | 'unavailable';

/** A listed package. `changed` lists files whose bytes no longer match their digest (copy-only). */
export interface SnapshotPackage {
	projectId: string;
	captureId: string;
	path: string;
	status: SnapshotPackageStatus;
	manifest?: SnapshotManifestV1;
	issue?: string;
	changed?: string[];
}

export interface SnapshotStoreListing {
	packages: SnapshotPackage[];
	/** Pending builds and stray entries: never adopted, disclosed. */
	ignored: { path: string; reason: string }[];
}

export async function sha256Hex(bytes: ArrayBuffer): Promise<string> {
	const digest = await crypto.subtle.digest('SHA-256', bytes);
	return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

const name = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const join = (...parts: string[]) => parts.filter(Boolean).join('/');

export function snapshotStorePath(projectId: string): string {
	if (!isStoreProjectId(projectId)) throw new Error('This project ID cannot name a snapshot store.');
	return `${SNAPSHOT_STORE_ROOT}/${projectId}`;
}

/** The desktop store host, or null where the vault is not a local folder. */
export function vaultSnapshotStoreHost(app: App): SnapshotStoreHost | null {
	const adapter = app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) return null;
	const base = adapter.getBasePath();
	return {
		adapter,
		check: async (path, missingLeaf) => { await checkedVaultPath(base, path, missingLeaf); },
		trashOption: () => {
			const vault = app.vault as unknown as { getConfig?: (key: string) => unknown };
			const value = typeof vault.getConfig === 'function' ? vault.getConfig('trashOption') : undefined;
			return value === 'local' || value === 'none' ? value : 'system';
		},
	};
}

class Unavailable extends Error {}

/** The system trash refused a package folder; it was kept. Only an explicit author choice may then delete it permanently. */
export class SystemTrashRefused extends Error {
	constructor(readonly path: string) { super(`Could not move ${path} to the system trash; it was kept.`); this.name = 'SystemTrashRefused'; }
}

export class SnapshotStore {
	constructor(private host: SnapshotStoreHost) {}

	private get adapter(): SnapshotStoreAdapter { return this.host.adapter; }

	private async checked(path: string, missingLeaf = false): Promise<string> {
		await this.host.check(path, missingLeaf);
		return path;
	}

	/** Creates each missing folder of `path`, checking every prefix before use. */
	private async ensureFolder(path: string): Promise<void> {
		const parts = path.split('/');
		for (let index = 1; index <= parts.length; index++) {
			const prefix = parts.slice(0, index).join('/');
			await this.checked(prefix, true);
			const stat = await this.adapter.stat(prefix);
			if (!stat) await this.adapter.mkdir(prefix);
			else if (stat.type !== 'folder') throw new Error(`${prefix} is a file. The snapshot store cannot be created there.`);
		}
	}

	/** Lists one project's store: validated manifests and layout, without reading payload bodies. */
	async list(projectId: string): Promise<SnapshotStoreListing> {
		const store = snapshotStorePath(projectId);
		await this.checked(SNAPSHOT_STORE_ROOT.split('/')[0]!, true);
		if (!await this.adapter.exists('.saga')) return { packages: [], ignored: [] };
		await this.checked(SNAPSHOT_STORE_ROOT, true);
		if (!await this.adapter.exists(SNAPSHOT_STORE_ROOT)) return { packages: [], ignored: [] };
		await this.checked(store, true);
		const stat = await this.adapter.stat(store);
		if (!stat) return { packages: [], ignored: [] };
		if (stat.type !== 'folder') return { packages: [], ignored: [{ path: store, reason: 'The snapshot store is a file.' }] };
		const listed = await this.adapter.list(store);
		const ignored: SnapshotStoreListing['ignored'] = listed.files.map(path => ({ path, reason: 'Not a snapshot package.' }));
		const candidates: string[] = [];
		for (const path of listed.folders) {
			const entry = name(path);
			if (isCaptureId(entry)) candidates.push(entry);
			else ignored.push({ path, reason: PENDING.test(entry) ? 'An unfinished snapshot.' : 'Not a snapshot package.' });
		}
		const packages: SnapshotPackage[] = [];
		for (const captureId of candidates) packages.push(await this.inspect(projectId, captureId));
		packages.sort((a, b) => (b.manifest?.capturedAt ?? '').localeCompare(a.manifest?.capturedAt ?? '') || a.captureId.localeCompare(b.captureId));
		return { packages, ignored };
	}

	/** Revalidates one package: owner, UUID/path agreement, layout, inventory paths, kinds and sizes. */
	async inspect(projectId: string, captureId: string): Promise<SnapshotPackage> {
		const path = `${snapshotStorePath(projectId)}/${captureId}`;
		const base: SnapshotPackage = { projectId, captureId, path, status: 'unavailable' };
		if (!isCaptureId(captureId)) return { ...base, issue: 'The package name is not a capture ID.' };
		let manifest: SnapshotManifestV1 | undefined;
		try {
			await this.checked(path);
			const stat = await this.adapter.stat(path);
			if (stat?.type !== 'folder') throw new Unavailable('The package is missing.');
			const top = await this.adapter.list(path);
			const files = top.files.map(name), folders = top.folders.map(name);
			if (files.length !== 1 || files[0] !== SNAPSHOT_MANIFEST_NAME) throw new Unavailable(files.includes(SNAPSHOT_MANIFEST_NAME)
				? 'The package holds unexpected files.' : 'The package has no committed manifest.');
			if (folders.length !== 1 || folders[0] !== SNAPSHOT_CONTENT_NAME) throw new Unavailable('The package layout is invalid.');
			const manifestPath = await this.checked(`${path}/${SNAPSHOT_MANIFEST_NAME}`);
			const manifestStat = await this.adapter.stat(manifestPath);
			if (manifestStat?.type !== 'file' || manifestStat.size > MAX_MANIFEST_BYTES) throw new Unavailable('The manifest is missing or too large.');
			let text: string;
			try { text = new TextDecoder('utf-8', { fatal: true }).decode(await this.adapter.readBinary(manifestPath)); }
			catch { throw new Unavailable('The manifest is not valid UTF-8.'); }
			const parsed = parseSnapshotManifest(text, { projectId, captureId });
			if ('issue' in parsed) throw new Unavailable(parsed.issue);
			manifest = parsed.manifest;
			await this.verifyLayout(`${path}/${SNAPSHOT_CONTENT_NAME}`, manifest);
			return { ...base, status: 'available', manifest };
		} catch (error) {
			if (!(error instanceof Unavailable)) console.error(`[Saga] Snapshot package ${path} could not be read.`, error);
			return { ...base, ...(manifest ? { manifest } : {}), issue: error instanceof Unavailable ? error.message : 'The package could not be read.' };
		}
	}

	/** The actual tree must equal the inventory: no missing, extra, case-colliding or retyped entries; equal sizes. */
	private async verifyLayout(content: string, manifest: SnapshotManifestV1): Promise<void> {
		await this.checked(content);
		const top = await this.adapter.list(content);
		const payloadKind: SnapshotEntryKind = manifest.payload.kind;
		const names = [...top.files.map(name), ...top.folders.map(name)];
		if (names.length !== 1 || names[0] !== manifest.payload.name
			|| (payloadKind === 'file' ? top.files.length !== 1 : top.folders.length !== 1)) throw new Unavailable('The payload is missing or replaced.');
		const expected = new Map(manifest.entries.map(entry => [entry.path, entry]));
		const seen = new Set<string>();
		const keys = new Set<string>();
		const visit = async (relative: string, kind: SnapshotEntryKind): Promise<void> => {
			const entry = expected.get(relative);
			if (!entry || entry.kind !== kind) throw new Unavailable(`The payload has an unexpected entry: ${relative || manifest.payload.name}.`);
			const key = collisionKey(relative);
			if (keys.has(key)) throw new Unavailable(`The payload has colliding entries: ${relative}.`);
			keys.add(key); seen.add(relative);
			const absolute = await this.checked(join(content, manifest.payload.name, relative));
			const stat = await this.adapter.stat(absolute);
			if (!stat || stat.type !== kind) throw new Unavailable(`The payload entry ${relative || manifest.payload.name} changed type.`);
			if (kind === 'file') {
				if (stat.size !== entry.size) throw new Unavailable(`The payload file ${relative || manifest.payload.name} changed size.`);
				return;
			}
			const listed = await this.adapter.list(absolute);
			const prefix = join(content, manifest.payload.name, relative) + '/';
			for (const [paths, childKind] of [[listed.files, 'file'], [listed.folders, 'folder']] as const) {
				for (const child of paths) {
					if (!child.startsWith(prefix) || !isSafeRelativePath(child.slice(prefix.length)) || child.slice(prefix.length).includes('/'))
						throw new Unavailable(`The payload has an unsafe entry: ${child}.`);
					await visit(join(relative, child.slice(prefix.length)), childKind);
				}
			}
		};
		await visit('', payloadKind);
		if (seen.size !== expected.size) throw new Unavailable('The payload is missing captured entries.');
	}

	private payloadPath(pkg: Pick<SnapshotPackage, 'path'>, manifest: SnapshotManifestV1, relative: string): string {
		return join(pkg.path, SNAPSHOT_CONTENT_NAME, manifest.payload.name, relative);
	}

	/** Reads one captured file; `changed` is true when its bytes no longer match the inventory digest. */
	async readEntry(pkg: SnapshotPackage, relative: string): Promise<{ bytes: ArrayBuffer; changed: boolean }> {
		const manifest = pkg.manifest;
		if (pkg.status === 'unavailable' || !manifest) throw new Error('This snapshot is unavailable.');
		const entry = manifest.entries.find(item => item.path === relative);
		if (entry?.kind !== 'file') throw new Error(`The snapshot has no file ${relative}.`);
		const bytes = await this.adapter.readBinary(await this.checked(this.payloadPath(pkg, manifest, relative)));
		return { bytes, changed: bytes.byteLength !== entry.size || await sha256Hex(bytes) !== entry.sha256 };
	}

	/** Revalidates layout and every digest: `changed` when only content drifted, `unavailable` otherwise. */
	async verify(pkg: SnapshotPackage): Promise<SnapshotPackage> {
		const current = await this.inspect(pkg.projectId, pkg.captureId);
		if (current.status === 'unavailable' || !current.manifest) return current;
		const changed: string[] = [];
		for (const entry of current.manifest.entries) {
			if (entry.kind !== 'file') continue;
			try { if ((await this.readEntry(current, entry.path)).changed) changed.push(entry.path); }
			catch { return { ...current, status: 'unavailable', issue: `The payload file ${entry.path || current.manifest.payload.name} cannot be read.` }; }
		}
		return changed.length ? { ...current, status: 'changed', changed } : current;
	}

	/** Starts a package under its reserved `pending-<uuid>` name. */
	async begin(projectId: string, payload: { name: string; kind: SnapshotEntryKind }): Promise<PendingSnapshotPackage> {
		const store = snapshotStorePath(projectId);
		await this.ensureFolder(store);
		const captureId = crypto.randomUUID();
		const path = `${store}/pending-${captureId}`;
		await this.checked(path, true);
		if (await this.adapter.exists(path) || await this.adapter.exists(`${store}/${captureId}`)) throw new Error('A snapshot package with this ID already exists.');
		await this.adapter.mkdir(path);
		const pending = new PendingSnapshotPackage(this, projectId, captureId, path, payload);
		try {
			await this.adapter.mkdir(await this.checked(`${path}/${SNAPSHOT_CONTENT_NAME}`, true));
			if (payload.kind === 'folder') await this.adapter.mkdir(await this.checked(pending.payloadPath(''), true));
		} catch (error) { await pending.discard().catch(() => {}); throw error; }
		return pending;
	}

	/**
	 * Deletes one package directory following the Deleted files setting, never another policy. A failure leaves it
	 * in place. `expected` guards against deleting a package replaced since it was reviewed.
	 */
	/**
	 * Edits a package's label and optional description (docs/architecture.md › Snapshots workspace): payload, capture identity and restore matching
	 * stay unchanged. The package is revalidated against the reviewed manifest; the new manifest is staged and read
	 * back, the old one moved aside, the staged one promoted (the adapter never renames over a file) and the result
	 * verified before the old copy is removed. A failure restores the old manifest.
	 */
	async updateMetadata(pkg: Pick<SnapshotPackage, 'projectId' | 'captureId'>, expected: SnapshotManifestV1, change: { label: string; description?: string }): Promise<SnapshotPackage> {
		const current = await this.inspect(pkg.projectId, pkg.captureId);
		if (current.status === 'unavailable' || !current.manifest) throw new Error(`The snapshot is unavailable${current.issue ? `: ${current.issue}` : '.'}`);
		if (JSON.stringify(current.manifest) !== JSON.stringify(expected)) throw new Error('The snapshot changed since it was opened. Refresh and try again.');
		const label = change.label.trim(), description = change.description?.trim();
		const next: SnapshotManifestV1 = { ...current.manifest, label, ...(description ? { description } : {}) };
		if (!description) delete next.description;
		const committed = await this.checked(`${current.path}/${SNAPSHOT_MANIFEST_NAME}`);
		const staged = await this.checked(`${current.path}/${SNAPSHOT_STAGED_MANIFEST_NAME}`, true);
		const previous = await this.checked(`${current.path}/${SNAPSHOT_PREVIOUS_MANIFEST_NAME}`, true);
		if (await this.adapter.exists(staged) || await this.adapter.exists(previous)) throw new Error('An earlier edit of this snapshot was interrupted; it was left as it is.');
		const bytes = new TextEncoder().encode(serializeSnapshotManifest(next));
		await this.adapter.writeBinary(staged, bytes.buffer);
		const parsed = parseSnapshotManifest(new TextDecoder().decode(await this.adapter.readBinary(staged)), { projectId: pkg.projectId, captureId: pkg.captureId });
		if ('issue' in parsed) { await this.adapter.remove(staged); throw new Error(`The edited snapshot record is invalid: ${parsed.issue}`); }
		const original = await this.adapter.readBinary(committed);
		await this.adapter.rename(committed, previous);
		try {
			await this.adapter.rename(staged, committed);
			await this.adapter.remove(previous);
			const verified = await this.inspect(pkg.projectId, pkg.captureId);
			if (verified.status === 'unavailable') throw new Error(verified.issue ?? 'The edited snapshot could not be verified.');
			return verified;
		} catch (error) {
			// Put the reviewed record back: from the aside copy when it is still there, otherwise from memory.
			if (await this.adapter.exists(committed)) await this.adapter.remove(committed);
			if (await this.adapter.exists(previous)) await this.adapter.rename(previous, committed);
			else await this.adapter.writeBinary(committed, original);
			if (await this.adapter.exists(staged)) await this.adapter.remove(staged);
			throw error;
		}
	}

	async deletePackage(pkg: Pick<SnapshotPackage, 'projectId' | 'captureId'>, expected?: SnapshotManifestV1, permanently = false): Promise<void> {
		const current = await this.inspect(pkg.projectId, pkg.captureId);
		if (expected && JSON.stringify(current.manifest) !== JSON.stringify(expected)) throw new Error('The snapshot changed since it was reviewed.');
		await this.removeDirectory(current.path, permanently);
	}

	/** @internal Removes a store directory under the Deleted files setting and confirms it is gone. */
	async removeDirectory(path: string, permanently = false): Promise<void> {
		if (!path.startsWith(SNAPSHOT_STORE_ROOT + '/') || path.split('/').length !== 4) throw new Error('Only a snapshot package can be deleted.');
		await this.checked(path);
		const option = permanently ? 'none' : this.host.trashOption();
		if (option === 'system') {
			// Obsidian reports only true/false here. A refusal right after a large write can be transient, so the same
			// policy is retried briefly; it never falls back to another policy.
			let moved = await this.adapter.trashSystem(path);
			for (const delay of [400, 1600]) {
				if (moved || !await this.adapter.exists(path)) break;
				await new Promise(resolve => window.setTimeout(resolve, delay));
				moved = await this.adapter.trashSystem(path);
			}
			if (!moved && await this.adapter.exists(path)) throw new SystemTrashRefused(path);
		} else if (option === 'local') await this.adapter.trashLocal(path);
		else await this.adapter.rmdir(path, true);
		if (await this.adapter.exists(path)) throw new Error(`Could not delete ${path}; it was kept.`);
	}

	/** @internal */
	adapterFor(): SnapshotStoreAdapter { return this.adapter; }
	/** @internal */
	check(path: string, missingLeaf = false): Promise<string> { return this.checked(path, missingLeaf); }
}

/** A package being built. Its manifest is staged, then promoted to `manifest.json` as the very last write. */
export class PendingSnapshotPackage {
	private published = false;
	private finalPath: string | null = null;
	constructor(
		private store: SnapshotStore,
		readonly projectId: string,
		readonly captureId: string,
		readonly pendingPath: string,
		readonly payload: { name: string; kind: SnapshotEntryKind },
	) {}

	get path(): string { return this.finalPath ?? this.pendingPath; }
	get isPublished(): boolean { return this.published; }

	payloadPath(relative: string): string { return join(this.path, SNAPSHOT_CONTENT_NAME, this.payload.name, relative); }

	async folder(relative: string): Promise<void> {
		if (!isSafeRelativePath(relative)) throw new Error(`Unsafe snapshot path: ${relative}`);
		await this.store.adapterFor().mkdir(await this.store.check(this.payloadPath(relative), true));
	}

	async file(relative: string, bytes: ArrayBuffer): Promise<void> {
		if (!isSafeRelativePath(relative, this.payload.kind === 'file' && relative === '')) throw new Error(`Unsafe snapshot path: ${relative}`);
		await this.store.adapterFor().writeBinary(await this.store.check(this.payloadPath(relative), true), bytes);
	}

	/** Reads a written payload file back, for the publication check. */
	async read(relative: string): Promise<ArrayBuffer> {
		return this.store.adapterFor().readBinary(await this.store.check(this.payloadPath(relative)));
	}

	async stage(manifest: SnapshotManifestV1): Promise<void> {
		if (manifest.captureId !== this.captureId || manifest.projectId !== this.projectId) throw new Error('The manifest does not belong to this package.');
		const bytes = new TextEncoder().encode(serializeSnapshotManifest(manifest));
		await this.store.adapterFor().writeBinary(await this.store.check(`${this.path}/${SNAPSHOT_STAGED_MANIFEST_NAME}`, true), bytes.buffer);
	}

	/**
	 * Renames the package to its final path, runs `recheck`, then promotes the staged manifest. An ambiguous
	 * promotion failure is resolved by inspecting the exact package: it is committed only if it validates.
	 */
	async publish(recheck: () => Promise<void>): Promise<SnapshotPackage> {
		const adapter = this.store.adapterFor();
		const final = `${snapshotStorePath(this.projectId)}/${this.captureId}`;
		await this.store.check(final, true);
		if (await adapter.exists(final)) throw new Error('A snapshot package with this ID already exists.');
		await adapter.rename(await this.store.check(this.pendingPath), final);
		this.finalPath = final;
		await recheck();
		const staged = await this.store.check(`${final}/${SNAPSHOT_STAGED_MANIFEST_NAME}`);
		const committed = await this.store.check(`${final}/${SNAPSHOT_MANIFEST_NAME}`, true);
		try { await adapter.rename(staged, committed); }
		catch (error) {
			const outcome = await this.store.inspect(this.projectId, this.captureId);
			if (outcome.status !== 'available') throw error;
			console.warn('[Saga] Snapshot manifest promotion reported a failure but the package is committed.', error);
		}
		const outcome = await this.store.inspect(this.projectId, this.captureId);
		if (outcome.status !== 'available') throw new Error(`The snapshot could not be verified after publication: ${outcome.issue ?? 'unknown issue'}`);
		this.published = true;
		return outcome;
	}

	/** Removes the unpublished package (pending or final path) under the Deleted files setting. */
	async discard(): Promise<void> {
		if (this.published) throw new Error('A published snapshot is not discarded.');
		const adapter = this.store.adapterFor();
		await this.store.check(this.path, true);
		if (!await adapter.exists(this.path)) return;
		await this.store.removeDirectory(this.path);
	}
}
