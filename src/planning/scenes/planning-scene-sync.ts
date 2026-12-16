import { Notice, TFile, TFolder, type App } from 'obsidian';
import { configuredPathContains, operationalParentPath } from '../../core/projects';
import { binderCoreTitle } from '../../binder/binder-items';
import { StaleLinkSnapshotError, type LoreLinkDocuments } from '../../lore/linking/lore-link-documents';
import { PlanningCanvasFile } from '../canvas/planning-canvas-file';
import type { PlanningGeometryChange } from '../canvas/planning-layout';
import { readSagaCanvasMetadata, SAGA_SCENE_SUMMARY_PROPERTY, type PlanningCanvasAdapter, type PlanningCanvasObject,
	 type PlanningCanvasScope, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { buildSceneIdEdit, inspectSceneId, newSceneId, validSceneId, SAGA_SCENE_ID_PROPERTY } from './planning-scene-identity';
import { createOrderedScene } from './planning-scene-files';
import { moveSceneToProjectTrash, type ProjectTrashFolder } from './planning-scene-files';
import { actFolder, chapterFolder, validChapterFolderPath } from '../planning-model';
import { actFolderOf, actOutlineStep, bookLayoutStep, chapterActStep, chapterCreationStep, chapterFolderTitle, chapterSyncStep, newScenePlacement, sceneChapterFolder,
	type ChapterSyncStep, type NewActGroup } from './planning-chapter-sync';
import { PLANNING_COLORS } from '../canvas/planning-colors';

type Scene = { path: string; id: string };
export function hasChapterSubfolder(folder: TFolder, manuscriptRoot: string): boolean {
	return folder.children.some(child => child instanceof TFolder && validChapterFolderPath(manuscriptRoot, child.path));
}
/**
 * Native Canvas rewrites file-card paths on disk about 500 ms after the last rename (a debounced `vault.process`),
 * and an open view then reloads that data, discarding unsaved geometry. Moved cards are placed after this settles.
 */
const CHAPTER_SETTLE_MS = 1200;
/** What one Chapter reconciliation run changed on the Canvas. */
/**
 * Groups created, scene cards moved into their Chapters, Act groups added and whole Chapters moved to their Act; `problems`,
 * only when there are any, counts what the run reported as a notice.
 */
export type ChapterReconcileResult = { created: number; moved: number; acts: number; chapters: number; problems?: number };

/** The live Canvas view stopped exposing its data (leaf navigated away, view unloading) during reconciliation. */
class LiveCanvasClosed extends Error {}

/** Counts mutations so derived per-scene state (Plotline membership) knows when the tracked set changed. */
class TrackedScenes extends Map<string, string> {
	version = 0;
	override set(path: string, id: string): this { if (super.get(path) !== id) this.version++; return super.set(path, id); }
	override delete(path: string): boolean { const deleted = super.delete(path); if (deleted) this.version++; return deleted; }
	override clear(): void { if (this.size) this.version++; super.clear(); }
}

/** One active-project index. Initial traversal runs once; later vault/Canvas events are targeted. */
export class PlanningSceneSync {
	private scope: PlanningCanvasScope | null = null;
	private generation = 0;
	private scenes = new TrackedScenes();
	private preferredIds = new Map<string, string>();
	private preferredChapterByPath = new Map<string, string>();
	private preferredOriginByPath = new Map<string, { x: number; y: number }>();
	private pendingPresentation = new Set<string>();
	private queue: Promise<void> = Promise.resolve();
	private initialized = false;
	private adopting = false;
	private pendingCanvas = false;
	private importBatch: { projectId: string; paths: ReadonlySet<string> } | null = null;
	private issues = new Map<string, string>();
	/** Scenes whose file appeared or moved (or whose card was created) since the last Chapter pass. */
	private chapterDirty = new Set<string>();
	/** Folders whose parent changed, waiting for the settle timer, then for the Chapter pass (Chapters follow their Act). */
	private readonly chapterFolderSettling = new Set<string>();
	private readonly chapterFolderDirty = new Set<string>();
	private chapterTally: ChapterReconcileResult | null = null;
	/** Keys reported during an explicit reconciliation: each is announced again in that run, even when unchanged. */
	private reportedThisRun: Set<string> | null = null;
	/** Moved scenes waiting for the native rename link update before their cards are placed. */
	private chapterSettling = new Set<string>();
	private chapterSettleTimer: number | null = null;
	/** Chapter `folderPath` migrations to re-run once the native rename update settled (it can revert them). */
	private chapterSettleTasks: (() => Promise<void>)[] = [];
	private liveChapterChange = false;
	private chapterSettleWaiters: (() => void)[] = [];
	constructor(private app: App, private documents: LoreLinkDocuments,
		private adapter: () => PlanningCanvasAdapter | undefined,
		private onSettled: () => void = () => {},
		private mirror: (source: PlanningCanvasSnapshot, origin: PlanningCanvasAdapter, contentNodeIds?: readonly string[]) => void = () => {},
		private removeMirrors: (id: string, origin: PlanningCanvasAdapter, demote: boolean) => void = () => {}) {}

	get isAdopting(): boolean { return this.adopting; }
	shouldPresentPending(path: string): boolean { return this.adopting || this.pendingPresentation.has(path); }
	owns(path: string, id: string): boolean { return this.scenes.get(path) === id; }
	get problems(): readonly string[] { return [...this.issues].map(([path, message]) => `${path}: ${message}`); }
	whenIdle(): Promise<void> { return this.queue; }
	/** Manuscript scenes currently indexed for the active project. */
	scenePaths(): string[] { return [...this.scenes.keys()]; }
	get sceneVersion(): number { return this.scenes.version; }
	/** Keep rename events behind the complete Canvas → file transaction. */
	runFileOperation(task: () => Promise<void>): Promise<void> {
		const operation = this.queue.then(task);
		this.queue = operation.then(() => {}, () => {});
		return operation;
	}
	configure(scope: PlanningCanvasScope | null): void {
		const before = this.scope;
		if (JSON.stringify(before) === JSON.stringify(scope)) return;
		this.scope = scope; this.generation++; this.scenes.clear(); this.preferredIds.clear(); this.preferredChapterByPath.clear();
		this.preferredOriginByPath.clear();
		this.pendingPresentation.clear(); this.issues.clear(); this.clearChapterWork();
		this.initialized = false; this.adopting = !!scope; this.pendingCanvas = false;
		if (scope) this.enqueue(async () => this.initialize(scope, this.generation));
	}
	changed(file: TFile): void {
		const scope = this.scope;
		if (!scope || !this.eligible(file.path, scope)) return;
		if (this.importBatch?.projectId === scope.projectId && this.importBatch.paths.has(file.path)) return;
		// A new manuscript file (not an edit of a tracked one) is placed in its folder's Chapter group.
		if (this.initialized && !this.scenes.has(file.path)) this.chapterDirty.add(file.path);
		const generation = this.generation;
		this.enqueue(async () => {
			if (this.current(scope, generation)) {
				await this.inspect(file, scope, generation);
				if (this.initialized) await this.reconcile(scope, generation);
			}
		});
	}
	/** Index the whole imported set before classifying any native card. Ordinary unrelated edits still run. */
	beginImport(projectId: string, paths: ReadonlySet<string>): () => Promise<void> {
		if (this.importBatch) throw new Error('A manuscript import is already running.');
		const batch = { projectId, paths };
		this.importBatch = batch;
		return () => this.runFileOperation(async () => {
			try {
				const scope = this.scope, generation = this.generation;
				if (scope?.projectId !== projectId || !this.initialized) throw new Error('The registered Planning Canvas is unavailable.');
				for (const path of paths) {
					if (!this.current(scope, generation)) throw new Error('The Planning project changed.');
					const file = this.app.vault.getAbstractFileByPath(path);
					if (file instanceof TFile) {
						await this.inspect(file, scope, generation);
						this.chapterDirty.add(path);
					}
				}
				await this.reconcile(scope, generation);
				if (!this.current(scope, generation)) throw new Error('The Planning project changed.');
			} finally { if (this.importBatch === batch) this.importBatch = null; }
		});
	}
	/** Metadata can arrive after a File Explorer copy's create event. Check only mismatches. */
	metadataChanged(file: TFile): void {
		const scope = this.scope;
		if (!scope || !this.eligible(file.path, scope)) return;
		const cached = this.app.metadataCache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_ID_PROPERTY] as unknown;
		if (this.scenes.get(file.path) !== cached) this.changed(file);
	}
	renamed(oldPath: string, path: string, beforeReconcile: () => Promise<void> = async () => {}): void {
		const scope = this.scope;
		if (!scope) return;
		// The configured-root migration commits asynchronously in main.ts. Do not
		// demote every card against the old root while that transaction is pending.
		if (configuredPathContains(oldPath, scope.manuscriptRoot)
			|| configuredPathContains(oldPath, scope.planningRoot)
			|| configuredPathContains(oldPath, scope.canvasPath)) {
			this.scope = null; this.generation++; this.initialized = false;
			this.scenes.clear(); this.preferredIds.clear(); this.preferredChapterByPath.clear();
			this.preferredOriginByPath.clear(); this.pendingPresentation.clear(); this.clearChapterWork();
			this.enqueue(beforeReconcile);
			return;
		}
		for (const [previous, id] of [...this.scenes]) if (configuredPathContains(oldPath, previous)) {
			this.scenes.delete(previous);
			this.preferredChapterByPath.delete(previous); this.preferredOriginByPath.delete(previous);
			const next = `${path}${previous.slice(oldPath.length)}`;
			if (this.eligible(next, scope)) this.scenes.set(next, id);
		}
		const generation = this.generation;
		this.enqueue(async () => {
			if (!this.current(scope, generation)) return;
			await beforeReconcile();
			const files: TFile[] = [];
			const visit = (item: TFile | TFolder): void => {
				if (!configuredPathContains(scope.manuscriptRoot, item.path)
					|| configuredPathContains(operationalParentPath(scope.manuscriptRoot, 'Trash'), item.path)
					|| configuredPathContains(operationalParentPath(scope.manuscriptRoot, 'Snapshots'), item.path)) return;
				if (item instanceof TFolder) for (const child of item.children) {
					if (child instanceof TFile || child instanceof TFolder) visit(child);
				}
				else if (this.eligible(item.path, scope)) files.push(item);
			};
			const item = this.app.vault.getAbstractFileByPath(path);
			if (item instanceof TFile || item instanceof TFolder) visit(item);
			// A folder with a new parent may take its Chapters to another Act once the move settled.
			if (item instanceof TFolder && oldPath.slice(0, Math.max(0, oldPath.lastIndexOf('/'))) !== path.slice(0, Math.max(0, path.lastIndexOf('/'))))
				this.chapterFolderSettling.add(path);
			// Complete the subtree index before reconciliation can classify any card as stale.
			for (const file of files) { if (!this.current(scope, generation)) return; await this.inspect(file, scope, generation); }
			// Moved scenes follow their folder into the matching Chapter group once the native link update settled.
			// The Chapter migration is repeated first: a native reload may have reverted it, and a stale
			// folderPath would otherwise look like a folder without a Chapter and get a second group.
			const manuscript = configuredPathContains(scope.manuscriptRoot, path) || configuredPathContains(scope.manuscriptRoot, oldPath);
			this.settleChapterPlacement(files.map(file => file.path).filter(path => this.scenes.has(path)), scope, generation,
				manuscript ? beforeReconcile : undefined);
			if (this.initialized && this.current(scope, generation)) await this.reconcile(scope, generation);
		});
	}
	deleted(path: string): void {
		const scope = this.scope;
		if (scope && (configuredPathContains(path, scope.manuscriptRoot)
			|| configuredPathContains(path, scope.planningRoot)
			|| configuredPathContains(path, scope.canvasPath))) {
			this.scope = null; this.generation++; this.initialized = false;
			this.scenes.clear(); this.preferredIds.clear(); this.pendingPresentation.clear(); this.clearChapterWork();
			return;
		}
		for (const previous of [...this.scenes.keys()]) if (configuredPathContains(path, previous)) this.scenes.delete(previous);
		this.canvasChanged();
	}
	canvasChanged(): void {
		if (!this.initialized || this.pendingCanvas || !this.scope) return;
		this.pendingCanvas = true;
		const scope = this.scope, generation = this.generation;
		this.enqueue(async () => {
			this.pendingCanvas = false;
			if (this.current(scope, generation)) await this.reconcile(scope, generation);
		});
	}
	/**
	 * Manual, idempotent Chapter reconciliation of every tracked scene: each folder that directly holds scenes
	 * gets one connected Chapter group containing their cards. Runs in the scene-sync queue.
	 */
	async reconcileChapters(): Promise<ChapterReconcileResult> {
		const scope = this.scope;
		if (!scope) throw new Error('Choose an active Planning project first.');
		const generation = this.generation, result: ChapterReconcileResult = { created: 0, moved: 0, acts: 0, chapters: 0 };
		await this.runFileOperation(async () => {
			if (!this.current(scope, generation) || !this.initialized) throw new Error('Planning is still loading; try again in a moment.');
			for (const path of this.scenes.keys()) this.chapterDirty.add(path);
			this.chapterTally = result; this.reportedThisRun = new Set();
			try { await this.reconcile(scope, generation); }
			finally {
				if (this.reportedThisRun.size) result.problems = this.reportedThisRun.size;
				this.chapterTally = null; this.reportedThisRun = null;
			}
		});
		return result;
	}
	async addScene(title: string, folderPath?: string, chapterId?: string, origin?: { x: number; y: number }): Promise<TFile> {
		const scope = this.scope;
		if (!scope || !title.trim()) throw new Error('Choose a scene title in an active Planning project.');
		const destination = folderPath ?? scope.manuscriptRoot;
		if (!configuredPathContains(scope.manuscriptRoot, destination)) throw new Error('The chapter folder is outside this manuscript.');
		const id = newSceneId();
		const content = `---\n${SAGA_SCENE_ID_PROPERTY}: ${id}\n${SAGA_SCENE_SUMMARY_PROPERTY}: ""\n---\n`;
		let plannedPath: string | undefined;
		let file: TFile;
		try {
			file = await createOrderedScene(this.app, destination, title, content, path => {
				plannedPath = path;
				if (chapterId) this.preferredChapterByPath.set(path, chapterId);
				if (origin) this.preferredOriginByPath.set(path, { ...origin });
			});
		} catch (error) {
			if (plannedPath) { this.preferredChapterByPath.delete(plannedPath); this.preferredOriginByPath.delete(plannedPath); }
			throw error;
		}
		this.changed(file);
		return file;
	}
	async deleteCard(nodeId: string, path: string, trashFolder: ProjectTrashFolder): Promise<void> {
		// A metadata save and the vault rename both emit reconciliation events. Keep
		// the pending marker until the Trash move and native node removal finish.
		const operation = this.queue.then(() => this.deleteCardNow(nodeId, path, trashFolder));
		this.queue = operation.then(() => {}, () => {});
		return operation;
	}
	private async deleteCardNow(nodeId: string, path: string, trashFolder: ProjectTrashFolder): Promise<void> {
		const scope = this.scope, live = this.adapter();
		if (!scope || !live) throw new Error('The Planning Canvas is no longer open.');
		const node = live.snapshot()?.nodes.find(item => item.id === nodeId);
		const marker = node && readSagaCanvasMetadata(node.data);
		const file = this.app.vault.getAbstractFileByPath(path);
		if (marker?.kind !== 'scene' || node?.filePath !== path || !(file instanceof TFile)
			|| !this.eligible(path, scope) || this.scenes.get(path) !== marker.sceneId)
			throw new Error('The managed scene changed; review it before deleting.');
		if (!live.writeSagaMetadata(nodeId, { kind: 'scene', sceneId: marker.sceneId, pendingDelete: true }))
			throw new Error('Could not record the pending scene deletion.');
		try { await moveSceneToProjectTrash(this.app, file, trashFolder); }
		catch (error) {
			live.reassignSceneCard(nodeId, file, marker.sceneId);
			throw error;
		}
		this.scenes.delete(path);
		if (live.snapshot()?.nodes.some(item => item.id === nodeId) && !live.removeSceneCard(nodeId)) {
			this.issue(nodeId, 'Scene moved to Trash; the card will be removed on reconciliation.');
			this.canvasChanged();
		} else this.removeMirrors(nodeId, live, false);
	}

	/** Resolves once every queued task, including ones queued meanwhile, has run. */
	async idle(): Promise<void> {
		let current: Promise<void>;
		do { current = this.queue; await current; } while (current !== this.queue);
	}

	private enqueue(task: () => Promise<void>): void {
		this.queue = this.queue.then(task, task).catch(error => {
			this.issue('Planning synchronization', error instanceof Error ? error.message : String(error));
			console.error('Saga Planning synchronization:', error);
		});
	}
	private issue(key: string, message: string): void {
		const run = this.reportedThisRun;
		if (this.issues.get(key) === message && (!run || run.has(key))) return;
		this.issues.set(key, message); run?.add(key);
		new Notice(`Planning: ${message} (${key})`);
	}
	private current(scope: PlanningCanvasScope, generation: number): boolean {
		return this.scope === scope && this.generation === generation;
	}
	private eligible(path: string, scope: PlanningCanvasScope): boolean {
		return path.toLocaleLowerCase().endsWith('.md') && configuredPathContains(scope.manuscriptRoot, path)
			&& !configuredPathContains(operationalParentPath(scope.manuscriptRoot, 'Trash'), path)
			&& !configuredPathContains(operationalParentPath(scope.manuscriptRoot, 'Snapshots'), path);
	}
	/** The project's associated Trash folder (`<manuscript parent>/Trash/<project folder>`), or null; set by the service. */
	trashFolderOf: (projectId: string) => string | null = () => null;
	private projectTrashPath(path: string | undefined, scope: PlanningCanvasScope): boolean {
		const trash = this.trashFolderOf(scope.projectId);
		return !!path && !!trash && configuredPathContains(operationalParentPath(scope.manuscriptRoot, 'Trash'), trash)
			&& configuredPathContains(trash, path);
	}
	private async isTrashedSceneCard(node: PlanningCanvasObject, scope: PlanningCanvasScope): Promise<boolean> {
		const path = [node.linkedFilePath, node.filePath].find(candidate => this.projectTrashPath(candidate, scope));
		if (!path) return false;
		if (readSagaCanvasMetadata(node.data)?.kind === 'scene') return true;
		// Earlier native rename/save races may already have stripped the marker.
		// A stable scene ID on a note in this project's Trash identifies that card.
		const file = this.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return false;
		try { return inspectSceneId((await this.documents.snapshot(file)).content).kind === 'valid'; }
		catch (error) { this.issue(path, error instanceof Error ? error.message : String(error)); return false; }
	}
	private files(scope: PlanningCanvasScope): TFile[] {
		const root = scope.manuscriptRoot === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(scope.manuscriptRoot);
		if (!(root instanceof TFolder)) return [];
		const files: TFile[] = [];
		const visit = (folder: TFolder): void => { for (const child of folder.children) {
			if (child instanceof TFolder) visit(child);
			else if (child instanceof TFile && this.eligible(child.path, scope)) files.push(child);
		} };
		visit(root);
		return files.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
	}
	private async initialize(scope: PlanningCanvasScope, generation: number): Promise<void> {
		try {
			const canvas = this.adapter()?.snapshot() ?? await new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId).snapshot();
			const marked = canvas.nodes.map(node => ({ node, marker: readSagaCanvasMetadata(node.data) }))
				.filter(entry => entry.node.type === 'file' && entry.node.filePath && entry.marker?.kind === 'scene'
					&& validSceneId(entry.marker.sceneId) && this.eligible(entry.node.filePath, scope));
			for (const entry of marked) {
				const marker = entry.marker;
				if (marker?.kind === 'scene' && marked.filter(other => other.marker?.kind === 'scene'
					&& other.marker.sceneId === marker.sceneId).length === 1)
					this.preferredIds.set(entry.node.filePath!, marker.sceneId);
			}
			const files = this.files(scope).sort((a, b) => Number(this.preferredIds.has(b.path)) - Number(this.preferredIds.has(a.path))
				|| a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
			for (const file of files) {
				if (!this.current(scope, generation)) return;
				await this.inspect(file, scope, generation);
			}
			if (!this.current(scope, generation)) return;
			this.initialized = true;
			await this.reconcile(scope, generation);
		} finally { if (this.current(scope, generation)) { this.adopting = false; this.onSettled(); } }
	}
	private async inspect(file: TFile, scope: PlanningCanvasScope, generation: number): Promise<void> {
		if (!this.eligible(file.path, scope)) { this.scenes.delete(file.path); return; }
		try {
			let snapshot;
			try { snapshot = await this.documents.snapshot(file); }
			catch (error) {
				// The stacked manuscript may be loading this scene (a rescan after restructuring). A valid ID needs no
				// write, so the saved bytes suffice; anything that must be written waits for the document session.
				const stored = inspectSceneId(await this.app.vault.read(file));
				if (!(error instanceof StaleLinkSnapshotError) || stored.kind !== 'valid' || !stored.id
					|| [...this.scenes].some(([path, value]) => path !== file.path && value === stored.id)) throw error;
				if (!this.current(scope, generation)) return;
				this.scenes.set(file.path, stored.id);
				this.issues.delete(file.path);
				return;
			}
			const inspected = inspectSceneId(snapshot.content);
			if (inspected.kind === 'malformed') { this.scenes.delete(file.path); this.pendingPresentation.add(file.path);
				this.issue(file.path, inspected.message ?? 'Malformed scene ID.'); return; }
			let id = inspected.id;
			if (!id && this.preferredIds.has(file.path)) id = this.preferredIds.get(file.path);
			const owner = [...this.scenes].find(([path, value]) => path !== file.path && value === id)?.[0];
			if (!id || owner) {
				id = newSceneId();
			}
			if (inspected.id !== id) {
				const edit = buildSceneIdEdit(snapshot.content, id, inspected.kind === 'valid')!;
				await this.documents.applyMetadata(snapshot, edit.content, () => this.current(scope, generation));
			}
			if (!this.current(scope, generation)) return;
			this.scenes.set(file.path, id);
			this.issues.delete(file.path);
		} catch (error) {
			this.pendingPresentation.add(file.path);
			this.issue(file.path, error instanceof Error ? error.message : String(error));
		}
	}
	/** A view that disappears mid-run is retried once, immediately, against the closed file (bounded). */
	private async reconcile(scope: PlanningCanvasScope, generation: number): Promise<void> {
		try { await this.reconcileCanvas(scope, generation, false); }
		catch (error) {
			if (!(error instanceof LiveCanvasClosed)) throw error;
			if (this.current(scope, generation)) await this.reconcileCanvas(scope, generation, true);
		}
	}
	private async reconcileCanvas(scope: PlanningCanvasScope, generation: number, closedOnly: boolean): Promise<void> {
		if (!this.current(scope, generation)) return;
		// An adapter that can no longer read its view is not live; use the closed file instead.
		const candidate = closedOnly ? undefined : this.adapter();
		const live = candidate?.snapshot() ? candidate : undefined;
		const closed = live ? null : new PlanningCanvasFile(this.app, scope.canvasPath, scope.projectId);
		const read = async (): Promise<PlanningCanvasSnapshot> => {
			const next = live ? live.snapshot() : await closed!.snapshot();
			if (!next) throw new LiveCanvasClosed();
			return next;
		};
		let snapshot = await read();
		const updatedLabels: string[] = [];
		// Bring existing connections up to date on activation or explicit reconciliation, including empty Chapters.
		if (this.adopting || this.chapterTally) {
			for (const node of snapshot.nodes) {
				if (!this.current(scope, generation)) return;
				const path = chapterFolder(node, scope.manuscriptRoot) ?? actFolder(node, scope.manuscriptRoot);
				if (!path || !(this.app.vault.getAbstractFileByPath(path) instanceof TFolder)) continue;
				const chapterLabel = chapterFolderTitle(path);
				if (node.data.label === chapterLabel) continue;
				const marker = readSagaCanvasMetadata(node.data)!;
				const saved = live ? live.writeSagaMetadata(node.id, marker, undefined, chapterLabel)
					: await closed!.writeMarker(node.id, marker, chapterLabel);
				if (saved) updatedLabels.push(node.id);
				else this.issue(node.id, 'Could not update the group label from its connected folder.');
			}
		}
		const failedTrashRemoval = new Set<string>();
		for (const node of snapshot.nodes) {
			if (node.type !== 'file' || !await this.isTrashedSceneCard(node, scope)) continue;
			const success = live ? live.removeSceneCard(node.id) : await closed!.remove(node.id);
			if (!success) { failedTrashRemoval.add(node.id); this.issue(node.id, 'Scene card in Trash could not be removed.'); }
			else if (live) this.removeMirrors(node.id, live, false);
		}
		snapshot = await read();
		const scenes: Scene[] = [...this.scenes].map(([path, id]) => ({ path, id }))
			.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
		const byId = new Map(scenes.map(scene => [scene.id, scene]));
		const used = new Set<string>();
		const mark = async (node: PlanningCanvasObject, scene: Scene, pendingCopyOf?: string): Promise<boolean> => {
			const file = this.app.vault.getAbstractFileByPath(scene.path);
			if (!(file instanceof TFile)) return false;
			return live ? live.reassignSceneCard(node.id, file, scene.id)
				: !!await closed!.mark(node.id, scene.id, scene.path, pendingCopyOf);
		};
		// First use or an import on a Canvas without the book: the whole book in one pass; the loop then finds every card.
		if (await this.placeWholeBook(scope, generation, snapshot, scenes, live, closed)) snapshot = await read();
		for (const scene of scenes) {
			if (!this.current(scope, generation)) return;
			const candidates = snapshot.nodes.filter(node => {
				const marker = readSagaCanvasMetadata(node.data);
				return node.type === 'file' && !failedTrashRemoval.has(node.id)
					&& marker?.kind === 'scene' && marker.sceneId === scene.id;
			});
			const primary = candidates.find(node => node.filePath === scene.path)
				?? candidates.find(node => !scenes.some(other => other.id !== scene.id && other.path === node.filePath));
			if (primary) {
				const primaryMarker = readSagaCanvasMetadata(primary.data);
				if ((primary.filePath !== scene.path || (primaryMarker?.kind === 'scene' && primaryMarker.pendingDelete))
					&& !await mark(primary, scene)) this.issue(scene.path, 'Could not update the managed card file path.');
				else this.pendingPresentation.delete(scene.path);
				this.preferredChapterByPath.delete(scene.path); this.preferredOriginByPath.delete(scene.path);
				used.add(primary.id);
				continue;
			}
			const recoverable = snapshot.nodes.filter(node => {
				const marker = readSagaCanvasMetadata(node.data);
				return node.type === 'file' && !failedTrashRemoval.has(node.id)
					&& node.filePath === scene.path && marker?.kind === 'scene'
					&& !marker.pendingCopyOf && !marker.pendingDelete && !used.has(node.id);
			});
			if (recoverable.length === 1) {
				if (await mark(recoverable[0]!, scene)) { used.add(recoverable[0]!.id); this.pendingPresentation.delete(scene.path);
					this.preferredChapterByPath.delete(scene.path); this.preferredOriginByPath.delete(scene.path); }
				else { this.pendingPresentation.add(scene.path); this.issue(scene.path, 'Could not repair the existing scene card marker.'); }
				continue;
			}
			if (recoverable.length > 1) { this.pendingPresentation.add(scene.path);
				this.issue(scene.path, 'Several conflicting managed cards point to this scene; review the Canvas cards.');
				for (const node of recoverable) used.add(node.id);
				continue;
			}
			const unmarked = snapshot.nodes.filter(node => node.type === 'file' && !failedTrashRemoval.has(node.id)
				&& node.filePath === scene.path
				&& node.data.saga === undefined && !used.has(node.id)).sort((a, b) => a.id.localeCompare(b.id));
			if (unmarked.length) {
				if (await mark(unmarked[0]!, scene)) { used.add(unmarked[0]!.id); this.pendingPresentation.delete(scene.path);
					this.preferredChapterByPath.delete(scene.path); this.preferredOriginByPath.delete(scene.path); }
				else { this.pendingPresentation.add(scene.path); this.issue(scene.path, 'Could not adopt the existing native file card.'); }
				if (unmarked.length > 1) { this.pendingPresentation.add(scene.path);
					this.issue(scene.path, 'Several native file cards point to this scene; only one was adopted.'); }
				continue;
			}
			const file = this.app.vault.getAbstractFileByPath(scene.path);
			if (!(file instanceof TFile)) continue;
			if (snapshot.nodes.some(node => node.type === 'file' && node.filePath === scene.path && node.data.saga !== undefined)) {
				this.pendingPresentation.add(scene.path);
				this.issue(scene.path, 'A native file card has conflicting or malformed Saga metadata; review it before creating another card.');
				continue;
			}
			// A scene in a folder without a Chapter group gets the group first, so its card lands inside it.
			const folder = sceneChapterFolder(scope.manuscriptRoot, scene.path);
			if (folder && !this.hasChildFolder(folder, scope)
				&& !snapshot.nodes.some(node => chapterFolder(node, scope.manuscriptRoot) === folder)) {
				const step = chapterCreationStep(snapshot, scope.manuscriptRoot, folder);
				if (step.kind === 'issue') this.issue(scene.path, step.message);
				else if (!await this.applyChapterStep(step, live, closed)) this.issue(scene.path, `Could not add a Chapter group for ${folder}.`);
				snapshot = await read();
			}
			let placement: ReturnType<typeof newScenePlacement>;
			try {
				placement = newScenePlacement(snapshot, scene.path, scope.manuscriptRoot,
					this.preferredChapterByPath.get(scene.path), this.preferredOriginByPath.get(scene.path));
			} catch (error) { this.issue(scene.path, error instanceof Error ? error.message : String(error)); continue; }
			const { x, y } = placement;
			if (placement.changes.length) {
				const resized = live
					? live.applyGeometry(placement.changes)
					: await closed!.applyGeometry(placement.changes);
				if (!resized) { this.issue(scene.path, 'Could not make room in the connected Chapter.'); continue; }
				if (live) this.liveChapterChange = true;
			}
			const id = live ? live.createSceneCard(file, scene.id, x, y)
				: await closed!.create(scene.path, scene.id, x, y, PLANNING_COLORS.scene);
			if (!id) this.issue(scene.path, await this.undoGeometry(placement.changes, live, closed)
				? 'Could not create the managed card.' : 'Could not create the managed card, and the space made for it stays.');
			else { used.add(id); this.preferredChapterByPath.delete(scene.path); this.preferredOriginByPath.delete(scene.path);
				this.chapterDirty.add(scene.path);
				if (recoverable.length <= 1) this.pendingPresentation.delete(scene.path);
				snapshot = await read(); }
		}
		snapshot = await read();
		for (const node of snapshot.nodes) {
			const marker = readSagaCanvasMetadata(node.data);
			if (marker?.kind !== 'scene' || used.has(node.id) || failedTrashRemoval.has(node.id)) continue;
			const owner = byId.get(marker.sceneId);
			if (owner && node.filePath === owner.path && !marker.pendingDelete && !marker.pendingCopyOf) {
				await this.duplicateCard(node, owner, live, closed, scope, generation);
				continue;
			}
			if (marker.pendingDelete) {
				const success = live ? live.removeSceneCard(node.id) : await closed!.remove(node.id);
				if (!success) this.issue(node.id, 'Pending deleted card could not be removed.');
				else if (live) this.removeMirrors(node.id, live, false);
				continue;
			}
			if (marker.pendingCopyOf && byId.has(marker.pendingCopyOf)) {
				await this.recoverCopy(node, marker.sceneId, byId.get(marker.pendingCopyOf)!, live, closed, scope, generation);
				continue;
			}
			const success = live ? live.demoteSceneCard(node.id) : await closed!.demote(node.id);
			if (!success) this.issue(node.id, 'Stale managed card could not be demoted.');
			else if (live) this.removeMirrors(node.id, live, true);
		}
		if (!this.current(scope, generation)) return;
		await this.reconcileChapterPlacement(scope, generation, live, closed, read);
		if (!this.current(scope, generation)) return;
		if (closed && this.adapter()?.snapshot()) { this.canvasChanged(); return; }
		if (closed) try { await closed.commit(); }
		catch (error) { for (const scene of scenes) this.pendingPresentation.add(scene.path); throw error; }
		if (live) { const latest = live.snapshot(); if (latest) this.mirror(latest, live, updatedLabels); }
	}
	/** Only lowest-level folders get Chapter groups: an Act folder holding Chapter folders never does. */
	private hasChildFolder(path: string, scope: PlanningCanvasScope): boolean {
		const folder = this.app.vault.getAbstractFileByPath(path);
		return folder instanceof TFolder && hasChapterSubfolder(folder, scope.manuscriptRoot);
	}
	/**
	 * Resolves once no folder move is still settling and its queued work is done. A Chapter whose folder was just moved can
	 * look unconnected until then, so a caller about to create a Chapter group waits for this first.
	 */
	async chaptersSettled(): Promise<void> {
		while (this.chapterSettleTimer !== null) await new Promise<void>(resolve => { this.chapterSettleWaiters.push(resolve); });
		await this.queue;
	}
	private releaseChapterWaiters(): void { for (const resolve of this.chapterSettleWaiters.splice(0)) resolve(); }
	private clearChapterWork(): void {
		this.chapterDirty.clear(); this.chapterSettling.clear(); this.chapterSettleTasks = [];
		this.chapterFolderDirty.clear(); this.chapterFolderSettling.clear();
		if (this.chapterSettleTimer !== null) window.clearTimeout(this.chapterSettleTimer);
		this.chapterSettleTimer = null;
		this.releaseChapterWaiters();
	}
	/** Restarted by every move, like the Plotline rename settle timer; one reconcile places all settled cards. */
	private settleChapterPlacement(paths: readonly string[], scope: PlanningCanvasScope, generation: number,
		task?: () => Promise<void>): void {
		if (!paths.length && !task) return;
		for (const path of paths) this.chapterSettling.add(path);
		if (task) this.chapterSettleTasks.push(task);
		if (this.chapterSettleTimer !== null) window.clearTimeout(this.chapterSettleTimer);
		this.chapterSettleTimer = window.setTimeout(() => {
			this.chapterSettleTimer = null;
			if (!this.current(scope, generation)) { this.releaseChapterWaiters(); return; }
			const tasks = this.chapterSettleTasks; this.chapterSettleTasks = [];
			for (const path of this.chapterSettling) this.chapterDirty.add(path);
			this.chapterSettling.clear();
			for (const path of this.chapterFolderSettling) this.chapterFolderDirty.add(path);
			this.chapterFolderSettling.clear();
			this.enqueue(async () => {
				// In rename order, so chained renames (A → B → C) replay correctly; each is a no-op once applied.
				for (const task of tasks) { if (!this.current(scope, generation)) return; await task(); }
				if (this.initialized && this.current(scope, generation)) await this.reconcile(scope, generation);
			});
			// After the enqueue, so a waiter also waits for this pass.
			this.releaseChapterWaiters();
		}, CHAPTER_SETTLE_MS);
	}
	/** Targeted: only scenes marked dirty by a file event, card creation or the manual action. */
	private async reconcileChapterPlacement(scope: PlanningCanvasScope, generation: number, live: PlanningCanvasAdapter | undefined,
		closed: PlanningCanvasFile | null, read: () => Promise<PlanningCanvasSnapshot>): Promise<void> {
		for (const path of [...this.chapterDirty]) if (!this.scenes.has(path)) this.chapterDirty.delete(path);
		const paths = [...this.chapterDirty].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
		const folders = [...this.chapterFolderDirty].sort((a, b) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
		this.chapterFolderDirty.clear();
		if (!paths.length && !folders.length) return;
		const root = scope.manuscriptRoot;
		let snapshot = await read();
		// Chapters whose folder moved follow their Act first (CL-13), so their scenes are checked in their final place.
		for (const folder of folders) for (const node of snapshot.nodes.filter(item => { const path = chapterFolder(item, root); return !!path && configuredPathContains(folder, path); })) {
			if (!this.current(scope, generation)) return;
			const step = chapterActStep(snapshot, root, node.id);
			if (step.kind === 'none') continue;
			if (step.kind === 'issue') { this.issue(chapterFolder(node, root)!, step.message); continue; }
			if (step.kind === 'move' && !await this.applyChapterStep(step, live, closed))
				this.issue(chapterFolder(node, root)!, 'Could not move the Chapter to its Act.');
			snapshot = await read();
		}
		for (const path of paths) {
			if (!this.current(scope, generation)) return;
			// Create the group, then place the card: a few steps at most, each planned from a fresh snapshot.
			for (let attempt = 0; attempt < 3; attempt++) {
				const step = chapterSyncStep(snapshot, scope.manuscriptRoot, path, folder => this.hasChildFolder(folder, scope));
				if (step.kind === 'none') break;
				if (step.kind === 'issue') { this.issue(path, step.message); break; }
				if (!await this.applyChapterStep(step, live, closed)) {
					this.issue(path, step.kind === 'create' ? `Could not add a Chapter group for ${step.folderPath}.`
						: 'Could not move the scene card into its Chapter group.');
					break;
				}
				snapshot = await read();
			}
			this.chapterDirty.delete(path);
		}
		// Explicit reconciliation also takes Chapters that stand in the wrong Act group, or outside their own, to their Act,
		// in Binder order so the first one of a new Act brings its group, and then draws Act groups around the rest.
		if (this.chapterTally) {
			const chapters = snapshot.nodes.flatMap(node => { const folder = chapterFolder(node, root); return folder ? [{ id: node.id, folder }] : []; })
				.sort((a, b) => a.folder.localeCompare(b.folder, undefined, { numeric: true, sensitivity: 'base' }));
			for (const { id, folder } of chapters) {
				if (!this.current(scope, generation)) return;
				const step = chapterActStep(snapshot, root, id);
				if (step.kind === 'none') continue;
				if (step.kind === 'issue') { this.issue(folder, step.message); continue; }
				if (step.kind !== 'move') continue;
				const moved = this.chapterTally.moved;
				if (await this.applyChapterStep(step, live, closed)) { this.chapterTally.moved = moved; this.chapterTally.chapters++; }
				else this.issue(folder, 'Could not move the Chapter to its Act.');
				snapshot = await read();
			}
			const acts = [...new Set(snapshot.nodes.flatMap(node => { const folder = chapterFolder(node, root); const act = folder && actFolderOf(root, folder); return act ? [act] : []; }))].sort();
			for (const act of acts) {
				if (!this.current(scope, generation)) return;
				const step = actOutlineStep(snapshot, root, act);
				if (step.kind === 'none') continue;
				if (step.kind === 'issue') { this.issue(act, step.message); continue; }
				if (!await this.applyActStep(step.act, step.changes, live, closed)) this.issue(act, `Could not add an Act group for ${act}.`);
				snapshot = await read();
			}
		}
		// Put the new geometry on disk now, so a later native reload of the file cannot revert it.
		if (live && this.liveChapterChange) {
			this.liveChapterChange = false;
			try { await live.flushBeforeFileMove(); } catch { /* The native debounced save still follows. */ }
		}
	}
	private async applyChapterStep(step: Extract<ChapterSyncStep, { kind: 'create' | 'move' }>,
		live: PlanningCanvasAdapter | undefined, closed: PlanningCanvasFile | null): Promise<boolean> {
		if (!(live ? live.applyGeometry(step.changes) : await closed!.applyGeometry(step.changes))) return false;
		if (live) this.liveChapterChange = true;
		// The Act group first, so it stands behind its Chapter; without it nothing of the step stays.
		const act = step.act ? await this.createActGroup(step.act, live, closed) : null;
		const key = step.kind === 'create' ? step.folderPath : step.nodeId;
		/** Puts back the room the step made; when the Canvas no longer allows it, says that the space stays. */
		const undo = async (): Promise<false> => {
			if (!await this.undoGeometry(step.changes, live, closed)) this.issue(key, 'The space made on the Planning Canvas stays; move the cards back there.');
			return false;
		};
		if (step.act && !act) return undo();
		if (step.kind === 'move') {
			// The moved card's connections face each other again; presentation only, so a refusal changes nothing else.
			if (step.sides.length) { if (live) live.applyEdgeSides(step.sides); else await closed!.applyEdgeSides(step.sides); }
			if (this.chapterTally) this.chapterTally.moved++;
			return true;
		}
		const marker = { kind: 'chapter-group', chapterId: crypto.randomUUID(), folderPath: step.folderPath } as const;
		const { x, y, width, height } = step.box;
		const id = live ? live.createPlanningNode('group', step.title, x, y, marker, { width, height })
			: await closed!.createGroup(step.title, step.box, marker, PLANNING_COLORS.chapter);
		if (id && this.chapterTally) this.chapterTally.created++;
		if (!id) {
			// A new Act group that cannot be removed keeps the room made for it, so nothing moves onto it.
			if (act && !(live ? live.removeMarkedGroup(act.id, act.marker) : await closed!.remove(act.id))) {
				this.issue(step.folderPath, 'Could not add the Chapter group, and its new Act group stays; remove it on the Canvas.');
				return false;
			}
			if (act && this.chapterTally) this.chapterTally.acts--;
			return undo();
		}
		return true;
	}
	/**
	 * Lays out a whole book that is not on the Canvas yet (`bookLayoutStep`): Act groups first, so they stand behind, then
	 * Chapter groups, then scene cards, all at their final places, with nothing else moving. A live Canvas is saved at once.
	 * A creation that fails is reported and ends the pass; the ordinary pass then places what is left. False when the Canvas
	 * already holds part of the book.
	 */
	private async placeWholeBook(scope: PlanningCanvasScope, generation: number, snapshot: PlanningCanvasSnapshot, scenes: readonly Scene[],
		live: PlanningCanvasAdapter | undefined, closed: PlanningCanvasFile | null): Promise<boolean> {
		const files = new Map(scenes.flatMap(scene => { const file = this.app.vault.getAbstractFileByPath(scene.path); return file instanceof TFile ? [[scene.path, { file, id: scene.id }] as const] : []; }));
		const pass = bookLayoutStep(snapshot, scope.manuscriptRoot, [...files.keys()], folder => this.hasChildFolder(folder, scope));
		if (!pass) return false;
		let failed: string | null = null;
		for (const act of pass.acts) if (!failed && !await this.createActGroup(act, live, closed)) failed = `Could not add an Act group for ${act.folderPath}.`;
		for (const chapter of pass.chapters) {
			if (failed || !this.current(scope, generation)) break;
			const marker = { kind: 'chapter-group', chapterId: crypto.randomUUID(), folderPath: chapter.folderPath } as const;
			const { x, y, width, height } = chapter.box;
			const id = live ? live.createPlanningNode('group', chapter.title, x, y, marker, { width, height })
				: await closed!.createGroup(chapter.title, chapter.box, marker, PLANNING_COLORS.chapter);
			if (!id) failed = `Could not add a Chapter group for ${chapter.folderPath}.`;
			else if (this.chapterTally) this.chapterTally.created++;
		}
		for (const scene of pass.scenes) {
			if (failed || !this.current(scope, generation)) break;
			const { file, id: sceneId } = files.get(scene.path)!;
			const id = live ? live.createSceneCard(file, sceneId, scene.x, scene.y) : await closed!.create(scene.path, sceneId, scene.x, scene.y, PLANNING_COLORS.scene);
			if (!id) failed = `Could not create the managed card for ${scene.path}.`;
		}
		if (failed) this.issue(scope.canvasPath, failed);
		if (live) { this.liveChapterChange = false; try { await live.flushBeforeFileMove(); } catch { /* The native debounced save still follows. */ } }
		return true;
	}
	/** A connected Act group, with no native colour or Summary: a container, never a Chapter. */
	private async createActGroup(act: NewActGroup, live: PlanningCanvasAdapter | undefined, closed: PlanningCanvasFile | null):
		Promise<{ id: string; marker: { kind: 'act-group'; actId: string; folderPath: string } } | null> {
		const marker = { kind: 'act-group', actId: crypto.randomUUID(), folderPath: act.folderPath } as const;
		const { x, y, width, height } = act.box;
		const id = live ? live.createPlanningNode('group', act.title, x, y, marker, { width, height })
			: await closed!.createGroup(act.title, act.box, marker);
		if (id && this.chapterTally) this.chapterTally.acts++;
		return id ? { id, marker } : null;
	}
	/** Explicit reconciliation: room at the Act's sides, then its group, in one write. */
	private async applyActStep(act: NewActGroup, changes: readonly PlanningGeometryChange[], live: PlanningCanvasAdapter | undefined,
		closed: PlanningCanvasFile | null): Promise<boolean> {
		if (!(live ? live.applyGeometry(changes) : await closed!.applyGeometry(changes))) return false;
		if (live) this.liveChapterChange = true;
		if (await this.createActGroup(act, live, closed)) return true;
		if (!await this.undoGeometry(changes, live, closed)) this.issue(act.folderPath, 'The space made on the Planning Canvas stays; move the cards back there.');
		return false;
	}
	/**
	 * Puts back what was moved to make room when the new object could not be created: a whole row may have moved, and that
	 * space must not stay behind. False when the Canvas no longer matches the planned moves.
	 */
	private async undoGeometry(changes: readonly PlanningGeometryChange[], live: PlanningCanvasAdapter | undefined,
		closed: PlanningCanvasFile | null): Promise<boolean> {
		if (!changes.length) return true;
		const back = changes.map(({ id, before, after }) => ({ id, before: after, after: before }));
		return live ? live.applyGeometry(back) : await closed!.applyGeometry(back);
	}
	private async duplicateCard(node: PlanningCanvasObject, source: Scene, live: PlanningCanvasAdapter | undefined,
		closed: PlanningCanvasFile | null, scope: PlanningCanvasScope, generation: number): Promise<void> {
		const copyId = newSceneId();
		const marked = live ? live.writeSagaMetadata(node.id, { kind: 'scene', sceneId: copyId, pendingCopyOf: source.id })
			: await closed!.mark(node.id, copyId, source.path, source.id);
		if (!marked) { this.issue(node.id, 'Could not stage the duplicated card.'); return; }
		if (closed) await closed.commit();
		await this.recoverCopy(node, copyId, source, live, closed, scope, generation);
	}
	private async recoverCopy(node: PlanningCanvasObject, copyId: string, source: Scene,
		live: PlanningCanvasAdapter | undefined, closed: PlanningCanvasFile | null,
		scope: PlanningCanvasScope, generation: number): Promise<void> {
		try {
			let path = [...this.scenes].find(([, id]) => id === copyId)?.[0];
			if (!path) {
				const original = this.app.vault.getAbstractFileByPath(source.path);
				if (!(original instanceof TFile)) throw new Error('Original scene is missing.');
				const snapshot = await this.documents.snapshot(original);
				const content = buildSceneIdEdit(snapshot.content, copyId, true)!.content;
				const folder = original.parent?.path ?? scope.manuscriptRoot;
				const title = `${binderCoreTitle(original.name, false, 'md')} copy`;
				const copy = await createOrderedScene(this.app, folder, title, content);
				path = copy.path; this.scenes.set(path, copyId);
			}
			if (!this.current(scope, generation)) return;
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error('Duplicated scene is missing.');
			const success = live ? live.reassignSceneCard(node.id, file, copyId)
				: await closed!.mark(node.id, copyId, path);
			if (!success) throw new Error('Could not attach the duplicated file to its card.');
			this.issues.delete(node.id);
		} catch (error) { this.issue(node.id, error instanceof Error ? error.message : String(error)); }
	}
}
