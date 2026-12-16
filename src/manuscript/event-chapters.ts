/**
 * Stored Event Chapters across Saga's own structure changes (docs/architecture.md › Stored Event Chapters). A Timeline
 * Event note stores its Chapter as a number, so reordering, adding or trashing Chapters in the Binder or Planning must
 * renumber it. `track` wraps one such change and compares the Chapter folders before and after by their vault objects,
 * which keep their identity through every rename and move. Affected Events then get their new number.
 *
 * The numbers to write are saved first (`settings.pendingEventChapters`: Event path → the number found and the number
 * wanted) and each note is written on its own. An entry is applied only while its note still stores `from`, so
 * repeating it after a crash is safe and an Event edited meanwhile is left alone; a note that can't be written yet
 * never blocks the others.
 */
import { Notice, TFile, TFolder, type App } from 'obsidian';
import { binderCoreTitle, stripBinderOrderPrefix } from '../binder/binder-items';
import type { LoreLinkDocuments } from '../lore/linking/lore-link-documents';
import { manuscriptScenePaths, timelineChapterFolders } from '../timeline/events/timeline-event';
import { containsPath, operationalFolderPaths } from '../snapshots/snapshot-paths';
import { updateTimelineEventProperties } from '../timeline/events/timeline-event-edit';
import { timelineManuscript } from '../timeline/timeline-view-model';
import { eventSceneChapter, planEventChapters, storedEventChapter, type CutChapterEvents } from './manuscript-cut';

/** Event note path → the stored Chapter it was planned from and the one it should store (null: empty). */
export type PendingEventChapters = Record<string, { from: number | null; to: number | null }>;

const chapterValue = (value: unknown): value is number | null => value === null || typeof value === 'number' && Number.isSafeInteger(value) && value > 0;

export function normalizePendingEventChapters(value: unknown): PendingEventChapters {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const result: PendingEventChapters = {};
	for (const [path, entry] of Object.entries(value as Record<string, unknown>)) {
		const { from, to } = (entry && typeof entry === 'object' ? entry : {}) as { from?: unknown; to?: unknown };
		if (path && chapterValue(from) && chapterValue(to) && from !== to) result[path] = { from, to };
	}
	return result;
}

export interface EventChaptersHost {
	app: App;
	documents: LoreLinkDocuments;
	/** The active project with its manuscript root, or null when none is ready. */
	active(): { projectId: string; root: string } | null;
	/** The project's Timeline Events folder, or null. */
	eventsFolder(projectId: string): string | null;
	settings(): { cutChapterEvents: CutChapterEvents; pendingEventChapters: PendingEventChapters };
	save(): Promise<void>;
	/** Runs behind queued project transitions, cut changes, snapshot operations and restructuring. */
	barrier(action: () => Promise<void>): Promise<void>;
	/** The remembered Chapters changed: Timeline consumers refresh. */
	recordChanged(): void;
}

interface Structure { chapters: TFolder[]; scenes: Map<TFile, TFolder | null> }
interface Job { projectId: string; root: string; before: TFolder[]; after: TFolder[] }

const RETRY_DELAYS = [1000, 4000, 15000];
const folderTitle = (path: string) => binderCoreTitle(path.slice(path.lastIndexOf('/') + 1), true);
const noteTitle = (path: string) => path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');

/** Inside the manuscript root and outside Saga's Snapshots and Trash. */
export function inManuscriptFolder(root: string, path: string): boolean {
	return containsPath(root, path) && !operationalFolderPaths(root).some(folder => containsPath(folder, path));
}

/** What a change that took Chapters' numbers away says; nothing needs an answer. */
export function detachedChapterNotice(count: number, folders: readonly string[], inManuscript: (folder: string) => boolean): string {
	const events = count === 1 ? '1 Timeline Event has' : `${count} Timeline Events have`;
	const only = folders.length === 1 ? folders[0]! : null;
	if (only === null) return `${events} no Chapter now, because ${count === 1 ? 'its Chapter has' : 'their Chapters have'} no scenes in the manuscript.`;
	return inManuscript(only) ? `${events} no Chapter until “${folderTitle(only)}” has a scene again.`
		: `${events} no Chapter now that “${folderTitle(only)}” is out of the manuscript.`;
}

