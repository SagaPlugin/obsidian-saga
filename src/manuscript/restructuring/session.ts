import { configuredPathContains } from '../../core/projects';

/**
 * One restructuring (or its undo/rollback) at a time per plugin lifetime. While it runs, the
 * central vault listeners leave the paths it owns to the journaled plan: Binder structural
 * refresh is batched, settings path maintenance, History/Knowledge rename maintenance, Planning
 * sync and automatic Binder ordering stand aside, and the plan's own records are written once.
 */
export class ManuscriptRestructuringSession {
	private readonly listeners = new Set<(busy: boolean) => void>();
	private paths: readonly string[] = [];
	private running = false;
	private disposed = false;

	get busy(): boolean { return this.running; }

	/** True for a path the running operation moves, creates or rewrites, including descendants of a moved folder. */
	owns(path: string): boolean {
		return this.running && this.paths.some(owned => configuredPathContains(owned, path));
	}

	async run<T>(paths: readonly string[], action: () => Promise<T>): Promise<T> {
		if (this.disposed) throw new Error('Saga is unloading.');
		if (this.running) throw new Error('Another manuscript restructuring is still running.');
		this.running = true; this.paths = [...paths];
		this.notify(true);
		try { return await action(); }
		finally {
			this.running = false; this.paths = [];
			this.notify(false);
		}
	}

	subscribe(listener: (busy: boolean) => void): () => void {
		this.listeners.add(listener);
		if (this.running) listener(true);
		return () => { this.listeners.delete(listener); };
	}

	private notify(busy: boolean) {
		for (const listener of [...this.listeners]) {
			try { listener(busy); } catch (error) { console.error('[Saga] Restructuring listener failed:', error); }
		}
	}

	dispose(): void { this.disposed = true; this.listeners.clear(); }
}
