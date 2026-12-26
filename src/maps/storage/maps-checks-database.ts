import type { MapCheck, MapChecksStore } from './maps-checks';

/** All vaults of this device together. The checks made longest ago go first. */
export const CHECKS_LIMIT = 2000;
const NAME = 'saga-maps-checks', STORE = 'checks';
const answer = <T>(request: IDBRequest<T>): Promise<T> => new Promise((resolve, reject) => { request.onsuccess = () => resolve(request.result); request.onerror = () => reject(request.error ?? new Error('Map checks are unavailable.')); });
/** Map checks in Obsidian's browser storage: on this device only, outside the vault, so neither sync nor a backup carries them. Safe to lose at any time. */
export class MapsChecksDatabase implements MapChecksStore {
	private opened: Promise<IDBDatabase> | null = null;
	private closed = false;
	/** `vault` keeps vaults apart, which share this storage. */
	constructor(private vault: string, private factory: IDBFactory | undefined = window.indexedDB) {}
	private open(): Promise<IDBDatabase> {
		return this.opened ??= new Promise((resolve, reject) => {
			if (!this.factory || this.closed) { reject(new Error('Map checks are unavailable.')); return; }
			const request = this.factory.open(NAME, 1);
			request.onupgradeneeded = () => { request.result.createObjectStore(STORE, { keyPath: ['vault', 'path'] }).createIndex('at', 'at'); };
			request.onerror = () => reject(request.error ?? new Error('Map checks are unavailable.'));
			request.onsuccess = () => {
				const database = request.result; database.onversionchange = () => database.close();
				if (this.closed) { database.close(); reject(new Error('Map checks are closed.')); } else resolve(database);
			};
		});
	}
	async read(folder: string): Promise<unknown[]> {
		const database = await this.open();
		// '0' is the character after '/'.
		return answer<unknown[]>(database.transaction(STORE).objectStore(STORE).getAll(IDBKeyRange.bound([this.vault, `${folder}/`], [this.vault, `${folder}0`], false, true)));
	}
	async write(checks: readonly MapCheck[], gone: readonly string[]): Promise<void> {
		const transaction = (await this.open()).transaction(STORE, 'readwrite'), store = transaction.objectStore(STORE);
		const done = new Promise<void>((resolve, reject) => { transaction.oncomplete = () => resolve(); transaction.onabort = transaction.onerror = () => reject(transaction.error ?? new Error('Map checks were not kept.')); });
		for (const path of gone) store.delete([this.vault, path]);
		for (const check of checks) store.put({ ...check, vault: this.vault });
		const count = store.count(); count.onsuccess = () => {
			let extra = count.result - CHECKS_LIMIT; if (extra <= 0) return;
			const oldest = store.index('at').openCursor(); oldest.onsuccess = () => { const cursor = oldest.result; if (cursor && extra-- > 0) { cursor.delete(); cursor.continue(); } };
		};
		return done;
	}
	/** Writes already begun are still completed. */
	close(): void { this.closed = true; void this.opened?.then(database => database.close(), () => {}); }
}
