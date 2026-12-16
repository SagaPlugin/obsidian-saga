import { TFile, TFolder, type TAbstractFile } from 'obsidian';
import { autoOrderedBinderName, binderOrderPrefix } from './binder-items';
import { configuredPathKey } from '../core/projects';

export interface ManuscriptAutoOrderHost {
	/** The active manuscript root, or null when no project manuscript is ready. */
	root(): string | null;
	/** Inside the active manuscript root and outside Saga's Snapshot/Trash storage. */
	eligible(path: string): boolean;
	/** Saga's own bulk structure operations (snapshot restore) keep the names they create. */
	paused(): boolean;
	lookup(path: string): TAbstractFile | null;
	/** A path-migrating rename: it must raise the ordinary vault rename event. */
	rename(file: TAbstractFile, path: string): Promise<void>;
}

interface QueuedItem {
	file: TAbstractFile;
	preferredPrefix?: string;
}

const pathKey = (path: string): string => configuredPathKey(path).toLocaleLowerCase();

function binderItem(file: TAbstractFile): file is TFile | TFolder {
	return file instanceof TFolder || (file instanceof TFile && file.extension === 'md');
}

function parentPath(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator < 0 ? '' : path.slice(0, separator);
}

function depth(path: string): number {
	return path.split('/').length;
}

/**
 * Keeps the invariant that every Markdown note and folder inside the active manuscript root has
 * a Binder ordering prefix, whatever route created, renamed, or moved it. Names that already
 * carry a prefix (every Saga-created Binder/Planning item) are left alone, and siblings are
 * never renumbered. The rename goes through the ordinary vault rename, so the central path
 * migrations follow it.
 *
 * A same-folder rename that drops the prefix (File Explorer, the inline title) gets its previous
 * prefix back, so the item keeps its place; anything else gets the next unused sibling prefix.
 */
export class ManuscriptAutoOrder {
	private started = false;
	private disposed = false;
	private queue: QueuedItem[] = [];
	private timer: number | undefined;
	private running: Promise<void> = Promise.resolve();
	private ownRenames = new Set<TAbstractFile>();

	constructor(private host: ManuscriptAutoOrderHost) {}

	/** Called once the vault has loaded; Obsidian reports every existing file as created before that. */
	start(): void {
		this.started = !this.disposed;
		this.sweep();
	}

	/**
	 * Order every unprefixed item already in the active root: when a root becomes active and after
	 * a snapshot operation (which keeps archived names while it runs).
	 */
	sweep(): void {
		if (!this.started || this.disposed || this.host.paused()) return;
		const root = this.host.root();
		const folder = root === null ? null : this.host.lookup(configuredPathKey(root) || '/');
		if (folder instanceof TFolder) this.enqueueDescendants(folder);
	}

	created(file: TAbstractFile): void {
		if (!this.started || this.disposed) return;
		this.enqueueUnordered(file);
		if (file instanceof TFolder) this.enqueueDescendants(file);
	}

	renamed(file: TAbstractFile, oldPath: string): void {
		if (!this.started || this.disposed || this.ownRenames.has(file) || !this.candidate(file)) return;
		const oldName = oldPath.slice(oldPath.lastIndexOf('/') + 1);
		const oldPrefix = parentPath(oldPath) === parentPath(file.path) ? binderOrderPrefix(oldName) ?? undefined : undefined;
		this.enqueueUnordered(file, oldPrefix);
		// A folder moved in from outside brings its own, possibly unprefixed, contents.
		if (file instanceof TFolder && !this.host.eligible(oldPath)) this.enqueueDescendants(file);
	}

	deleted(file: TAbstractFile): void {
		this.queue = this.queue.filter(item => item.file !== file);
	}

	/** Resolves once every queued item has been processed (tests and orderly shutdown). */
	whenIdle(): Promise<void> { return this.running; }

	dispose(): void {
		this.disposed = true;
		this.started = false;
		window.clearTimeout(this.timer);
		this.timer = undefined;
		this.queue = [];
		this.ownRenames.clear();
	}

	private enqueueUnordered(file: TAbstractFile, preferredPrefix?: string): void {
		if (this.candidate(file) && binderOrderPrefix(file.name) === null) this.enqueue({ file, preferredPrefix });
	}

	private enqueueDescendants(folder: TFolder): void {
		for (const child of folder.children) {
			if (!this.host.eligible(child.path)) continue;
			this.enqueueUnordered(child);
			if (child instanceof TFolder) this.enqueueDescendants(child);
		}
	}

	private candidate(file: TAbstractFile): boolean {
		if (!binderItem(file) || file.name.startsWith('.') || this.host.paused()) return false;
		const root = this.host.root();
		return root !== null && pathKey(file.path) !== pathKey(root) && this.host.eligible(file.path);
	}

	private enqueue(item: QueuedItem): void {
		this.queue = this.queue.filter(queued => queued.file !== item.file);
		this.queue.push(item);
		if (this.timer !== undefined) return;
		// One task later, so a burst of creations (a pasted folder) is ordered parents-first as a batch.
		this.timer = window.setTimeout(() => {
			this.timer = undefined;
			const batch = this.queue.splice(0);
			this.running = this.running.then(() => this.process(batch));
		}, 0);
	}

	private async process(batch: QueuedItem[]): Promise<void> {
		batch.sort((left, right) => depth(left.file.path) - depth(right.file.path)
			|| left.file.path.localeCompare(right.file.path, undefined, { numeric: true, sensitivity: 'base' }));
		for (const item of batch) {
			if (this.disposed) return;
			try { await this.order(item); }
			catch (error) { console.error(`[Saga] Could not order new manuscript item ${item.file.path}.`, error); }
		}
	}

	private async order({ file, preferredPrefix }: QueuedItem): Promise<void> {
		if (this.host.lookup(file.path) !== file || !this.candidate(file)) return;
		const parent = file.parent;
		if (!parent) return;
		const siblings = parent.children.filter(child => child !== file).map(child => child.name);
		const name = autoOrderedBinderName(file.name, siblings, file instanceof TFile ? file.extension : undefined, preferredPrefix);
		if (!name) return;
		const path = parent.path && parent.path !== '/' ? `${parent.path}/${name}` : name;
		if (this.host.lookup(path)) return;
		this.ownRenames.add(file);
		try { await this.host.rename(file, path); }
		finally { this.ownRenames.delete(file); }
	}
}
