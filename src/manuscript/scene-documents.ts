import { Notice } from 'obsidian';
import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { splitFrontmatter } from '../analysis/analysis-cache';
import { containsPath } from '../snapshots/snapshot-paths';
import { requestWindowFrame } from '../shared/window-frame';

export const SCENE_LOAD_CONCURRENCY = 8;
/** The source of an edit other editors of the same scene receive; only explicit snapshot recovery is marked. */
export type SceneEditOrigin = 'recovery';

interface SceneReadTask {
	file: TFile;
	resolve: (raw: string) => void;
	reject: (error: unknown) => void;
}

/** Shared per-file save queue survives editor replacement and flushes on release. */
export class SceneDocuments {
	private sessions = new Map<TFile, SceneDocument>();
	private loading = new Map<TFile, Promise<SceneDocument>>();
	private closed = false;
	private locks = new Set<string>();
	private activeReads = 0;
	private readQueue: SceneReadTask[] = [];
	private loadConsumers = new Map<TFile, number>();
	private pumpScheduled = false;
	private cancelPump: (() => void) | undefined;
	constructor(private app: App) {}

	get(file: TFile): SceneDocument | undefined { return this.sessions.get(file); }
	isLoading(file: TFile): boolean { return this.loading.has(file); }
	/** Settles when a scene being loaded has opened or failed; export reads after it rather than around it. */
	whenLoaded(file: TFile): Promise<void> {
		const pending = this.loading.get(file);
		return pending ? pending.then(() => undefined, () => undefined) : Promise.resolve();
	}

	async open(file: TFile, signal?: AbortSignal): Promise<SceneDocument> {
		if (this.closed) throw new Error('Manuscript document manager is closed');
		if (signal?.aborted) throw this.cancelledError();
		const existing = this.sessions.get(file);
		if (existing) return existing;
		let pending = this.loading.get(file);
		if (!pending) {
			const load: Promise<SceneDocument> = this.read(file).then(raw => {
				if (this.closed) throw this.cancelledError();
				const document: SceneDocument = new SceneDocument(this.app, file, raw, () => this.sessions.delete(document.currentFile), () => this.isLocked(document.currentFile.path));
				this.sessions.set(file, document);
				return document;
			}).finally(() => { if (this.loading.get(file) === load) this.loading.delete(file); });
			pending = load;
			this.loading.set(file, pending);
		}
		this.loadConsumers.set(file, (this.loadConsumers.get(file) ?? 0) + 1);
		try {
			return await this.waitForLoad(file, pending, signal);
		} finally {
			const remaining = (this.loadConsumers.get(file) ?? 1) - 1;
			if (remaining > 0) this.loadConsumers.set(file, remaining);
			else {
				this.loadConsumers.delete(file);
				if (this.loading.has(file)) this.cancelQueuedRead(file);
			}
		}
	}

	private waitForLoad(file: TFile, pending: Promise<SceneDocument>, signal?: AbortSignal): Promise<SceneDocument> {
		if (!signal) return pending;
		return new Promise((resolve, reject) => {
			// Vault reads cannot be aborted, so active reads finish and are released by
			// the destroyed editor. Reads that have not started can be removed safely.
			const aborted = () => {
				if (this.readQueue.some(task => task.file === file)) reject(this.cancelledError());
			};
			signal.addEventListener('abort', aborted, { once: true });
			void pending.then(resolve, reject).finally(() => signal.removeEventListener('abort', aborted));
		});
	}

	private cancelledError(): Error {
		const error = new Error('Manuscript scene load was cancelled');
		error.name = 'AbortError';
		return error;
	}

	private cancelQueuedRead(file: TFile): void {
		const index = this.readQueue.findIndex(task => task.file === file);
		if (index < 0) return;
		const [task] = this.readQueue.splice(index, 1);
		// Forget the cancelled load at once: an editor opening the scene before its rejection settles (a view
		// closing while another opens, as a split or window move does) starts a fresh read instead of joining
		// the cancelled one, which it would take for its own teardown and never load.
		this.loading.delete(file);
		task?.reject(this.cancelledError());
	}

	private read(file: TFile): Promise<string> {
		return new Promise((resolve, reject) => {
			this.readQueue.push({ file, resolve, reject });
			this.pumpReads();
		});
	}

	private pumpReads(): void {
		while (!this.closed && this.activeReads < SCENE_LOAD_CONCURRENCY) {
			const task = this.readQueue.shift();
			if (!task) return;
			this.activeReads++;
			void this.app.vault.read(task.file).then(task.resolve, task.reject).finally(() => {
				this.activeReads--;
				if (this.readQueue.length) this.schedulePump();
			});
		}
	}

	private schedulePump(): void {
		if (this.closed || this.pumpScheduled) return;
		this.pumpScheduled = true;
		// The writer's window, so a stack in a pop-out keeps loading while the main window is minimized.
		this.cancelPump = requestWindowFrame(() => {
			this.pumpScheduled = false;
			this.cancelPump = undefined;
			this.pumpReads();
		});
	}

