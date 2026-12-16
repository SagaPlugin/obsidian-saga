import { TFile, TFolder, type Vault } from 'obsidian';
import { historyDigest, historyId, historyKeys, historyPath, newHistoryId, parseHistoryJson, requireHistory, sameHistoryOwner, validateHistoryOwner, type HistoryOwner } from '../lore-history-model';
import type { HistoryOwnerScope } from '../storage/lore-history-owner';

export interface HistorySurfaceDraft {
	kind: 'saga-lore-history-draft'; schemaVersion: 1; id: string; owner: HistoryOwner;
	path: string; historyId: string | null; source: string; revision: number;
	editor: 'configuration' | 'value'; payload: string;
}
export function parseHistorySurfaceDraft(source: string): HistorySurfaceDraft {
	const value = parseHistoryJson(source);
	historyKeys(value, ['kind', 'schemaVersion', 'id', 'owner', 'path', 'historyId', 'source', 'revision', 'editor', 'payload']);
	validateHistoryOwner(value.owner);
	requireHistory(value.kind === 'saga-lore-history-draft' && value.schemaVersion === 1 && historyId(value.id, 'draft') && historyPath(value.path)
		&& (value.historyId === null || historyId(value.historyId, 'history')) && typeof value.source === 'string' && Number.isSafeInteger(value.revision) && Number(value.revision) >= 0
		&& ['configuration', 'value'].includes(String(value.editor)) && typeof value.payload === 'string', 'Invalid retained History draft.');
	JSON.parse(value.payload);
	return value as unknown as HistorySurfaceDraft;
}
/** Recovery material only. Exact-byte guarded, per-draft serialized writes never
 * touch accepted states, native notes or plugin settings. No startup work. */
export class HistorySurfaceDrafts {
	private queues = new Map<string, Promise<void>>();
	private owned = new Map<string, string>();
	private readProofs = new WeakMap<HistorySurfaceDraft, string>();
	constructor(private vault: Vault, private removeFile: (file: TFile) => Promise<void>,
		private barrier: (owner: HistoryOwnerScope, action: (current: () => boolean) => Promise<void>) => Promise<void> = (_owner, action) => action(() => true)) {}
	create(owner: HistoryOwnerScope, path: string, source: string, revision: number, history: string | null, editor: HistorySurfaceDraft['editor']): HistorySurfaceDraft {
		return { kind: 'saga-lore-history-draft', schemaVersion: 1, id: newHistoryId('draft'), owner: { kind: owner.kind, id: owner.id }, path, source, revision, historyId: history, editor, payload: '{}' };
	}
	async list(owner: HistoryOwnerScope, path: string, history: string | null = null, includeOtherPaths = false): Promise<HistorySurfaceDraft[]> {
		const root = this.vault.getAbstractFileByPath(`${owner.folder}/drafts`); if (!root) return [];
		requireHistory(root instanceof TFolder, 'History drafts path needs repair.');
		const drafts: HistorySurfaceDraft[] = [];
		for (const entry of [...root.children]) {
			requireHistory(entry instanceof TFile && entry.extension === 'json', 'Unknown retained History draft.');
			const bytes = await this.vault.read(entry);
			let draft: HistorySurfaceDraft;
			try { draft = parseHistorySurfaceDraft(bytes); } catch (error) { throw new Error(`Retained History draft needs repair: ${entry.path}. ${error instanceof Error ? error.message : ''}`); }
			requireHistory(entry.name === `${draft.id}.json`, `Retained History draft filename needs repair: ${entry.path}.`);
			if (includeOtherPaths || draft.path === path || !!history && draft.historyId === history) {
				const digest = await historyDigest(bytes); drafts.push(draft); this.readProofs.set(draft, digest);
				if (!this.owned.has(entry.path) && !this.queues.has(entry.path)) this.remember(entry.path, digest);
			}
		}
		return drafts;
	}
	private remember(path: string, digest: string): void {
		this.owned.delete(path); this.owned.set(path, digest);
		for (const key of this.owned.keys()) { if (this.owned.size <= 256) break; if (!this.queues.has(key)) this.owned.delete(key); }
	}
	private queue(path: string, action: () => Promise<void>): Promise<void> {
		const task = (this.queues.get(path) ?? Promise.resolve()).catch(() => {}).then(action);
		this.queues.set(path, task);
		void task.finally(() => { if (this.queues.get(path) === task) this.queues.delete(path); }).catch(() => {});
		return task;
	}
	write(owner: HistoryOwnerScope, draft: HistorySurfaceDraft): Promise<void> {
		const bytes = JSON.stringify(draft, null, 2) + '\n'; parseHistorySurfaceDraft(bytes);
		requireHistory(sameHistoryOwner(owner, draft.owner), 'Foreign draft owner.');
		const path = `${owner.folder}/drafts/${draft.id}.json`;
		return this.queue(path, () => this.barrier(owner, async current => {
			for (const folder of [owner.folder, `${owner.folder}/drafts`]) {
				requireHistory(current(), 'Draft owner changed.');
				if (!this.vault.getAbstractFileByPath(folder)) await this.vault.createFolder(folder);
				requireHistory(current() && this.vault.getAbstractFileByPath(folder) instanceof TFolder, 'Draft folder changed.');
			}
			const expected = this.owned.get(path) ?? null, file = this.vault.getAbstractFileByPath(path);
			const before = file instanceof TFile ? await this.vault.read(file) : null;
			if (expected !== null) requireHistory(before !== null && await historyDigest(before) === expected, 'Draft changed externally; original retained.');
			try {
				if (expected === null) { requireHistory(!file && current(), 'Draft destination already exists.'); await this.vault.create(path, bytes); }
				else { requireHistory(file instanceof TFile && this.vault.getAbstractFileByPath(path) === file, 'Retained draft disappeared.'); await this.vault.process(file, content => { requireHistory(content === before && current(), 'Draft changed externally; original retained.'); return bytes; }); }
			} catch (error) { const observed = this.vault.getAbstractFileByPath(path); if (!(observed instanceof TFile) || file && observed !== file || await this.vault.read(observed) !== bytes) throw error; }
			const saved = this.vault.getAbstractFileByPath(path); requireHistory(saved instanceof TFile && await this.vault.read(saved) === bytes, 'Draft was not durably verified.'); this.remember(path, await historyDigest(bytes)); this.readProofs.delete(draft);
		}));
	}
	remove(owner: HistoryOwnerScope, draft: HistorySurfaceDraft): Promise<void> {
		const path = `${owner.folder}/drafts/${draft.id}.json`;
		return this.queue(path, () => this.barrier(owner, async current => {
			const file = this.vault.getAbstractFileByPath(path); if (!file) return;
			requireHistory(file instanceof TFile, 'Draft path is not a file.'); const before = await this.vault.read(file);
			requireHistory(await historyDigest(before) === (this.readProofs.get(draft) ?? this.owned.get(path)) && await this.vault.read(file) === before && current() && this.vault.getAbstractFileByPath(path) === file, 'Draft changed; retained for review.');
			await this.removeFile(file); this.owned.delete(path);
		}));
	}
	/** After the draft's change was committed. A draft that cannot be removed stays as recovery material and is
	 * reported as a warning (null when removed), never as a failed save. */
	async removeAfterCommit(owner: HistoryOwnerScope, draft: HistorySurfaceDraft): Promise<string | null> {
		try { await this.remove(owner, draft); return null; }
		catch (error) { return `Saved, but its retained draft was kept: ${error instanceof Error ? error.message : String(error)} Discard it from the retained drafts later.`; }
	}
}
