import type { AtlasSummary, MapSummary } from './maps-storage-summary';

/** One map file that passed the full check, as it was then: where it lay, its size and date, which code checked it, and what the catalog needs of it. */
export interface MapCheck { path: string; mtime: number; size: number; code: string; at: number; proof: string; summary: MapSummary | AtlasSummary; }
/** Where checks are kept between sessions. Any refusal means that they are not. */
export interface MapChecksStore {
	/** The checks of the files directly in or below one folder. */
	read(folder: string): Promise<unknown[]>;
	write(checks: readonly MapCheck[], gone: readonly string[]): Promise<void>;
	close(): void;
}
const READ_LIMIT = 3000;
const parent = (path: string) => path.slice(0, path.lastIndexOf('/'));
/** Two FNV-1a lanes: enough to notice a damaged entry; not a security boundary. */
function proofOf(check: Omit<MapCheck, 'proof' | 'at'>): string {
	const text = JSON.stringify([check.code, check.path, check.mtime, check.size, check.summary]); let a = 0x811c9dc5, b = 0x9e3779b9;
	for (let i = 0; i < text.length; i++) { const code = text.charCodeAt(i); a = Math.imul(a ^ code, 0x01000193); b = Math.imul(b ^ code, 0x5bd1e995) ^ b >>> 13; }
	return `${text.length}:${a >>> 0}:${b >>> 0}`;
}

/** Results of the full map check, remembered between sessions on this device. Never an authority: an entry only stands in for reading a
 * file whose path, size and date are unchanged since the same code checked it, and that map is still read and checked in full when it is opened.
 * Whatever is missing, damaged, late or refused is checked again. `started` is false while Obsidian announces the existing files of the vault. */
export class MapsChecks {
	private held = new Map<string, MapCheck>();
	/** Handed out while the vault's files were still being announced: still good, and no longer needed once that is over. */
	private claimed = new Set<string>();
	private folders = new Map<string, Promise<void>>();
	private ready = new Set<string>();
	/** Changed in this session: only a check made after the change counts, whatever the file's size and date say. */
	private touched = new Set<string>();
	private put = new Map<string, MapCheck>();
	private gone = new Set<string>();
	private flushing = false;
	private off = false;
	constructor(private code: string, private store: MapChecksStore, private started: () => boolean = () => true) {}
	loaded(folder: string): boolean { return this.off || this.ready.has(folder); }
	load(folder: string): Promise<void> {
		let task = this.folders.get(folder);
		if (!task) { task = this.read(folder).finally(() => { this.ready.add(folder); }); this.folders.set(folder, task); }
		return task;
	}
	private async read(folder: string): Promise<void> {
		let timer = 0;
		try {
			const late = new Promise<null>(resolve => { timer = window.setTimeout(() => resolve(null), READ_LIMIT); });
			const found = await Promise.race([this.store.read(folder), late]);
			if (!found) { this.stop(); return; }
			if (!this.off) for (const item of found) {
				const check = item as MapCheck, path = check?.path;
				if (typeof path !== 'string' || parent(path) !== folder) continue;
				let sound = false; try { sound = check.code === this.code && check.summary.path === path && check.proof === proofOf(check); } catch { /* Damaged. */ }
				if (sound) this.held.set(path, check); else this.forget(path);
			}
		} catch { this.stop(); }
		finally { window.clearTimeout(timer); }
	}
	/** The remembered result for exactly this file. The catalog holds it from then on; only while the vault's files are still being announced may it be asked for again. */
	recall(path: string, mtime: number, size: number): MapSummary | AtlasSummary | null {
		const check = this.held.get(path); if (!check) return null;
		if (this.touched.has(path) || check.mtime !== mtime || check.size !== size) return null;
		if (this.started()) this.held.delete(path); else this.claimed.add(path);
		return check.summary;
	}
	/** Only for a file whose full check has just succeeded. */
	remember(path: string, mtime: number, size: number, summary: MapSummary | AtlasSummary): void {
		if (this.off) return;
		this.held.delete(path); this.touched.delete(path); this.gone.delete(path);
		const check = { path, mtime, size, code: this.code, summary };
		this.put.set(path, { ...check, at: Date.now(), proof: proofOf(check) }); this.schedule();
	}
	forget(path: string): void { if (this.off) return; this.held.delete(path); this.put.delete(path); this.gone.add(path); this.schedule(); }
	changed(path: string): void { if (path.endsWith('.json') && this.started()) this.touched.add(path); }
	/** Every file of the folder was looked up: what is left belongs to files that are gone, changed or no longer valid. */
	settle(folder: string): void {
		if (!this.started()) return;
		for (const path of [...this.held.keys()]) if (parent(path) === folder) { if (this.claimed.delete(path)) this.held.delete(path); else this.forget(path); }
	}
	private schedule(): void {
		if (this.flushing) return; this.flushing = true;
		void Promise.resolve().then(() => { this.flushing = false; this.flush(); });
	}
	private flush(): void {
		if (this.off || !this.put.size && !this.gone.size) return;
		const checks = [...this.put.values()], gone = [...this.gone]; this.put.clear(); this.gone.clear();
		this.store.write(checks, gone).catch(() => { this.stop(); });
	}
	private stop(): void { if (this.off) return; this.off = true; this.held.clear(); this.claimed.clear(); this.put.clear(); this.gone.clear(); this.touched.clear(); this.store.close(); }
	dispose(): void { this.flush(); this.stop(); }
}
