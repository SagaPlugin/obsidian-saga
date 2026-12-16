export type LinkJobMode = 'automatic' | 'manual';
export interface LinkJobState {
	status: 'idle' | 'running' | 'waiting' | 'paused' | 'cancelled' | 'complete';
	mode: LinkJobMode; processed: number; total: number; current: string | null;
}
export interface LinkJobContext { valid: () => boolean; yield: () => Promise<boolean>; mode: LinkJobMode; }
export const LINK_IDLE_MS = 1500;

/** Single file-granular queue. Invalidated files restart from their beginning. */
export class LoreLinkJob {
	private pending = new Map<string, number>();
	private completed = new Set<string>();
	private listeners = new Set<(state: Readonly<LinkJobState>) => void>();
	private epoch = 0;
	private pausedEpoch: number | undefined;
	private cancellations = 0;
	private timer: number | undefined;
	private running = false;
	private disposed = false;
	private state: LinkJobState = { status: 'idle', mode: 'automatic', processed: 0, total: 0, current: null };
	constructor(private execute: (path: string, context: LinkJobContext) => Promise<'done' | 'defer'>,
		private failure: (path: string, error: unknown) => void,
		private enabled: () => boolean,
		private yieldTask: () => Promise<void> = () => new Promise(resolve => window.setTimeout(resolve, 10))) {}
	get progress(): Readonly<LinkJobState> { return { ...this.state }; }
	get cancellationVersion(): number { return this.cancellations; }
	subscribe(listener: (state: Readonly<LinkJobState>) => void): () => void {
		this.listeners.add(listener); listener(this.progress); return () => this.listeners.delete(listener);
	}
	enqueue(paths: readonly string[], mode: LinkJobMode, delay = 0): void {
		if (this.disposed || (mode === 'automatic' && !this.enabled())) return;
		if (mode !== this.state.mode && ['running', 'waiting', 'paused'].includes(this.state.status)) return;
		if (['idle', 'complete', 'cancelled'].includes(this.state.status)) {
			this.completed.clear(); this.state.mode = mode; this.state.status = 'waiting';
		}
		for (const path of paths) { this.pending.set(path, Date.now() + delay); this.completed.delete(path); }
		this.notify(); this.schedule();
	}
	startManual(paths: readonly string[]): void { this.cancel(); this.enqueue(paths, 'manual'); }
	pause(): void {
		if (!['running', 'waiting'].includes(this.state.status)) return;
		if (this.pausedEpoch === undefined || !this.running) this.pausedEpoch = this.epoch;
		++this.epoch; this.state.status = 'paused'; this.clearTimer(); this.notify();
	}
	resume(): void {
		if (this.state.status !== 'paused') return;
		this.state.status = 'waiting'; this.notify(); this.schedule();
	}
	cancel(): void {
		++this.epoch; ++this.cancellations; this.pausedEpoch = undefined; this.pending.clear(); this.completed.clear(); this.clearTimer();
		this.state.status = 'cancelled'; this.state.current = null; this.notify();
	}
	dispose(): void { this.cancel(); this.disposed = true; this.listeners.clear(); }
	private clearTimer(): void { if (this.timer !== undefined) window.clearTimeout(this.timer); this.timer = undefined; }
	private notify(): void {
		this.state.processed = this.completed.size;
		this.state.total = new Set([...this.completed, ...this.pending.keys(), ...(this.state.current ? [this.state.current] : [])]).size;
		for (const listener of this.listeners) listener(this.progress);
	}
	private schedule(): void {
		if (this.running || this.disposed || ['paused', 'cancelled'].includes(this.state.status)) return;
		this.clearTimer();
		if (!this.pending.size) { this.state.status = 'complete'; this.notify(); return; }
		let earliest = Infinity;
		for (const due of this.pending.values()) earliest = Math.min(earliest, due);
		this.timer = window.setTimeout(() => { this.timer = undefined; void this.run(); }, Math.max(10, earliest - Date.now()));
	}
	private async run(): Promise<void> {
		if (this.running || this.disposed || this.state.status === 'paused') return;
		if (this.state.mode === 'automatic' && !this.enabled()) { this.cancel(); return; }
		const entry = [...this.pending].find(([, due]) => due <= Date.now());
		if (!entry) { this.schedule(); return; }
		const [path] = entry, epoch = this.epoch, mode = this.state.mode;
		this.pending.delete(path); this.state.current = path; this.state.status = 'running'; this.running = true; this.notify();
		const valid = () => !this.disposed && epoch === this.epoch && (mode === 'manual' || this.enabled());
		const context: LinkJobContext = { mode, valid, yield: async () => { await this.yieldTask(); return valid(); } };
		let outcome: 'done' | 'defer' = 'defer';
		try { outcome = await this.execute(path, context); }
		catch (error) { if (valid()) { this.failure(path, error); outcome = 'done'; } }
		finally {
			this.running = false;
			if (valid()) {
				if (outcome === 'defer') this.pending.set(path, Date.now() + LINK_IDLE_MS);
				else if (!this.pending.has(path)) this.completed.add(path);
			} else if (this.pausedEpoch === epoch) {
				// Pause/resume can both happen while an async read is still in flight.
				this.pending = new Map([[path, Date.now()], ...this.pending]);
			}
			if (this.state.current === path) this.state.current = null;
			this.pausedEpoch = undefined;
			if (this.state.status === 'running') this.state.status = 'waiting';
			this.notify(); this.schedule();
		}
	}
}
