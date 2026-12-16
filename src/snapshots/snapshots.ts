import { MarkdownView, TFile, TFolder } from 'obsidian';
import type { App, EventRef, TAbstractFile } from 'obsidian';
import type { SceneDocuments } from '../manuscript/scene-documents';
import { changeManuscriptStructure } from '../manuscript/manuscript-structure';
import { cleanVaultPath, containsPath, isSnapshotPendingName, operationalFolderPaths, snapshotDate, snapshotFolderPath, snapshotLabel } from './snapshot-paths';
import { isLegacyProjectFolderName } from '../core/projects';
import { trashVaultEntry } from '../shared/vault-trash';
import type { SnapshotScope } from '../core/projects';
import { compareBinderPaths } from '../binder/binder-selection';
import { inspectSceneId } from '../planning/scenes/planning-scene-identity';
import { splitFrontmatter } from '../shared/markdown-visible-text';
import {
	SNAPSHOT_MANIFEST_FORMAT, SNAPSHOT_MANIFEST_VERSION, isSafeSegment,
	type SnapshotInventoryEntry, type SnapshotManifestV1, type SnapshotSceneIdRecord, type SnapshotSceneRecord,
} from './snapshot-manifest';
import { sha256Hex, SNAPSHOT_STORE_ROOT, type PendingSnapshotPackage, type SnapshotPackage, type SnapshotStore } from './snapshot-store';

type RestoreSource = TAbstractFile | SnapshotPackage;

/** Services the protected capture protocol depends on; absent in the legacy path-only API. */
export interface SnapshotsHost {
	store?: SnapshotStore | null;
	/** Runs the locked phase behind project transitions and manuscript restructuring (`runProjectBarrier`). */
	barrier?: <T>(action: () => Promise<T>) => Promise<T>;
	restructuring?: {
		busy(): boolean;
		/** Reads the book's journal: true while an interrupted restructuring awaits review. */
		interrupted(projectId: string): Promise<boolean>;
	};
}

/** A replacement tree read from a legacy vault copy, a protected package or a pending safety copy. */
type RestoreNode =
	| { kind: 'file'; name: string; read(): Promise<ArrayBuffer> }
	| { kind: 'folder'; name: string; children(): Promise<RestoreNode[]> };

interface CaptureItem { relative: string; item: TAbstractFile }
interface PreparedCapture { pending: PendingSnapshotPackage; manifest: SnapshotManifestV1; items: CaptureItem[]; stopWatching: () => void; changed: () => string | null }

const decodeStrict = (bytes: ArrayBuffer): string | null => {
	try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
};
const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');
const isPackage = (source: RestoreSource): source is SnapshotPackage => !(source instanceof TFile) && !(source instanceof TFolder) && 'captureId' in source;

/** Local, explicit snapshot operations. No vault scans, background timers, or persistent listeners. */
export class Snapshots {
	busy = false;
	private disposed = false;
	private listeners = new Set<(busy: boolean) => void>();
	constructor(private app: App, private documents: SceneDocuments, private refreshEditors: () => void, private host: SnapshotsHost = {}) {}

	subscribe(listener: (busy: boolean) => void): () => void {
		this.listeners.add(listener);
		listener(this.busy);
		return () => this.listeners.delete(listener);
	}
	private setBusy(busy: boolean): void {
		this.busy = busy;
		for (const listener of this.listeners) listener(busy);
	}
	dispose(): void { this.disposed = true; this.listeners.clear(); }
	/** The protected store, when the desktop app provides one. Reading it writes nothing. */
	get store(): SnapshotStore | null { return this.host.store ?? null; }
	/** Every package of a project, newest first (unavailable ones included); manifests only, no bodies. */
	async listProjectPackages(projectId: string): Promise<SnapshotPackage[]> {
		return this.host.store ? (await this.host.store.list(projectId)).packages : [];
	}
	/** Revalidates a package's layout and digests: available, changed since capture, or unavailable. */
	verifyPackage(pkg: SnapshotPackage): Promise<SnapshotPackage> {
		return this.requireStore().verify(pkg);
	}
	private assertActive(): void { if (this.disposed) throw new Error('Snapshot operation cancelled because the plugin was unloaded.'); }

