import { get, writable } from 'svelte/store';
import { createNameGeneratorSession } from '../core/store';
import { loadNameLists, type NameListLoadResult } from './name-generator-data';
import { DEFAULT_NAME_OPTIONS, generateNameBatch, canGenerateWithoutLists, type IndividualList, type NameGeneratorOptions, type NameGenerationBatch } from './name-generator';

export interface NameDataset {
    revision: number;
    status: 'idle' | 'loading' | 'ready' | 'error' | 'disposed';
    lists: IndividualList[];
    message: string;
    emptyFiles?: string[];
}
type Loader = (path: string, signal: AbortSignal) => Promise<IndividualList[] | NameListLoadResult>;

/** One plugin-lifetime owner. Construction and path edits with no consumers do no I/O. */
export class NameGeneratorController {
    readonly session = createNameGeneratorSession();
    readonly dataset = writable<NameDataset>({ revision: 0, status: 'idle', lists: [], message: '' });
    private revision = 0;
    private disposed = false;
    private timer?: number;
    private pending?: { revision: number; promise: Promise<void>; abort: AbortController };
    private consumers = new Set<() => void>();

    constructor(private path: string, private readonly loader: Loader = loadNameLists,
        private readonly debounceMs = 300) {}

    get isDisposed(): boolean { return this.disposed; }

    attach(close: () => void): () => void {
        if (this.disposed) return () => {};
        this.consumers.add(close);
        void this.ensureLoaded();
        return () => this.consumers.delete(close);
    }

    /** Invalidate immediately; debounce only the subsequent read. Settings persistence is separate. */
    setPath(path: string): void {
        if (this.disposed) return;
        this.path = path;
        this.revision++;
        this.pending?.abort.abort();
        this.pending = undefined;
        if (this.timer !== undefined) window.clearTimeout(this.timer);
        this.dataset.set({ revision: this.revision, status: 'idle', lists: [], message: '' });
        this.timer = window.setTimeout(() => {
            this.timer = undefined;
            if (this.consumers.size) void this.ensureLoaded();
        }, this.debounceMs);
    }

    ensureLoaded(): Promise<void> {
        if (this.disposed || this.timer !== undefined) return Promise.resolve();
        if (this.pending) return this.pending.promise;
        if (get(this.dataset).status !== 'idle') return Promise.resolve();
        const revision = this.revision;
        const path = this.path.trim();
        if (!path) {
            this.dataset.set({ revision, status: 'error', lists: [], message: 'Choose an external CSV folder in Saga settings.' });
            return Promise.resolve();
        }
        const abort = new AbortController();
        this.dataset.set({ revision, status: 'loading', lists: [], message: 'Loading name lists…' });
        const promise = Promise.resolve().then(() => {
            abort.signal.throwIfAborted();
            return this.loader(path, abort.signal);
        }).then(result => {
            if (this.disposed || revision !== this.revision) return;
            const { lists, emptyFiles } = Array.isArray(result) ? { lists: result, emptyFiles: [] } : result;
            this.dataset.set({ revision, status: 'ready', lists, emptyFiles, message: lists.length ? '' : 'No nonempty CSV name lists found in this folder.' });
        }, (error: unknown) => {
            if (this.disposed || revision !== this.revision) return;
            this.dataset.set({ revision, status: 'error', lists: [],
                message: `Unable to load name lists: ${error instanceof Error ? error.message : String(error)}` });
        }).finally(() => {
            if (this.pending?.revision === revision) this.pending = undefined;
        });
        this.pending = { revision, promise, abort };
        return promise;
    }

    /** Explicit refresh; no watcher or per-open reads. Repeated loading clicks coalesce. */
    reload(): Promise<void> {
        if (this.disposed) return Promise.resolve();
        if (this.pending) return this.pending.promise;
        this.setPath(this.path);
        if (this.timer !== undefined) window.clearTimeout(this.timer);
        this.timer = undefined;
        return this.ensureLoaded();
    }

    dispose(): void {
        if (this.disposed) return;
        this.disposed = true;
        this.revision++;
        if (this.timer !== undefined) window.clearTimeout(this.timer);
        this.timer = undefined;
        this.pending?.abort.abort();
        this.pending = undefined;
        for (const close of [...this.consumers]) close();
        this.consumers.clear();
        this.dataset.set({ revision: this.revision, status: 'disposed', lists: [], message: '' });
        this.session.set({ options: { ...DEFAULT_NAME_OPTIONS }, batch: null });
    }
}

/** Per-modal snapshot: option edits update only their own session field, never another open form. */
export class NameGeneratorForm {
    readonly options: NameGeneratorOptions;
    batch: NameGenerationBatch | null;
    get results(): string[] { return this.batch?.names ?? []; }
    readonly source = writable<{ dataset: NameDataset; selected: Set<string> }>({
        dataset: { revision: -1, status: 'idle', lists: [], message: '' }, selected: new Set(),
    });
    private unsubscribe: () => void;
    private closed = false;

    constructor(private readonly controller: NameGeneratorController) {
        const session = get(controller.session);
        this.options = { ...session.options };
        this.batch = session.batch ? { ...session.batch, names: [...session.batch.names], options: { ...session.batch.options } } : null;
        this.unsubscribe = controller.dataset.subscribe(dataset => {
            this.source.set({ dataset, selected: new Set(dataset.lists.map(list => list.id)) });
        });
    }

    edit<K extends keyof NameGeneratorOptions>(key: K, value: NameGeneratorOptions[K]): void {
        if (this.closed) return;
        this.options[key] = value;
        this.controller.session.update(session => ({ ...session, options: { ...session.options, [key]: value } }));
    }

    select(id: string, checked: boolean): void {
        if (this.closed) return;
        this.source.update(state => {
            const selected = new Set(state.selected);
            if (checked) selected.add(id); else selected.delete(id);
            return { ...state, selected };
        });
    }

    selectAll(checked: boolean): void {
        if (this.closed) return;
        this.source.update(state => ({ ...state, selected: new Set(checked ? state.dataset.lists.map(list => list.id) : []) }));
    }

    generate(): string[] | null {
        const { dataset, selected } = get(this.source);
        const current = get(this.controller.dataset);
        if (this.closed || current.status === 'disposed' || current !== dataset
            || (!canGenerateWithoutLists(this.options) && dataset.status !== 'ready')) return null;
        this.batch = { ...generateNameBatch(dataset.lists, selected, this.options),
            sourceRevision: dataset.revision, selectedListIds: [...selected] };
        this.controller.session.update(session => ({ ...session, batch: this.batch }));
        return this.results;
    }

    reload(): void { if (!this.closed) void this.controller.reload(); }

    dispose(): void {
        this.closed = true;
        this.unsubscribe();
        this.source.set({ dataset: { revision: -1, status: 'disposed', lists: [], message: '' }, selected: new Set() });
        this.batch = null;
    }
}
