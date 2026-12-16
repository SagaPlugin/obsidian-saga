/** One dialog and publication per plugin lifetime. Binder leaves share their existing structural batch. */
export class ScrivenerImportSession {
	private controller: AbortController | null = null;
	private closeDialog: (() => void) | null = null;
	private readonly listeners = new Set<(busy: boolean) => void>();
	private publishing = false;
	private paths: ReadonlySet<string> | undefined;
	private disposed = false;

	open(close: () => void) {
		if (this.disposed || this.controller) throw new Error('A Scrivener import is already open or Saga is unloading.');
		this.closeDialog = close;
		return this.controller = new AbortController();
	}
	release(controller: AbortController) {
		if (this.controller !== controller) return;
		this.closeDialog = null; this.controller = null;
	}
	ownsCreation(path: string): boolean { return this.paths?.has(path) ?? false; }
	setPublishing(busy: boolean, paths?: ReadonlySet<string>) {
		this.paths = paths;
		if (this.publishing === busy) return;
		this.publishing = busy;
		for (const notify of this.listeners) notify(busy);
	}
	subscribe(listener: (busy: boolean) => void) {
		this.listeners.add(listener);
		if (this.publishing) listener(true);
		return () => { this.listeners.delete(listener); };
	}
	dispose() {
		this.disposed = true; this.controller?.abort(); this.closeDialog?.(); this.setPublishing(false); this.listeners.clear();
	}
}
