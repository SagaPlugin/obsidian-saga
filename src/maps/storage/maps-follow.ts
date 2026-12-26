import type { MapsChange, MapsStorage } from './maps-storage';
import type { MapsOwnerScope } from './maps-owner';
import type { FollowChild, FollowResult } from '../workers/maps-follow-work';
import type { FollowRequest } from '../workers/maps-follow-worker-entry';
import { MAPS_FOLLOW_WORKER_SOURCE } from '../workers/maps-follow-worker-source';

/** Computes one parent's hand-down away from the interface. Closed after each turn. */
export interface FollowRunner {
	begin(content: string): Promise<FollowChild[]>;
	take(objectId: string, content: string, paths: { parent: string; child: string }, expand: boolean): Promise<FollowResult | null>;
	close(): void;
}
/** The production runner: one worker for one turn. Null where workers are unavailable; the work is never moved onto the interface instead. */
export function followWorker(): FollowRunner | null {
	if (!MAPS_FOLLOW_WORKER_SOURCE || typeof Worker !== 'function' || typeof URL.createObjectURL !== 'function') return null;
	let worker: Worker; const url = URL.createObjectURL(new Blob([MAPS_FOLLOW_WORKER_SOURCE], { type: 'text/javascript' }));
	try { worker = new Worker(url); } catch { URL.revokeObjectURL(url); return null; }
	let sequence = 0, failed: Error | null = null; const pending = new Map<number, { resolve: (value: never) => void; reject: (error: Error) => void }>();
	const fail = (error: Error) => { failed = error; for (const job of pending.values()) job.reject(error); pending.clear(); };
	worker.onmessage = (event: MessageEvent<{ id: number; result?: unknown; error?: string }>) => {
		const job = pending.get(event.data.id); if (!job) return; pending.delete(event.data.id);
		if (typeof event.data.error === 'string') job.reject(new Error(event.data.error)); else job.resolve(event.data.result as never);
	};
	worker.onerror = event => { event.preventDefault?.(); fail(new Error(event.message || 'The maps worker stopped.')); };
	const ask = <T>(request: FollowRequest extends infer R ? R extends { id: number } ? Omit<R, 'id'> : never : never) => new Promise<T>((resolve, reject) => {
		if (failed) { reject(failed); return; } const id = ++sequence; pending.set(id, { resolve: resolve, reject }); worker.postMessage({ ...request, id });
	});
	return { begin: content => ask<FollowChild[]>({ kind: 'begin', content }), take: (objectId, content, paths, expand) => ask<FollowResult | null>({ kind: 'take', objectId, content, paths, expand }),
		close: () => { worker.onmessage = null; worker.onerror = null; worker.terminate(); URL.revokeObjectURL(url); fail(new Error('Closed.')); } };
}
const SETTLE_MS = 1500, RETRY_MS = 400;

/** Linked child maps follow the places, natural areas and roads of a parent map on their own, after it was saved.
 *
 * Only what **Sync from parent** takes without any ground is taken here, by the same plan, and what the author pinned, named
 * or linked on a child stays. Everything is computed in a worker from the stored texts; the store then writes the two texts
 * in one guarded transaction (`followLinked`). A map that someone is editing is neither read past nor written: its turn
 * waits until that edit ends. Whatever cannot be taken this way keeps its review and its button. */
export class MapsFollower {
	/** Paths of saved maps whose child maps may have something to take. */
	private readonly queue = new Set<string>();
	/** What each open parent last handed down, so that a save of its views alone starts nothing. */
	private readonly seen = new Map<string, string>();
	private timer: number | null = null;
	private running = false;
	private disposed = false;
	private readonly unsubscribe: () => void;
	/** Why the last turn ended early, for diagnosis. The link itself shows what is left. */
	lastFailure = '';
	constructor(private readonly store: MapsStorage, private readonly owner: () => MapsOwnerScope | null,
		/** Whether a leaf is editing, generating or saving this map now. */ private readonly occupied: (mapId: string) => boolean, private readonly runner: () => FollowRunner | null = followWorker) {
		this.unsubscribe = store.subscribe(change => this.changed(change));
	}
	private changed(change?: MapsChange): void {
		if (this.disposed || !change || change.following || change.reason !== 'write' && change.reason !== 'synchronize') return;
		// A child that has just followed may be the parent of others; its own parent has nothing new to say.
		for (const path of change.followed ? [change.followed.childPath] : change.paths) this.queue.add(path);
		this.schedule(SETTLE_MS);
	}
	/** An edit ended: a turn that waited for it may go on. */
	idle(): void { if (this.queue.size && !this.running && this.timer === null) this.schedule(RETRY_MS); }
	private schedule(delay: number): void {
		if (this.disposed) return; if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => { this.timer = null; void this.run(); }, delay);
	}
	private async run(): Promise<void> {
		if (this.running || this.disposed) return; this.running = true;
		try {
			// One pass over what waits now. A path put back because its map is in use stays for `idle`.
			for (const path of [...this.queue]) {
				const owner = this.owner(); if (this.disposed) return;
				this.queue.delete(path); if (!owner || path.slice(0, path.lastIndexOf('/')) !== owner.folder) continue;
				try { if (!await this.follow(owner, path)) this.queue.add(path); } catch (error) { this.lastFailure = error instanceof Error ? error.message : String(error); }
			}
		} finally { this.running = false; }
	}
	/** Whether this parent is done; false when one of its maps is in use and it has to come back. */
	private async follow(owner: MapsOwnerScope, path: string): Promise<boolean> {
		const read = await this.store.followSource(owner, path); if (!read) return true;
		if (this.occupied(read.mapId)) return false;
		if (read.handed !== null && this.seen.get(read.mapId) === read.handed) return true;
		const runner = this.runner(); if (!runner) return true;
		try {
			let content = read.content, waits = false; const current = () => !this.disposed && JSON.stringify(this.owner()) === JSON.stringify(owner);
			for (const link of await runner.begin(content)) {
				if (!current()) return true;
				const child = await this.store.followSource(owner, null, link.childMapId); if (!child) continue;
				if (this.occupied(link.childMapId)) { waits = true; continue; }
				const taken = await runner.take(link.objectId, child.content, { parent: path, child: child.path }, this.store.retains(link.childMapId)); if (!taken) continue;
				const free = () => current() && !this.occupied(read.mapId) && !this.occupied(link.childMapId);
				// The worker goes on from what it made. If that was not stored, the next turn starts again from the files.
				if (!free() || !await this.store.followLinked(owner, { objectId: link.objectId, parent: { mapId: read.mapId, path, before: content, after: taken.parent }, child: { mapId: link.childMapId, path: child.path, before: child.content, after: taken.child }, status: taken.status, around: taken.around }, free)) return false;
				content = taken.parent.content;
			}
			if (!waits && read.handed !== null) this.seen.set(read.mapId, read.handed); return !waits;
		} finally { runner.close(); }
	}
	dispose(): void { this.disposed = true; if (this.timer !== null) window.clearTimeout(this.timer); this.timer = null; this.queue.clear(); this.seen.clear(); this.unsubscribe(); }
}
