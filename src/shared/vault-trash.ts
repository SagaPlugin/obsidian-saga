import type { App, TAbstractFile } from 'obsidian';

/** The entry could not be deleted and is still in the vault at `path`. */
export class VaultTrashError extends Error {
	constructor(readonly path: string) {
		super(`Could not move ${path} to the trash; it is still in the vault.`);
		this.name = 'VaultTrashError';
	}
}

/**
 * Deletes through `FileManager.trashFile`, honoring the user's Deleted files setting, and rejects unless the
 * entry is gone. Obsidian 1.15 resolves `false` (after its own notice) when system trash fails and no longer falls
 * back to `.trash`; earlier versions resolve `undefined`. The bundled typings still declare `Promise<void>`, so
 * the result is read as `unknown`, and an explicit `false` or a still-indexed entry are both failures. Never
 * retries with another trash policy or a permanent delete.
 */
export async function trashVaultEntry(app: App, file: TAbstractFile): Promise<void> {
	const path = file.path;
	const result: unknown = await app.fileManager.trashFile(file);
	if (result === false || app.vault.getAbstractFileByPath(path) === file) throw new VaultTrashError(path);
}