	modified(file: TFile): void {
		const session = this.sessions.get(file);
		if (session) void session.reload();
		else if (this.loading.has(file)) {
			void this.loading.get(file)?.then(document => document.reload()).catch(error => {
				if (!this.closed) console.error('Saga: could not synchronize scene', error);
			});
		}
	}
	isLocked(path: string): boolean { return [...this.locks].some(root => containsPath(root, path)); }
	lock(paths: string[]): () => void {
		for (const path of paths) this.locks.add(path);
		return () => { for (const path of paths) this.locks.delete(path); };
	}
	async flushWithin(path: string): Promise<void> {
		for (const [file, loading] of this.loading) if (containsPath(path, file.path)) await loading;
		for (const [file, session] of this.sessions) {
			if (!containsPath(path, file.path)) continue;
			await session.flush();
			if (session.hasUnsavedChanges) throw new Error(`Could not save ${file.path}; the snapshot operation was cancelled.`);
		}
	}
	/**
	 * `flushWithin` for snapshot capture: also refuses when a save ended in conflict recovery (the session text was
	 * replaced by the external version and the draft went to a recovery note), so that version is never captured
	 * silently as the intended draft. Sessions are locked, so their text cannot change otherwise.
	 */
	async flushVerifiedWithin(path: string): Promise<void> {
		for (const [file, loading] of this.loading) if (containsPath(path, file.path)) await loading;
		for (const [file, session] of [...this.sessions]) {
			if (!containsPath(path, file.path)) continue;
			const before = session.text;
			await session.flush();
			if (session.hasUnsavedChanges) throw new Error(`Could not save ${file.path}; the snapshot operation was cancelled.`);
			if (session.text !== before) throw new Error(`${file.path} changed outside the manuscript while saving; your text was kept in a recovered note. Review it, then try again.`);
		}
	}
	async reloadWithin(path: string): Promise<void> {
		for (const [file, session] of [...this.sessions]) {
			if (!containsPath(path, file.path)) continue;
			const current = this.app.vault.getAbstractFileByPath(file.path);
			if (!(current instanceof TFile)) continue;
			if (current !== file) {
				this.sessions.delete(file);
				session.rebind(current);
				this.sessions.set(current, session);
			}
			await session.reload();
		}
	}
	dispose(): void {
		this.closed = true;
		this.cancelPump?.();
		this.cancelPump = undefined;
		this.pumpScheduled = false;
		const error = this.cancelledError();
		for (const task of this.readQueue.splice(0)) task.reject(error);
		for (const session of this.sessions.values()) session.close();
		this.sessions.clear();
		this.loading.clear();
		this.loadConsumers.clear();
		this.locks.clear();
	}
}

export class SceneDocument {
	text: string;
	private base: string;
	private revision = 0;
	private readRevision = 0;
	private timer: number | undefined;
	private saving: Promise<void> | undefined;
	private reloadPending = false;
	private listeners = new Set<(text: string, origin?: SceneEditOrigin) => void>();
	private closed = false;
	private pendingFrontmatter: { base: string; text: string } | undefined;

	constructor(private app: App, private file: TFile, raw: string, private release: () => void, private locked: () => boolean = () => false) {
		this.text = this.base = splitFrontmatter(raw).body;
	}
	get hasUnsavedChanges(): boolean { return this.text !== this.base || !!this.pendingFrontmatter; }
	get currentFile(): TFile { return this.file; }
	get version(): number { return this.revision; }
	/** Full-document snapshots reuse the session body, never a second manuscript buffer. */
	fullContent(raw: string): string {
		const parts = splitFrontmatter(raw);
		if (parts.body !== this.base && parts.body !== this.text) throw new Error('The stored scene changed; wait for synchronization.');
		if (this.pendingFrontmatter && parts.frontmatter !== this.pendingFrontmatter.base && parts.frontmatter !== this.pendingFrontmatter.text)
			throw new Error('The scene frontmatter changed concurrently.');
		return (this.pendingFrontmatter?.text ?? parts.frontmatter) + this.text;
	}
	/** Commit accepted edits through the existing session/save/recovery path. */
	async editFullDocument(raw: string, expected: string, revision: number, content: string,
		applyBody: (body: string) => void, canProceed: () => boolean): Promise<void> {
		if (this.saving) await this.saving;
		const stored = await this.app.vault.read(this.file);
		if (this.closed || this.locked() || !canProceed() || this.revision !== revision || stored !== raw || this.fullContent(stored) !== expected)
			throw new Error('The scene snapshot is stale.');
		const before = splitFrontmatter(expected), after = splitFrontmatter(content);
		if (after.body !== before.body) applyBody(after.body);
		if (this.text.replace(/\r\n?/gu, '\n') !== after.body.replace(/\r\n?/gu, '\n')) throw new Error('The mounted scene did not accept the edit.');
		if (after.frontmatter !== before.frontmatter) {
			this.pendingFrontmatter = { base: splitFrontmatter(stored).frontmatter, text: after.frontmatter };
			this.revision++;
		}
		await this.flush();
		if (this.hasUnsavedChanges) throw new Error('The scene edit remains unsaved.');
		const saved = splitFrontmatter(this.fullContent(await this.app.vault.read(this.file)));
		if (saved.frontmatter !== after.frontmatter || saved.body.replace(/\r\n?/gu, '\n') !== after.body.replace(/\r\n?/gu, '\n'))
			throw new Error('The scene changed or was recovered while saving the link edit.');
	}
	rebind(file: TFile): void { this.file = file; this.readRevision++; }