	/** Legacy in-vault snapshots eligible for `target`. Protected packages are listed by `listPackages`. */
	list(location: SnapshotScope, target: TAbstractFile): TAbstractFile[] {
		if (location.issue) return [];
		const { storage, sharedStorage } = this.resolveLocation(location);
		const current = this.app.vault.getAbstractFileByPath(storage);
		let items = current instanceof TFolder ? [...current.children] : [];
		{
			const shared = this.app.vault.getAbstractFileByPath(sharedStorage);
			if (shared instanceof TFolder && location.includeLegacyRootSnapshots) {
				// Root-level snapshots from before project folders; no project's folder (current or retired) is one.
				const owned = new Set(location.ownedFolderNames.map(name => name.toLocaleLowerCase()));
				items.push(...shared.children.filter(item => !(item instanceof TFolder) || !owned.has(item.name.toLocaleLowerCase())
					&& !location.projectIds.some(id => isLegacyProjectFolderName(item.name, id))));
			}
		}
		return items.filter(item => !isSnapshotPendingName(item.name)
			&& ((target instanceof TFolder && item instanceof TFolder)
				|| (target instanceof TFile && item instanceof TFile && item.extension === target.extension)))
			.sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
	}

	/** Every legacy in-vault snapshot of the project's archive (both kinds), for the Snapshots workspace. */
	listLegacy(location: SnapshotScope): TAbstractFile[] {
		const root = this.app.vault.getRoot();
		const folders = this.list(location, root);
		const files = (() => {
			if (location.issue) return [];
			const { storage, sharedStorage } = this.resolveLocation(location);
			const items = [storage, ...location.includeLegacyRootSnapshots ? [sharedStorage] : []]
				.map(path => this.app.vault.getAbstractFileByPath(path)).flatMap(folder => folder instanceof TFolder ? folder.children : []);
			return items.filter((item): item is TFile => item instanceof TFile && !isSnapshotPendingName(item.name));
		})();
		return [...folders, ...files].sort((a, b) => b.name.localeCompare(a.name, undefined, { numeric: true }));
	}

	/**
	 * The project's protected packages for `target`, newest first: same kind and extension, plus unavailable
	 * packages whose kind cannot be read, so a backup never silently disappears. Reads manifests, never bodies.
	 */
	async listPackages(scope: SnapshotScope, target: TAbstractFile): Promise<SnapshotPackage[]> {
		const store = this.host.store;
		if (!store) return [];
		const listing = await store.list(scope.projectId);
		for (const ignored of listing.ignored) console.warn(`[Saga] Ignored in the snapshot store: ${ignored.path} (${ignored.reason})`);
		return listing.packages.filter(pkg => !pkg.manifest || this.compatible(target, pkg.manifest));
	}

	private compatible(target: TAbstractFile, manifest: SnapshotManifestV1): boolean {
		if (target instanceof TFolder) return manifest.payload.kind === 'folder';
		if (!(target instanceof TFile) || manifest.payload.kind !== 'file') return false;
		const dot = manifest.payload.name.lastIndexOf('.');
		const extension = dot > 0 ? manifest.payload.name.slice(dot + 1) : '';
		return extension.toLocaleLowerCase() === target.extension.toLocaleLowerCase();
	}

	/** Publishes a protected package through the verified capture protocol (§10.1). */
	create(target: TAbstractFile, location: SnapshotScope, label: string): Promise<SnapshotPackage> {
		return this.createProtected(target, location, label);
	}