export class EventChapters {
	private depth = 0;
	private open: { projectId: string; root: string; structure: Structure } | null = null;
	private queue: Promise<void> = Promise.resolve();
	private retryTimer: number | undefined;
	private retries = 0;
	private disposed = false;

	constructor(private readonly host: EventChaptersHost) {}

	/** Once the vault has loaded: finish numbers an interrupted session saved but didn't write. */
	start(): void { if (Object.keys(this.host.settings().pendingEventChapters).length) void this.enqueue(() => this.apply()); }

	/** One structure change; the update is queued after it and never delays or fails it. */
	readonly track = async <T>(action: () => Promise<T>): Promise<T> => {
		if (this.depth === 0) this.open = this.capture();
		this.depth++;
		try { return await action(); }
		finally { if (--this.depth === 0) this.finish(); }
	};

	/** Resolves once every queued update has run; an Event's own Chapter edit waits for this, so it is never renumbered. */
	settle(): Promise<void> { return this.queue; }

	/** For an operation that reads stored Chapters as they are numbered now: refuses while a note is still behind. */
	async requireSettled(projectId: string): Promise<void> {
		await this.settle();
		const folder = this.host.eventsFolder(projectId);
		const behind = () => Object.keys(this.host.settings().pendingEventChapters).filter(path => folder !== null && path.startsWith(`${folder}/`));
		if (behind().length) await this.enqueue(() => this.apply());
		const [first] = behind();
		if (first) throw new Error(`The Chapter of the Timeline Event “${noteTitle(first)}” is still being updated. Close its note if it is open twice, then try again.`);
	}

	dispose(): void {
		this.disposed = true;
		window.clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		this.open = null;
	}

	private structure(root: string): Structure {
		const { vault } = this.host.app, paths = manuscriptScenePaths(this.host.app, root);
		const chapters = timelineChapterFolders(root, paths).flatMap(path => { const item = vault.getAbstractFileByPath(path); return item instanceof TFolder ? [item] : []; });
		const scenes = new Map(paths.flatMap(path => { const item = vault.getAbstractFileByPath(path); return item instanceof TFile ? [[item, item.parent] as const] : []; }));
		return { chapters, scenes };
	}

	private capture(): { projectId: string; root: string; structure: Structure } | null {
		if (this.disposed) return null;
		try {
			const active = this.host.active();
			return active && { ...active, structure: this.structure(active.root) };
		} catch (error) { console.error('[Saga] Could not read the Chapters before a manuscript change.', error); return null; }
	}

	private finish(): void {
		const open = this.open;
		this.open = null;
		if (!open || this.disposed) return;
		try {
			const { vault } = this.host.app, after = this.structure(open.root);
			const live = (item: TFolder | TFile) => vault.getAbstractFileByPath(item.path) === item;
			// A snapshot restore recreates folders. One with the same title in the same place is the same Chapter, when unique.
			const key = (folder: TFolder) => folder.path.split('/').map(stripBinderOrderPrefix).join('/').toLocaleLowerCase();
			const known = new Set(open.structure.chapters);
			const before = open.structure.chapters.map(folder => {
				if (live(folder)) return folder;
				const same = after.chapters.filter(other => !known.has(other) && key(other) === key(folder));
				const rivals = open.structure.chapters.filter(other => !live(other) && key(other) === key(folder));
				return same.length === 1 && rivals.length === 1 ? same[0]! : folder;
			});
			const renumbered = before.length !== after.chapters.length || before.some((folder, index) => folder !== after.chapters[index]);
			const moved = () => [...open.structure.scenes].some(([scene, parent]) => !live(scene) || scene.parent !== parent);
			if (!renumbered && !moved()) return;
			const job = { projectId: open.projectId, root: open.root, before, after: after.chapters };
			void this.enqueue(() => this.update(job));
		} catch (error) { console.error('[Saga] Could not compare the Chapters after a manuscript change.', error); }
	}

