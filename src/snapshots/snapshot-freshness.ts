/**
 * The restructuring-session freshness rule for comparison consumers (docs/architecture.md › Comparison foundation). While a split,
 * merge, Undo or recovery runs, results are withdrawn and intermediate vault/document events are ignored; once it
 * settles the consumer recomputes exactly once. Generations let a consumer discard any result computed against
 * an earlier state. Independent consumers (each leaf, each historical choice) hold their own gate.
 */
export interface RestructuringSessionLike {
	readonly busy: boolean;
	subscribe(listener: (busy: boolean) => void): () => void;
}

export class ComparisonFreshness {
	private current = 0;
	private suspendedNow: boolean;
	private unsubscribe: (() => void) | null;

	constructor(session: RestructuringSessionLike, private onChange: (state: 'withdraw' | 'recompute') => void,
		private interrupted: () => boolean = () => false) {
		this.suspendedNow = session.busy;
		// `subscribe` reports a running session at once; that is the same withdrawal, not a new one.
		this.unsubscribe = session.subscribe(busy => {
			if (busy === this.suspendedNow) return;
			this.suspendedNow = busy;
			this.current++;
			this.onChange(busy ? 'withdraw' : 'recompute');
		});
	}

	/** True while a restructuring runs: publish nothing, ignore its events. */
	get suspended(): boolean { return this.suspendedNow; }
	/** The book has interrupted restructuring work awaiting review; disclose it beside results. */
	get pendingInterrupted(): boolean { return this.interrupted(); }

	/** A token for work about to start; `accepts` it only if nothing invalidated it meanwhile. */
	token(): number { return this.current; }
	accepts(token: number): boolean { return !this.suspendedNow && token === this.current && this.unsubscribe !== null; }
	/** Invalidates outstanding work for any other reason (edit, reload, identity or archive change). */
	invalidate(): void { this.current++; }

	dispose(): void { this.unsubscribe?.(); this.unsubscribe = null; this.current++; }
}