	/**
	 * Replaces `target` with `source` (a protected package or a legacy in-vault copy). A complete safety copy is made
	 * first as a pending protected package, and a failed replacement rolls back from it. With `keepBackup` it is
	 * published as a "before restore" snapshot and its path returned; otherwise it is discarded after success (null).
	 * It is also published when rollback or cleanup fails, so the original content stays findable.
	 */
	restore(target: TAbstractFile, source: RestoreSource, location: SnapshotScope, keepBackup = true): Promise<string | null> {
		return this.restoreProtected(target, source, location, keepBackup);
	}

	private validateLegacySource(target: TAbstractFile, source: TAbstractFile, location: SnapshotScope): void {
		const { storage, sharedStorage } = this.resolveLocation(location);
		const ownedLegacySnapshot = location.includeLegacyRootSnapshots && source.parent?.path === sharedStorage;
		if (!source.parent || (source.parent.path !== storage && !ownedLegacySnapshot)
			|| isSnapshotPendingName(source.name)) throw new Error('Choose a completed snapshot from the snapshot folder.');
		if ((target instanceof TFolder) !== (source instanceof TFolder)
			|| (target instanceof TFile && source instanceof TFile && target.extension !== source.extension)) throw new Error('Choose a snapshot of the same file or folder type.');
	}

	private assertCurrent(file: TAbstractFile): void {
		const current = cleanVaultPath(file.path) ? this.app.vault.getAbstractFileByPath(file.path) : this.app.vault.getRoot();
		if (current !== file) throw new Error('The selected item no longer exists. Open the binder menu again.');
	}