	private enqueue(action: () => Promise<void>): Promise<void> {
		this.queue = this.host.barrier(async () => { if (!this.disposed) await action(); }).catch(error => {
			if (!this.disposed) console.error('[Saga] Could not update stored Event Chapters.', error);
		});
		return this.queue;
	}

	private async update(job: Job): Promise<void> {
		const { app } = this.host, path = this.host.eventsFolder(job.projectId);
		const folder = path === null ? null : app.vault.getAbstractFileByPath(path);
		if (folder instanceof TFolder) {
			const notes: { file: TFile; raw: string }[] = [];
			for (const file of folder.children) if (file instanceof TFile && file.extension.toLocaleLowerCase() === 'md') notes.push({ file, raw: await app.vault.cachedRead(file) });
			// Nothing is awaited from here to the assignment, so settings and paths are one state.
			const settings = this.host.settings(), pending = { ...settings.pendingEventChapters };
			const manuscript = timelineManuscript(job.root, manuscriptScenePaths(app, job.root));
			const resolve = (target: string, source: string) => app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
			const plan = planEventChapters({ before: job.before.map(item => item.path), after: job.after.map(item => item.path), record: settings.cutChapterEvents,
				events: notes.map(note => ({ path: note.file.path, raw: note.raw, pending: pending[note.file.path] })),
				sceneChapter: (values, event) => eventSceneChapter(values, event, manuscript, resolve) });
			for (const { path: event, from, to } of plan.changes) {
				if (from === to) delete pending[event];
				else pending[event] = { from, to };
			}
			const recordChanged = JSON.stringify(plan.record) !== JSON.stringify(settings.cutChapterEvents);
			if (plan.changes.length || recordChanged) {
				settings.pendingEventChapters = pending;
				settings.cutChapterEvents = plan.record;
				await this.host.save();
				if (recordChanged) this.host.recordChanged();
			}
			if (plan.detached.length) {
				new Notice(detachedChapterNotice(plan.detached.length, [...new Set(plan.detached.map(event => plan.record[event]!))], chapter => inManuscriptFolder(job.root, chapter)), 10000);
			}
		}
		this.retries = 0;
		await this.apply();
	}

	/** Writes every saved number whose note still stores the one it was planned from. */
	private async apply(): Promise<void> {
		window.clearTimeout(this.retryTimer);
		this.retryTimer = undefined;
		const { app, documents } = this.host, done = new Set<PendingEventChapters[string]>(), failed: string[] = [];
		for (const entry of Object.values(this.host.settings().pendingEventChapters)) {
			if (this.disposed) return;
			// Renames move the entry to the Event's new path meanwhile.
			const path = Object.entries(this.host.settings().pendingEventChapters).find(([, value]) => value === entry)?.[0];
			const file = path === undefined ? null : app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) { done.add(entry); continue; }
			try {
				await updateTimelineEventProperties(app, documents, file, note => storedEventChapter(note.values) === entry.from ? { chapter: entry.to } : null);
				done.add(entry);
			} catch (error) {
				console.warn(`[Saga] The Chapter of ${file.path} will be updated later.`, error);
				failed.push(file.path);
			}
		}
		if (done.size) {
			const settings = this.host.settings();
			settings.pendingEventChapters = Object.fromEntries(Object.entries(settings.pendingEventChapters).filter(([, entry]) => !done.has(entry)));
			await this.host.save();
		}
		if (!failed.length) { this.retries = 0; return; }
		const delay = RETRY_DELAYS[this.retries++];
		if (delay !== undefined) { this.retryTimer = window.setTimeout(() => { void this.enqueue(() => this.apply()); }, delay); return; }
		this.retries = 0;
		new Notice(`Saga couldn't update the Chapter of ${failed.length === 1 ? 'this Timeline Event' : 'these Timeline Events'} yet. It tries again after the next change in the Binder and when Saga starts:\n`
			+ failed.slice(0, 5).map(noteTitle).join('\n') + (failed.length > 5 ? `\nand ${failed.length - 5} more` : ''), 15000);
	}
}
