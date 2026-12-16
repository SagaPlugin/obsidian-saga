import { TFile, TFolder } from 'obsidian';
import type { App } from 'obsidian';
import { configuredPathContains, normalizeConfiguredRoot, resolveEffectiveLoreScope, type EffectiveLoreScope, type SagaProject, type SagaSeries } from '../core/projects';
import { inspectLoreContent, loreMatchKey, type LoreApplicability, type LoreMetadata } from './lore-model';
import { LoreApplicabilityPreparation } from './lore-preparation';
import { readGeographyFields, type GeographyReadings } from '../maps/locations/geography';

export interface LoreCandidate {
	readonly path: string;
	readonly title: string;
	readonly aliases: readonly string[];
	readonly keys: readonly string[];
	readonly applicability: LoreApplicability;
	readonly loreType: string | null;
	/** The note's `saga-*` scalars, read with the type so the Lore header shows associated properties. */
	readonly sagaProperties: LoreMetadata['sagaProperties'];
}

export interface LoreResolution {
	readonly key: string;
	readonly candidates: readonly LoreCandidate[];
	readonly ambiguous: boolean;
}

interface IndexedNote { candidate: LoreCandidate; content: string; revision: number; geography?: GeographyReadings | Error; }
export interface LoreIndexChange { reason: 'created' | 'modified' | 'metadata' | 'deleted'; contentChanged: boolean; namingChanged: boolean; }
export interface LoreIndexState { projects: SagaProject[]; series: SagaSeries[]; activeProjectId: string | null; }

/** The sole active effective-root candidate/resolution service. */
export class EffectiveLoreIndex {
	private scope: EffectiveLoreScope = { projectId: null, seriesId: null, source: 'none', root: null, status: 'none' };
	private notes = new Map<string, IndexedNote>();
	private matches = new Map<string, Set<string>>();
	private descendants = new Map<string, number>();
	private listeners = new Set<(paths?: readonly string[], change?: LoreIndexChange) => void>();
	private queue: Promise<void> = Promise.resolve();
	private generation = 0;
	private disposed = false;
	private state: LoreIndexState;

	constructor(private app: App, private preparation: LoreApplicabilityPreparation, state: LoreIndexState) {
		this.state = state;
	}

	get effectiveScope(): EffectiveLoreScope { return { ...this.scope }; }
	get size(): number { return this.notes.size; }
	getApplicableDescendantCount(folderPath: string): number { return this.descendants.get(folderPath) ?? 0; }
	get(path: string): LoreCandidate | undefined { return this.notes.get(normalizeConfiguredRoot(path) ?? path)?.candidate; }
	/** Read-only content already captured by the sole Lore index reader; consumers never maintain a second buffer. */
	content(path: string): string | undefined { return this.notes.get(normalizeConfiguredRoot(path) ?? path)?.content; }
	contentRevision(path: string): number | undefined { return this.notes.get(normalizeConfiguredRoot(path) ?? path)?.revision; }
	/** Disposable field readings on the existing authoritative content entry, never a second index/buffer. */
	geographyReadings(path: string): GeographyReadings | undefined {
		const entry = this.notes.get(normalizeConfiguredRoot(path) ?? path); if (!entry) return undefined;
		if (!entry.geography) try { entry.geography = readGeographyFields(entry.content); } catch (error) { entry.geography = error instanceof Error ? error : new Error('Invalid Geography YAML.'); }
		if (entry.geography instanceof Error) throw entry.geography;
		return entry.geography;
	}
	all(): readonly LoreCandidate[] { return [...this.notes.values()].map(entry => entry.candidate); }
	resolve(phrase: string): LoreResolution {
		const key = loreMatchKey(phrase);
		const candidates = [...(this.matches.get(key) ?? [])].map(path => this.notes.get(path)?.candidate).filter((item): item is LoreCandidate => !!item);
		return { key, candidates, ambiguous: candidates.length > 1 };
	}
	contains(path: string): boolean { return this.scope.status === 'ready' && !!this.scope.root && configuredPathContains(this.scope.root, path); }
	hasApplicableDescendant(folderPath: string): boolean { return this.getApplicableDescendantCount(folderPath) > 0; }
	subscribe(listener: (paths?: readonly string[], change?: LoreIndexChange) => void): () => void {
		this.listeners.add(listener);
		listener();
		return () => this.listeners.delete(listener);
	}
	whenIdle(): Promise<void> { return this.queue; }