	/**
	 * Busy guard, locks and the flush of native and stack editors. `verified` (the protected protocol) also refuses a
	 * flush that ended in conflict recovery or left a stack session diverging from the saved note.
	 */
	private async exclusive<T>(paths: string[], operation: () => Promise<T>, verified = false): Promise<T> {
		this.assertActive();
		if (this.busy) throw new Error('Another snapshot operation is still running.');
		this.setBusy(true);
		const unlock = this.documents.lock(paths);
		try {
			this.refreshEditors();
			for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
				const view = leaf.view;
				if (view instanceof MarkdownView && view.file && paths.some(path => containsPath(path, view.file!.path))) await view.save();
			}
			for (const path of paths) {
				if (verified) await this.documents.flushVerifiedWithin(path);
				else await this.documents.flushWithin(path);
			}
			return await operation();
		} finally {
			unlock();
			this.setBusy(false);
			this.refreshEditors();
		}
	}

	// ── Protected storage (SR-23) ──────────────────────────────────────────────────────────────────────

	private requireStore(): SnapshotStore {
		if (!this.host.store) throw new Error('Snapshots need the desktop app with a local vault folder.');
		return this.host.store;
	}

	private isWholeManuscript(target: TAbstractFile, scope: SnapshotScope): boolean {
		return target instanceof TFolder && cleanVaultPath(target.path) === cleanVaultPath(scope.manuscriptRoot);
	}

	private assertRestructuringIdle(): void {
		if (this.host.restructuring?.busy()) throw new Error('Wait for the manuscript restructuring to finish.');
	}
	private async assertNoInterruptedRestructuring(scope: SnapshotScope): Promise<void> {
		if (await this.host.restructuring?.interrupted(scope.projectId))
			throw new Error('Review the interrupted manuscript restructuring first. Snapshots of single scenes and folders stay available.');
	}

	/**
	 * Runs a protected operation: refuses during a restructuring (and, for the whole manuscript, while an interrupted
	 * one awaits review), then queues behind project transitions and re-resolves the book before locking.
	 */
	private async serialized<T>(scope: SnapshotScope, whole: boolean, paths: string[], operation: () => Promise<T>): Promise<T> {
		this.assertActive();
		if (this.busy) throw new Error('Another snapshot operation is still running.');
		this.assertRestructuringIdle();
		if (whole) await this.assertNoInterruptedRestructuring(scope);
		const barrier = this.host.barrier ?? (<R>(action: () => Promise<R>) => action());
		return barrier(async () => {
			this.assertActive();
			if (scope.current && !scope.current()) throw new Error('The active book changed. Open the Binder menu again.');
			this.assertRestructuringIdle();
			if (whole) await this.assertNoInterruptedRestructuring(scope);
			return this.exclusive(paths, operation, true);
		});
	}

	private validateProtectedTarget(target: TAbstractFile, scope: SnapshotScope): void {
		this.assertCurrent(target);
		if (!containsPath(scope.manuscriptRoot, target.path)) throw new Error('Choose an item inside the manuscript folder.');
		if (operationalFolderPaths(scope.manuscriptRoot).some(path => containsPath(path, target.path)))
			throw new Error('Snapshots cannot be created or restored inside the snapshot archive or Trash.');
		if (!(target instanceof TFile) && !(target instanceof TFolder)) throw new Error('Unsupported snapshot item.');
	}

	private async createProtected(target: TAbstractFile, scope: SnapshotScope, label: string): Promise<SnapshotPackage> {
		this.requireStore();
		this.validateProtectedTarget(target, scope);
		const whole = this.isWholeManuscript(target, scope);
		return this.serialized(scope, whole, [target.path], async () => {
			this.validateProtectedTarget(target, scope);
			const capture = await this.prepareCapture(target, scope, label, false);
			try {
				return await capture.pending.publish(async () => {
					this.assertActive();
					if (scope.current && !scope.current()) throw new Error('The active book changed during the snapshot; nothing was saved.');
					await this.verifySources(target, scope, capture);
				});
			} catch (error) {
				await this.abandon(capture.pending);
				throw error;
			} finally { capture.stopWatching(); }
		});
	}

	/** Removes an unpublished package; a failed cleanup keeps an actionable path in the error. */
	private async abandon(pending: PendingSnapshotPackage): Promise<void> {
		try { await pending.discard(); }
		catch (cleanupError) {
			console.error(`[Saga] An incomplete snapshot remains at ${pending.path}`, cleanupError);
			throw new Error(`The snapshot failed and its incomplete copy remains at ${pending.path}.`);
		}
	}

	/** Source tree in Binder order, excluding operational folders; the payload root is `''`. */
	private inventory(target: TAbstractFile, excluded: string[]): CaptureItem[] {
		const items: CaptureItem[] = [{ relative: '', item: target }];
		const visit = (folder: TFolder, relative: string) => {
			const children = [...folder.children].filter(child => !excluded.some(path => containsPath(path, child.path)))
				.sort((a, b) => compareBinderPaths(a.path, b.path));
			for (const child of children) {
				if (!isSafeSegment(child.name)) throw new Error(`${child.path} has a name that cannot be stored in a snapshot.`);
				const path = relative ? `${relative}/${child.name}` : child.name;
				if (child.path.split('/').includes(SNAPSHOT_STORE_ROOT.split('/')[0]!)) throw new Error('The snapshot store cannot be captured.');
				items.push({ relative: path, item: child });
				if (child instanceof TFolder) visit(child, path);
			}
		};
		if (target instanceof TFolder) visit(target, '');
		return items;
	}

	/** Watches source events during the copy. Store writes emit none; legacy archive events are not source changes. */
	private watch(target: TAbstractFile, excluded: string[]): { stop: () => void; changed: () => string | null } {
		const vault = this.app.vault as App['vault'] & { on?: App['vault']['on']; offref?: App['vault']['offref'] };
		let changed: string | null = null;
		if (typeof vault.on !== 'function') return { stop: () => {}, changed: () => changed };
		const root = cleanVaultPath(target.path);
		const relevant = (path: string) => (target instanceof TFolder ? containsPath(root, path) : cleanVaultPath(path) === root)
			&& !excluded.some(operational => containsPath(operational, path));
		const note = (path: string) => { if (!changed && relevant(path)) changed = path; };
		const refs: EventRef[] = [
			vault.on('modify', file => note(file.path)),
			vault.on('create', file => note(file.path)),
			vault.on('delete', file => note(file.path)),
			vault.on('rename', (file, oldPath) => { note(file.path); note(oldPath); }),
		];
		return { stop: () => { for (const ref of refs) vault.offref?.(ref); }, changed: () => changed };
	}

	/**
	 * Copies `target` into a pending package and stages its verified manifest; nothing is published. Each source is
	 * read once for payload and digest. With `verifyNow` (a restore's safety copy) the sources are re-verified at once.
	 */
	private async prepareCapture(target: TAbstractFile, scope: SnapshotScope, label: string, verifyNow: boolean): Promise<PreparedCapture> {
		const store = this.requireStore();
		this.assertCurrent(target);
		const excluded = operationalFolderPaths(scope.manuscriptRoot);
		const whole = this.isWholeManuscript(target, scope);
		const root = cleanVaultPath(scope.manuscriptRoot), targetPath = cleanVaultPath(target.path);
		const origin = whole ? '' : root ? targetPath.slice(root.length + 1) : targetPath;
		const items = this.inventory(target, excluded);
		const watching = this.watch(target, excluded);
		const now = new Date();
		const extension = target instanceof TFile && target.extension ? `.${target.extension}` : '';
		const base = target instanceof TFile ? target.basename : target.name || this.app.vault.getName();
		const extra = snapshotLabel(label);
		const payloadName = `${base}_${snapshotDate(now)}${extra ? '_' + extra : ''}${extension}`;
		if (!isSafeSegment(payloadName)) { watching.stop(); throw new Error('This item name cannot be stored in a snapshot.'); }
		let pending: PendingSnapshotPackage;
		try { pending = await store.begin(scope.projectId, { name: payloadName, kind: target instanceof TFolder ? 'folder' : 'file' }); }
		catch (error) { watching.stop(); throw error; }
		try {
			const entries: SnapshotInventoryEntry[] = [], scenes: SnapshotSceneRecord[] = [];
			for (const { relative, item } of items) {
				this.assertActive();
				if (item instanceof TFolder) {
					if (relative) await pending.folder(relative);
					entries.push({ path: relative, kind: 'folder' });
					continue;
				}
				if (!(item instanceof TFile)) throw new Error(`${item.path} cannot be captured.`);
				const bytes = await this.app.vault.readBinary(item);
				const sha256 = await sha256Hex(bytes);
				await pending.file(relative, bytes);
				entries.push({ path: relative, kind: 'file', size: bytes.byteLength, sha256 });
				if (item.extension.toLocaleLowerCase() === 'md') scenes.push({ path: relative, id: this.sceneId(bytes) });
				this.assertBufferAgrees(item, bytes);
			}
			// The written payload must read back exactly as captured.
			for (const entry of entries) {
				if (entry.kind !== 'file') continue;
				const written = await pending.read(entry.path);
				if (written.byteLength !== entry.size || await sha256Hex(written) !== entry.sha256)
					throw new Error(`The snapshot copy of ${entry.path || payloadName} could not be verified.`);
			}
			const manifest: SnapshotManifestV1 = {
				format: SNAPSHOT_MANIFEST_FORMAT, version: SNAPSHOT_MANIFEST_VERSION,
				captureId: pending.captureId, projectId: scope.projectId,
				capturedAt: now.toISOString(), localDate: snapshotDate(now),
				label: label.trim(),
				scope: target instanceof TFile ? (target.extension.toLocaleLowerCase() === 'md' ? 'scene' : 'file') : whole ? 'manuscript' : 'folder',
				manuscriptRoot: scope.manuscriptRoot, origin,
				payload: { name: payloadName, kind: target instanceof TFolder ? 'folder' : 'file' },
				entries, scenes,
			};
			const capture: PreparedCapture = { pending, manifest, items, stopWatching: watching.stop, changed: watching.changed };
			if (verifyNow) await this.verifySources(target, scope, capture);
			await pending.stage(manifest);
			return capture;
		} catch (error) {
			watching.stop();
			try { await this.abandon(pending); }
			catch (cleanupError) { throw new Error(`${error instanceof Error ? error.message : String(error)} ${(cleanupError as Error).message}`); }
			throw error;
		}
	}

	private sceneId(bytes: ArrayBuffer): SnapshotSceneIdRecord {
		const text = decodeStrict(bytes);
		if (text === null) return { kind: 'malformed', message: 'The note is not valid UTF-8.' };
		const inspected = inspectSceneId(text);
		return inspected.kind === 'valid' ? { kind: 'valid', id: inspected.id! }
			: inspected.kind === 'malformed' ? { kind: 'malformed', message: inspected.message ?? 'Malformed scene ID.' } : { kind: 'missing' };
	}

	/** Open stack and native buffers must agree with the captured bytes; divergent open content is never captured silently. */
	private assertBufferAgrees(file: TFile, bytes: ArrayBuffer): void {
		if (file.extension.toLocaleLowerCase() !== 'md') return;
		const text = decodeStrict(bytes);
		const session = this.documents.get(file);
		if (session && (session.hasUnsavedChanges || text === null || editorText(session.text) !== editorText(splitFrontmatter(text).body)))
			throw new Error(`${file.path} has unsaved or diverging manuscript text. Let it save, then take the snapshot again.`);
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view as MarkdownView & { getViewData?: () => string; data?: string };
			if (!(view instanceof MarkdownView) || view.file !== file) continue;
			const data = typeof view.getViewData === 'function' ? view.getViewData() : view.data;
			if (typeof data === 'string' && (text === null || editorText(data) !== editorText(text)))
				throw new Error(`${file.path} has unsaved changes in an open note. Let it save, then take the snapshot again.`);
		}
	}

	/** Source generation at the checked boundary: same objects, paths and kinds, unchanged bytes, no source events. */
	private async verifySources(target: TAbstractFile, scope: SnapshotScope, capture: PreparedCapture): Promise<void> {
		const fail = (path: string) => { throw new Error(`${path} changed while the snapshot was taken; nothing was saved. Take the snapshot again.`); };
		const changed = capture.changed();
		if (changed) fail(changed);
		this.assertCurrent(target);
		const current = this.inventory(target, operationalFolderPaths(scope.manuscriptRoot));
		if (current.length !== capture.items.length || current.some((entry, index) => entry.item !== capture.items[index]!.item
			|| entry.relative !== capture.items[index]!.relative)) fail(target.path || this.app.vault.getName());
		const expected = new Map(capture.manifest.entries.map(entry => [entry.path, entry]));
		for (const { relative, item } of current) {
			this.assertActive();
			if (!(item instanceof TFile)) continue;
			const bytes = await this.app.vault.readBinary(item);
			const entry = expected.get(relative);
			if (!entry || bytes.byteLength !== entry.size || await sha256Hex(bytes) !== entry.sha256) fail(item.path);
			this.assertBufferAgrees(item, bytes);
		}
		const late = capture.changed();
		if (late) fail(late);
	}

	private async restoreProtected(target: TAbstractFile, source: RestoreSource, scope: SnapshotScope, keepBackup: boolean): Promise<string | null> {
		this.validateProtectedTarget(target, scope);
		let reviewed: SnapshotPackage | null = null;
		if (isPackage(source)) {
			if (source.projectId !== scope.projectId) throw new Error('Choose a snapshot of this book.');
			if (!source.manifest || source.status === 'unavailable') throw new Error('This snapshot is unavailable.');
			if (!this.compatible(target, source.manifest)) throw new Error('Choose a snapshot of the same file or folder type.');
			reviewed = source;
		} else {
			if (scope.issue) throw new Error(scope.issue);
			this.validateLegacySource(target, source, scope);
		}
		const store = this.requireStore();
		const whole = this.isWholeManuscript(target, scope);
		const originalPath = target.path;
		const excluded = operationalFolderPaths(scope.manuscriptRoot);
		// A restore can bring back other Chapters or another order: stored Event Chapters follow it.
		return changeManuscriptStructure(() => this.serialized(scope, whole, isPackage(source) ? [originalPath] : [originalPath, source.path], async () => {
			this.validateProtectedTarget(target, scope);
			let replacement: RestoreNode;
			if (reviewed) {
				const current = await store.verify(reviewed);
				if (current.status === 'changed') throw new Error('This snapshot was changed outside Saga since it was taken. Its text can be copied, but it is not restored.');
				if (current.status !== 'available' || JSON.stringify(current.manifest) !== JSON.stringify(reviewed.manifest))
					throw new Error(`This snapshot is unavailable${current.issue ? `: ${current.issue}` : '.'}`);
				replacement = this.packageNode(current, async relative => {
					const read = await store.readEntry(current, relative);
					if (read.changed) throw new Error('The snapshot changed during the restore.');
					return read.bytes;
				});
			} else {
				this.assertCurrent(source as TAbstractFile);
				replacement = this.vaultNode(source as TAbstractFile);
			}
			// Finish and verify the safety copy before changing any destination content.
			const backup = await this.prepareCapture(target, scope, 'before restore', true);
			backup.stopWatching();
			const backupNode = this.packageNode({ manifest: backup.manifest }, async relative => {
				const bytes = await backup.pending.read(relative);
				const entry = backup.manifest.entries.find(item => item.path === relative);
				if (!entry || bytes.byteLength !== entry.size || await sha256Hex(bytes) !== entry.sha256) throw new Error('The safety copy changed.');
				return bytes;
			});
			try {
				await this.replaceTree(replacement, originalPath, excluded);
				await this.documents.reloadWithin(originalPath);
				this.assertActive();
			} catch (error) {
				console.error('Saga: snapshot restore failed', error);
				try {
					await this.replaceTree(backupNode, originalPath, excluded, true);
					await this.documents.reloadWithin(originalPath);
				} catch (rollbackError) {
					console.error('Saga: snapshot rollback failed', rollbackError);
					const kept = await this.keepSafetyCopy(backup, 'before failed restore');
					throw new Error(`Restore failed and could not be rolled back. The original content is preserved in the snapshot ${kept}.`);
				}
				if (!keepBackup) {
					const kept = await this.dropSafetyCopy(backup);
					throw new Error(`Restore failed; the original content was restored.${kept ? ` Its temporary copy could not be removed and was kept as the snapshot ${kept}.` : ''}`);
				}
				throw new Error(`Restore failed; the original content was restored. Backup: ${await this.keepSafetyCopy(backup, 'before restore')}.`);
			}
			// An unkept copy that cannot be removed is published instead; the restore itself succeeded.
			if (!keepBackup) return this.dropSafetyCopy(backup);
			return this.keepSafetyCopy(backup, 'before restore');
		}));
	}

	/** Publishes a safety copy under a disclosed label; an unpublishable copy keeps its pending path. */
	private async keepSafetyCopy(capture: PreparedCapture, label: string): Promise<string> {
		try {
			if (label !== capture.manifest.label) {
				capture.manifest = { ...capture.manifest, label };
				await capture.pending.stage(capture.manifest);
			}
			const published = await capture.pending.publish(async () => {});
			return published.path;
		} catch (error) {
			console.error(`[Saga] The safety copy remains unpublished at ${capture.pending.path}`, error);
			return capture.pending.path;
		}
	}

	/** Discards an unkept safety copy; when that fails it is published instead, and its path returned. */
	private async dropSafetyCopy(capture: PreparedCapture): Promise<string | null> {
		try { await capture.pending.discard(); return null; }
		catch (error) {
			console.error(`[Saga] The temporary restore copy could not be removed: ${capture.pending.path}`, error);
			return this.keepSafetyCopy(capture, 'before restore (kept: cleanup failed)');
		}
	}

	private vaultNode(source: TAbstractFile): RestoreNode {
		if (source instanceof TFile) return { kind: 'file', name: source.name, read: () => this.app.vault.readBinary(source) };
		if (!(source instanceof TFolder)) throw new Error('Unsupported snapshot item.');
		return { kind: 'folder', name: source.name, children: async () => [...source.children].map(child => this.vaultNode(child)) };
	}

	/** A package payload as a replacement tree; each file read is digest-checked by `read`. */
	private packageNode(pkg: { manifest?: SnapshotManifestV1 }, read: (relative: string) => Promise<ArrayBuffer>): RestoreNode {
		const manifest = pkg.manifest;
		if (!manifest) throw new Error('This snapshot is unavailable.');
		const children = new Map<string, string[]>();
		for (const entry of manifest.entries) {
			if (!entry.path) continue;
			const parent = entry.path.includes('/') ? entry.path.slice(0, entry.path.lastIndexOf('/')) : '';
			children.set(parent, [...children.get(parent) ?? [], entry.path]);
		}
		const kinds = new Map(manifest.entries.map(entry => [entry.path, entry.kind]));
		const node = (relative: string): RestoreNode => {
			const name = relative ? relative.slice(relative.lastIndexOf('/') + 1) : manifest.payload.name;
			return kinds.get(relative) === 'file' ? { kind: 'file', name, read: () => read(relative) }
				: { kind: 'folder', name, children: async () => (children.get(relative) ?? []).map(node) };
		};
		return node('');
	}

	// ── Replacement ──────────────────────────────────────────────────────────────────────────────────────

	private async replaceTree(source: RestoreNode, destination: string, excludedPaths: string[], rollback = false): Promise<void> {
		if (!rollback) this.assertActive();
		if (excludedPaths.some(path => containsPath(path, destination))) throw new Error('Restoring over an operational folder is not allowed.');
		let existing = cleanVaultPath(destination) ? this.app.vault.getAbstractFileByPath(destination) : this.app.vault.getRoot();
		if (source.kind === 'file') {
			const bytes = await source.read();
			if (existing instanceof TFolder) { await trashVaultEntry(this.app, existing); existing = null; }
			let restored: TFile;
			if (existing instanceof TFile) {
				await this.app.vault.modifyBinary(existing, bytes);
				restored = existing;
			} else restored = await this.app.vault.createBinary(destination, bytes);
			await this.refreshNativeFile(restored, bytes);
			return;
		}
		if (existing instanceof TFile) { await trashVaultEntry(this.app, existing); existing = null; }
		const folder = existing instanceof TFolder ? existing : await this.app.vault.createFolder(destination);
		const children = await source.children();
		const names = new Set(children.map(child => child.name));
		for (const child of [...folder.children]) {
			if (!excludedPaths.some(path => containsPath(path, child.path)) && !names.has(child.name)) await trashVaultEntry(this.app, child);
		}
		const prefix = cleanVaultPath(destination);
		for (const child of children) await this.replaceTree(child, prefix ? `${prefix}/${child.name}` : child.name, excludedPaths, rollback);
	}

	private resolveLocation(location: SnapshotScope): { targetFolder: string; storage: string; sharedStorage: string } {
		if (location.issue) throw new Error(location.issue);
		return {
			targetFolder: location.manuscriptRoot,
			storage: snapshotFolderPath(location.manuscriptRoot, location.folderName),
			sharedStorage: snapshotFolderPath(location.manuscriptRoot),
		};
	}
	private async refreshNativeFile(file: TFile, bytes: ArrayBuffer): Promise<void> {
		if (file.extension !== 'md') return;
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || view.file?.path !== file.path) continue;
			if (view.file !== file) { await leaf.openFile(file, { active: false }); continue; }
			// Pending native autosaves must read restored content, not the pre-restore editor buffer.
			const text = new TextDecoder().decode(bytes);
			view.setViewData(text, false);
			view.data = text;
		}
	}
}
