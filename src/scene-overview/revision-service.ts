// Revision passes and completion for the plugin session: memoized resolution of the stored owner records, guarded
// writes queued with project transitions (reverted when saving fails), and the ownership-locator lifecycle driven by
// vault rename/delete events. Scene overview's Revision tab and Project/Series statistics read through it; nothing
// here reads or writes a note.
import {
	applyPassChange, bookCompletionCount, markCompletion, migrateCompletionPaths, passCompletionCount, readBook, removeCompletionPaths,
	removePassCompletion, resetCompletion, resolvePasses,
	type EffectivePasses, type RevisionBookRecord, type RevisionMark, type RevisionPassChange, type RevisionPassRecord, type RevisionScope, type StoredBook,
} from './revision';

export interface RevisionSettingsView {
	revisionPasses?: RevisionPassRecord[];
	revisionCompletion?: RevisionBookRecord[];
	activeProjectId: string | null;
	projects: readonly { id: string; seriesId?: string | null }[];
	series: readonly { id: string }[];
}

export interface RevisionStored { passes: RevisionPassRecord[] | undefined; completion: RevisionBookRecord[] | undefined }

export interface RevisionHost {
	settings(): RevisionSettingsView;
	/** Replace the stored records inside the project-transition queue and save them; reverts and rethrows on failure. */
	write(update: (stored: RevisionStored) => RevisionStored): Promise<void>;
	subscribeProjects(listener: () => void): () => void;
	newPassId(): string;
	/** A locator write failed (rename or deletion bookkeeping); reported once, never retried silently. */
	report(message: string): void;
}

export function revisionScope(settings: RevisionSettingsView, projectId: string | null = settings.activeProjectId): RevisionScope | null {
	const project = settings.projects.find(record => record.id === projectId);
	if (!project) return null;
	return { projectId: project.id, seriesId: settings.series.find(record => record.id === project.seriesId)?.id ?? null };
}

export class RevisionService {
	private passCache: { key: readonly unknown[]; value: EffectivePasses } | null = null;
	private bookCache = new Map<string, { stored: unknown; value: StoredBook }>();
	private listeners = new Set<() => void>();
	private cleanup: (() => void)[] = [];

	constructor(private readonly host: RevisionHost) {
		this.cleanup.push(host.subscribeProjects(() => this.notify()));
	}

	scope(projectId?: string | null): RevisionScope | null { return revisionScope(this.host.settings(), projectId); }

	/** Applicable passes of a book (the active one by default), with inherited/hidden provenance and problems. */
	passes(scope: RevisionScope | null = this.scope()): EffectivePasses {
		const stored = this.host.settings().revisionPasses;
		const key = [stored, scope?.projectId ?? null, scope?.seriesId ?? null];
		if (!this.passCache || key.some((value, index) => value !== this.passCache!.key[index])) this.passCache = { key, value: resolvePasses(stored, scope) };
		return this.passCache.value;
	}

	book(projectId: string): StoredBook {
		const stored = this.host.settings().revisionCompletion;
		const cached = this.bookCache.get(projectId);
		if (cached && cached.stored === stored) return cached.value;
		const value = readBook(stored, projectId);
		this.bookCache.set(projectId, { stored, value });
		return value;
	}

	/** Recorded completions of a pass (one book, or every book for a Series pass), for the removal disclosure. */
	passUseCount(passId: string, projectId?: string): number { return passCompletionCount(this.host.settings().revisionCompletion, passId, projectId); }
	/** Recorded completions of a book, for the project-removal disclosure. */
	bookUseCount(projectId: string): number { return bookCompletionCount(this.host.settings().revisionCompletion, projectId); }

	/** One pass definition change for the active book or its Series; removing a pass drops its completions in the same save. */
	async changePasses(change: RevisionPassChange): Promise<void> {
		const scope = this.scope();
		if (!scope) throw new Error('Choose an active project first.');
		await this.host.write(stored => ({
			passes: applyPassChange(stored.passes, scope, change, () => this.host.newPassId()),
			completion: change.kind === 'remove' ? removePassCompletion(stored.completion, change.passId) as RevisionBookRecord[] | undefined : stored.completion,
		}));
		this.notify();
	}

	async mark(projectId: string, marks: readonly RevisionMark[], completedAt = Date.now()): Promise<void> {
		if (!marks.length) return;
		await this.host.write(stored => ({ passes: stored.passes, completion: markCompletion(stored.completion, projectId, marks, completedAt) }));
		this.notify();
	}

	async reset(projectId: string, resets: readonly { sceneId: string; passIds: readonly string[] }[]): Promise<void> {
		if (!resets.length) return;
		await this.host.write(stored => ({ passes: stored.passes, completion: resetCompletion(stored.completion, projectId, resets) }));
		this.notify();
	}

	/** A verified rename or move: locators follow it (folders move their contents). Writes only when a locator moved. */
	renamed(from: string, to: string): void {
		if (migrateCompletionPaths(this.host.settings().revisionCompletion, from, to) === this.host.settings().revisionCompletion) return;
		this.locatorWrite(completion => migrateCompletionPaths(completion, from, to));
	}

	/** A permanent deletion: records located there are cleared, so a copy or a later file at that path inherits nothing. */
	deleted(path: string): void {
		if (removeCompletionPaths(this.host.settings().revisionCompletion, path) === this.host.settings().revisionCompletion) return;
		this.locatorWrite(completion => removeCompletionPaths(completion, path));
	}

	/** Settings without a removed project's own passes and completion (saved together with the project's removal). */
	withoutProject(projectId: string): RevisionStored {
		const settings = this.host.settings();
		const owned = (value: unknown, test: (record: Record<string, unknown>) => boolean) => typeof value === 'object' && value !== null && test(value as Record<string, unknown>);
		const passes = settings.revisionPasses?.filter(record => !owned(record, value => {
			const owner = value.owner as { kind?: unknown; id?: unknown } | undefined;
			return owner?.kind === 'project' && owner.id === projectId;
		}));
		const completion = settings.revisionCompletion?.filter(record => !owned(record, value => value.projectId === projectId));
		return { passes, completion };
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	notify(): void { for (const listener of [...this.listeners]) listener(); }

	dispose(): void {
		for (const cleanup of this.cleanup) cleanup();
		this.cleanup = [];
		this.listeners.clear();
		this.bookCache.clear();
		this.passCache = null;
	}

	private locatorWrite(update: (completion: unknown) => unknown): void {
		void this.host.write(stored => ({ passes: stored.passes, completion: update(stored.completion) as RevisionBookRecord[] | undefined }))
			.then(() => this.notify())
			.catch(error => this.host.report(`Could not save revision progress locations: ${error instanceof Error ? error.message : String(error)}`));
	}
}
