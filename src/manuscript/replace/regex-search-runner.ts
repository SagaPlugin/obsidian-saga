// Regular expressions run only in a worker: a main-thread RegExp cannot be interrupted, so a pathological pattern
// would freeze the writing surface. One search runs at a time; a newer search, a cancellation or the time limit
// terminates the worker outright. Without a worker (the regression harness, or a failed start) regex search is
// unavailable rather than run unbounded on the main thread.
import { REGEX_SEARCH_WORKER_SOURCE } from './regex-search-worker-source';
import type { RegexSearchRequest, RegexSearchResult } from './replace-text';

export const REGEX_TIME_LIMIT_MS = 1500;

export type RegexFailure = 'timeout' | 'invalid' | 'unavailable' | 'cancelled';
export class RegexSearchError extends Error {
	constructor(message: string, readonly kind: RegexFailure) { super(message); }
}

export interface RegexSearchRunner {
	search(request: RegexSearchRequest): Promise<RegexSearchResult>;
	cancel(): void;
	dispose(): void;
}

interface Pending { id: number; resolve(value: RegexSearchResult): void; reject(error: Error): void; timer: number }

export class WorkerRegexSearch implements RegexSearchRunner {
	private worker: Worker | null = null;
	private url = '';
	private sequence = 0;
	private pending: Pending | null = null;
	private disposed = false;

	search(request: RegexSearchRequest): Promise<RegexSearchResult> {
		this.cancel();
		if (this.disposed) return Promise.reject(new RegexSearchError('Find is closed.', 'cancelled'));
		if (!REGEX_SEARCH_WORKER_SOURCE || typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function')
			return Promise.reject(new RegexSearchError('Regular expressions need a background worker, which is unavailable.', 'unavailable'));
		let worker: Worker;
		try {
			this.url ||= URL.createObjectURL(new Blob([REGEX_SEARCH_WORKER_SOURCE], { type: 'text/javascript' }));
			worker = this.worker ??= new Worker(this.url);
		} catch {
			return Promise.reject(new RegexSearchError('The regular-expression worker could not start.', 'unavailable'));
		}
		const id = ++this.sequence;
		return new Promise<RegexSearchResult>((resolve, reject) => {
			const timer = window.setTimeout(() => {
				if (this.pending?.id !== id) return;
				this.pending = null;
				this.stopWorker();
				reject(new RegexSearchError(`The regular expression took longer than ${(REGEX_TIME_LIMIT_MS / 1000).toLocaleString()} s and was stopped.`, 'timeout'));
			}, REGEX_TIME_LIMIT_MS);
			this.pending = { id, resolve, reject, timer };
			worker.onmessage = (event: MessageEvent<{ id: number; result?: RegexSearchResult; error?: string }>) => {
				const current = this.pending;
				if (!current || event.data.id !== current.id) return;
				this.pending = null;
				window.clearTimeout(current.timer);
				if (event.data.result) current.resolve(event.data.result);
				else current.reject(new RegexSearchError(event.data.error ?? 'Invalid regular expression.', 'invalid'));
			};
			worker.onerror = event => {
				event.preventDefault?.();
				const current = this.pending;
				this.pending = null;
				this.stopWorker();
				if (current) { window.clearTimeout(current.timer); current.reject(new RegexSearchError('The regular-expression worker failed.', 'unavailable')); }
			};
			try { worker.postMessage({ id, request }); }
			catch {
				this.pending = null;
				window.clearTimeout(timer);
				this.stopWorker();
				reject(new RegexSearchError('The search text could not be sent to the regular-expression worker.', 'unavailable'));
			}
		});
	}

	/** Stop the running search, if any; its promise rejects as cancelled. */
	cancel(): void {
		const current = this.pending;
		if (!current) return;
		this.pending = null;
		window.clearTimeout(current.timer);
		// A running RegExp cannot be interrupted; only terminating the worker stops it.
		this.stopWorker();
		current.reject(new RegexSearchError('The search was replaced.', 'cancelled'));
	}

	dispose(): void {
		this.cancel();
		this.disposed = true;
		this.stopWorker();
		if (this.url) URL.revokeObjectURL(this.url);
		this.url = '';
	}

	private stopWorker(): void {
		if (!this.worker) return;
		this.worker.onmessage = null;
		this.worker.onerror = null;
		this.worker.terminate();
		this.worker = null;
	}
}
