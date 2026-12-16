import { TFile, TFolder, type App } from 'obsidian';
import { configuredPathKey } from '../core/projects';
import { trashVaultEntry } from './vault-trash';

export function validMarkdownTitle(title: string): boolean {
	const value = title.trim();
	return !!value && value === title && value !== '.' && value !== '..' && !/[\\/:*?"<>|]/u.test(value)
		&& ![...value].some(character => character.charCodeAt(0) < 32)
		&& !/[. ]$/u.test(value) && !/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])$/iu.test(value);
}

/**
 * Returns the folder at `path`, creating it when missing (one level; the parent must exist). A file in the way
 * is refused rather than replaced; `purpose` names what Saga stores there, for that message.
 */
export async function ensureVaultFolder(app: App, path: string, purpose: string): Promise<TFolder> {
	let entry = app.vault.getAbstractFileByPath(path);
	if (entry instanceof TFile) throw new Error(`${path} is a file; rename it so Saga can store ${purpose} there.`);
	if (!(entry instanceof TFolder)) {
		try { await app.vault.createFolder(path); }
		catch (error) {
			entry = app.vault.getAbstractFileByPath(path);
			if (!(entry instanceof TFolder)) throw error;
		}
		entry = app.vault.getAbstractFileByPath(path);
	}
	if (!(entry instanceof TFolder)) throw new Error(`Could not create ${path}.`);
	return entry;
}

export interface SafeFileCreateInput {
	destinationPath: string;
	finalPath: string;
	content: string;
	pendingPrefix: string;
	unavailableMessage?: string;
	/** History creation journals own this exact temporary path and its recovery. */
	journalPendingPath?: string;
	publicationGuard?: () => boolean;
	validateBeforeRename: () => Promise<void> | void;
}

/**
 * Renaming moves a metadata-cache entry, but the `.tmp` file never had one (Obsidian parses Markdown only), so
 * Obsidian would not index the final note (Properties, Bases, link cache) until it is edited or the vault
 * reloads. One same-content write is a normal modify that makes Obsidian index it; skipped when the note
 * already has a cache entry or already changed.
 */
async function ensureIndexed(app: App, file: TFile, content: string): Promise<void> {
	try {
		if (!/\.md$/iu.test(file.path) || app.metadataCache.getFileCache(file)) return;
		if (await app.vault.read(file) === content) await app.vault.modify(file, content);
	} catch { /* The note exists; its next edit indexes it. */ }
}

/** Creates complete content under a temporary name, revalidates, then performs one guarded final rename. */
export async function createFileViaTemporaryRename(app: App, input: SafeFileCreateInput): Promise<TFile> {
	const file = await createAndRename(app, input);
	await ensureIndexed(app, file, input.content);
	return file;
}

async function createAndRename(app: App, input: SafeFileCreateInput): Promise<TFile> {
	const destination = configuredPathKey(input.destinationPath);
	const pendingPath = input.journalPendingPath ?? `${destination ? `${destination}/` : ''}__${input.pendingPrefix}_${Date.now()}_${Math.random().toString(36).slice(2)}.tmp`;
	let pending: TFile | null = null;
	try {
		const retained = input.journalPendingPath ? app.vault.getAbstractFileByPath(pendingPath) : null;
		if (retained && (!(retained instanceof TFile) || await app.vault.read(retained) !== input.content)) throw new Error('The retained temporary note changed; review the creation journal.');
		const created = retained ?? await app.vault.create(pendingPath, input.content);
		if (!(created instanceof TFile)) throw new Error(input.unavailableMessage ?? 'Obsidian did not expose the temporary file. Creation was cancelled.');
		pending = created;
		await input.validateBeforeRename();
		if (input.journalPendingPath && (app.vault.getAbstractFileByPath(pendingPath) !== pending || await app.vault.read(pending) !== input.content)) throw new Error('Temporary Lore changed before publication.');
		if (input.publicationGuard && !input.publicationGuard()) throw new Error('Lore publication inputs changed.');
		await app.vault.rename(pending, input.finalPath);
		return pending;
	} catch (error) {
		if (input.journalPendingPath) throw error; // Durable journal owns exact rollback, including write-then-reject.
		try {
			const pendingFile = app.vault.getAbstractFileByPath(pendingPath);
			if (pendingFile instanceof TFile) await trashVaultEntry(app, pendingFile);
			else if (await app.vault.adapter.exists(pendingPath)) await app.vault.adapter.remove(pendingPath);
		} catch {
			// The creation failure stays the reported cause; a temporary file that survived cleanup is named.
			throw new AggregateError([error], `${error instanceof Error ? error.message : String(error)} A temporary file remains at ${pendingPath}.`);
		}
		if (pending && pending.path === input.finalPath && app.vault.getAbstractFileByPath(input.finalPath) === pending
			&& await app.vault.read(pending) === input.content) return pending;
		throw error;
	}
}