	configure(state: LoreIndexState): Promise<void> {
		this.state = state;
		const next = resolveEffectiveLoreScope(state, state.activeProjectId, path => {
			const entry = path === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path);
			return entry instanceof TFolder ? 'folder' : entry ? 'file' : 'missing';
		});
		const rootChanged = next.root !== this.scope.root || next.status !== this.scope.status || next.source !== this.scope.source;
		this.scope = next;
		if (rootChanged) {
			// Only an effective-root change invalidates an in-flight initial traversal.
			const generation = ++this.generation;
			this.notes.clear(); this.matches.clear(); this.descendants.clear(); this.notify();
			if (next.status !== 'ready' || !next.root) return Promise.resolve();
			const root = next.root === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(next.root);
			if (!(root instanceof TFolder)) return Promise.resolve();
			const files = this.markdownDescendants(root);
			return this.enqueue(async () => {
				for (const file of files) {
					if (generation !== this.generation || this.disposed) break;
					await this.upsert(file, generation);
				}
				this.notify();
			});
		}
		return this.enqueue(async () => {
			for (const [path, entry] of [...this.notes]) {
				const file = this.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) { this.remove(path); continue; }
				const metadata = inspectLoreContent(entry.content, this.scope, this.state.projects);
				this.put(path, { content: entry.content, candidate: this.candidate(file, metadata) });
			}
			this.notify();
		});
	}

	created(file: TFile | TFolder): void {
		if (file instanceof TFile && this.isMarkdown(file) && this.contains(file.path)) this.scheduleUpsert(file, 'created');
	}
	modified(file: TFile): void { if (this.isMarkdown(file) && this.contains(file.path)) this.scheduleUpsert(file, 'modified'); }
	metadataChanged(file: TFile): void { if (this.isMarkdown(file) && this.contains(file.path)) this.scheduleUpsert(file, 'metadata'); }
	deleted(path: string): void {
		if (!this.contains(path) && ![...this.notes.keys()].some(key => key === path || key.startsWith(`${path}/`))) return;
		void this.enqueue(async () => {
			for (const key of [...this.notes.keys()]) if (key === path || key.startsWith(`${path}/`)) this.remove(key);
			this.notify([path], { reason: 'deleted', contentChanged: true, namingChanged: true });
		});
	}
	renamed(file: TFile | TFolder, oldPath: string): void {
		this.deleted(oldPath);
		if (!this.contains(file.path)) return;
		if (file instanceof TFile) this.created(file);
		else for (const child of this.markdownDescendants(file)) this.scheduleUpsert(child, 'created');
	}
	dispose(): void { this.disposed = true; ++this.generation; this.notes.clear(); this.matches.clear(); this.descendants.clear(); this.listeners.clear(); }

	private enqueue(task: () => Promise<void>): Promise<void> {
		const work = this.queue.then(task, task);
		this.queue = work.catch(() => {});
		return work;
	}
	private scheduleUpsert(file: TFile, reason: LoreIndexChange['reason']): void {
		const generation = this.generation;
		void this.enqueue(async () => {
			const previous = this.notes.get(file.path); await this.upsert(file, generation); const next = this.notes.get(file.path);
			this.notify([file.path], { reason, contentChanged: previous?.content !== next?.content,
				namingChanged: previous?.candidate.title !== next?.candidate.title || JSON.stringify(previous?.candidate.aliases) !== JSON.stringify(next?.candidate.aliases)
					|| previous?.candidate.loreType !== next?.candidate.loreType || JSON.stringify(previous?.candidate.applicability) !== JSON.stringify(next?.candidate.applicability) });
		});
	}
	private async upsert(file: TFile, generation: number): Promise<void> {
		if (generation !== this.generation || this.disposed || !this.contains(file.path)) return;
		let content: string;
		try {
			if (this.scope.source === 'standalone' && this.scope.projectId) {
				await this.preparation.initializeMissing(file, this.scope.projectId,
					() => generation === this.generation && !this.disposed && this.contains(file.path),
					this.state.projects.find(project => project.id === this.scope.projectId)?.name);
			}
			content = await this.preparation.readAuthoritative(file);
		} catch (error) {
			content = '';
			const applicability: LoreApplicability = { kind: 'malformed', ids: [], validIds: [], staleIds: [], applicable: false,
				message: `Could not safely read or initialize metadata: ${error instanceof Error ? error.message : 'unknown error'}.` };
			if (generation === this.generation) this.put(file.path, { content, candidate: this.candidate(file, { aliases: [], applicability, loreType: null, sagaProperties: {} }) });
			return;
		}
		if (generation !== this.generation || !this.contains(file.path)) return;
		const metadata = inspectLoreContent(content, this.scope, this.state.projects);
		this.put(file.path, { content, candidate: this.candidate(file, metadata) });
	}
	private candidate(file: TFile, { aliases, applicability, loreType, sagaProperties }: LoreMetadata): LoreCandidate {
		const title = file.basename;
		return Object.freeze({ path: normalizeConfiguredRoot(file.path) ?? file.path, title,
			aliases: Object.freeze([...aliases]), keys: Object.freeze([...new Set([title, ...aliases].map(loreMatchKey).filter(Boolean))]),
			loreType, sagaProperties, applicability: Object.freeze({ ...applicability, ids: Object.freeze([...applicability.ids]),
				validIds: Object.freeze([...applicability.validIds]), staleIds: Object.freeze([...applicability.staleIds]) }) });
	}
	private put(path: string, entry: Omit<IndexedNote, 'revision'>): void {
		const previous = this.notes.get(path), revision = (previous?.revision ?? 0) + 1;
		this.remove(path);
		this.notes.set(path, { ...entry, revision, ...(previous?.content === entry.content ? { geography: previous.geography } : {}) });
		for (const key of entry.candidate.keys) {
			const paths = this.matches.get(key) ?? new Set<string>(); paths.add(path); this.matches.set(key, paths);
		}
		if (entry.candidate.applicability.applicable) this.changeAncestors(path, 1);
	}
	private remove(path: string): void {
		const entry = this.notes.get(path);
		if (!entry) return;
		for (const key of entry.candidate.keys) {
			const paths = this.matches.get(key); paths?.delete(path); if (!paths?.size) this.matches.delete(key);
		}
		if (entry.candidate.applicability.applicable) this.changeAncestors(path, -1);
		this.notes.delete(path);
	}
	private changeAncestors(path: string, delta: number): void {
		let parent = path.slice(0, path.lastIndexOf('/'));
		while (parent) {
			const count = (this.descendants.get(parent) ?? 0) + delta;
			if (count > 0) this.descendants.set(parent, count); else this.descendants.delete(parent);
			parent = parent.slice(0, parent.lastIndexOf('/'));
		}
	}
	private markdownDescendants(folder: TFolder): TFile[] {
		const files: TFile[] = [];
		const visit = (node: TFolder): void => { for (const child of node.children) {
			if (child instanceof TFolder) visit(child);
			else if (child instanceof TFile && this.isMarkdown(child)) files.push(child);
		} };
		visit(folder); return files;
	}
	private isMarkdown(file: TFile): boolean { return file.extension.toLocaleLowerCase() === 'md'; }
	private notify(paths?: readonly string[], change?: LoreIndexChange): void { if (!this.disposed) for (const listener of this.listeners) listener(paths, change); }
}