	/** `origin` is set only for an explicit snapshot recovery (or its undo/redo), so mirrors keep it out of their own history. */
	subscribe(listener: (text: string, origin?: SceneEditOrigin) => void): () => void {
		this.listeners.add(listener);
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) {
				void this.flush().then(() => {
					if (!this.listeners.size && !this.hasUnsavedChanges) this.release();
				});
			}
		};
	}

	edit(text: string, origin?: SceneEditOrigin): void {
		if (this.closed || this.locked() || this.text === text) return;
		this.text = text;
		this.revision++;
		this.emit(origin);
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => { void this.flush(); }, 300);
	}
	private emit(origin?: SceneEditOrigin): void { for (const listener of this.listeners) listener(this.text, origin); }

	async reload(): Promise<void> {
		if (this.closed) return;
		if (this.saving || this.hasUnsavedChanges) { this.reloadPending = true; return; }
		this.reloadPending = false;
		const revision = this.revision;
		const readRevision = ++this.readRevision;
		try {
			const raw = await this.app.vault.read(this.file);
			if (this.closed || this.saving || revision !== this.revision || readRevision !== this.readRevision) return;
			const body = splitFrontmatter(raw).body;
			if (this.text !== body) {
				this.text = this.base = body;
				this.revision++;
				this.emit();
			}
		} catch (error) { console.error('Saga: could not reload scene', error); }
	}

	flush(): Promise<void> {
		window.clearTimeout(this.timer);
		if (this.saving) return this.saving;
		this.saving = this.savePending().finally(() => {
			this.saving = undefined;
			if (!this.hasUnsavedChanges) {
				window.clearTimeout(this.timer);
				if (this.reloadPending) void this.reload();
			}
		});
		return this.saving;
	}
	private async savePending(): Promise<void> {
		try {
			while (this.hasUnsavedChanges) {
				const text = this.text;
				const revision = this.revision;
				const pendingFrontmatter = this.pendingFrontmatter;
				let conflictingBody: string | undefined;
				await this.app.vault.process(this.file, raw => {
					const { frontmatter, body } = splitFrontmatter(raw);
					if ((body !== this.base && body !== text) || (pendingFrontmatter && frontmatter !== pendingFrontmatter.base && frontmatter !== pendingFrontmatter.text)) {
						conflictingBody = body;
						return raw;
					}
					return (pendingFrontmatter?.text ?? frontmatter) + text;
				});
				if (conflictingBody !== undefined) {
					// Never overwrite either version when another writer changed the scene.
					const parent = this.file.parent?.path;
					const prefix = parent && parent !== '/' ? parent + '/' : '';
					let recoveryPath = `${prefix}${this.file.basename} (recovered ${Date.now()}).md`;
                    let suffix = 1;
                    while (this.app.vault.getAbstractFileByPath(recoveryPath)) {
                        recoveryPath = `${prefix}${this.file.basename} (recovered ${Date.now()}-${suffix++}).md`;
                    }
                    const recovery = await this.app.vault.create(recoveryPath, (pendingFrontmatter?.text ?? '') + text);
                    let recoveredRevision = revision;
                    // Typing during recovery must also go to the recovery file, never over the external version.
                    while (recoveredRevision !== this.revision) {
                        recoveredRevision = this.revision;
                        await this.app.vault.modify(recovery, (this.pendingFrontmatter?.text ?? '') + this.text);
                    }
					new Notice(`Scene changed outside the manuscript. Your edits were preserved in ${recoveryPath}`);
					this.base = conflictingBody;
					this.text = conflictingBody;
					this.pendingFrontmatter = undefined;
                    this.revision++;
                    this.emit();
				} else {
					this.base = text;
					if (this.pendingFrontmatter === pendingFrontmatter) this.pendingFrontmatter = undefined;
				}
			}
		} catch (error) {
			console.error('Saga: could not save scene', error);
			new Notice(`Could not save ${this.file.path}. Unsaved text is retained in the manuscript session.`);
		}
	}
	close(): void {
		this.closed = true;
		this.listeners.clear();
		void this.flush();
	}
}
