/**
 * Destination and single-file publication. The file is chosen in the desktop Save dialog, as Story structure export
 * does; the OS dialog confirms replacing an existing file. A target that resolves inside the vault (by real path, so
 * junctions count) may not replace a note or a Saga-managed file, nor create Markdown under manuscript, Lore,
 * Planning or operational roots, nor write into Obsidian's configuration folder.
 *
 * Bytes are written privately to a temporary file beside the target and published by rename. Whether the target
 * existed when the dialog returned is recorded: a replacement must still be that same file, and a new file is
 * published exclusively, so a file that appears meanwhile is never overwritten by a confirmation that did not cover
 * it. Existing files stay intact on failure or cancel, and the temporary file, once created exclusively by this export,
 * is always removed, including after a write that fails part-way.
 */
import { constants } from 'node:fs';
import { copyFile, link, lstat, open, realpath, rename, rm, unlink } from 'node:fs/promises';
import { basename, dirname, extname, isAbsolute, join, relative, sep } from 'node:path';
import { configuredPathContains } from '../../core/projects';
import { FORMAT_EXTENSIONS, FORMAT_LABELS, type CompileFormat } from './compile-options';

export interface SaveTarget {
	readonly path: string;
	readonly existed: boolean;
	/** `dev:ino` of the confirmed file, when it existed. */
	readonly identity: string | null;
	readonly parent: string;
}

/** Vault facts for the in-vault refusal rules, all vault-relative except `base`. */
export interface VaultGuard {
	readonly base: string;
	readonly configDir: string;
	/** Manuscript, Lore, Planning and operational roots of every project and Series. */
	readonly protectedRoots: readonly string[];
}

interface SaveDialog {
	showSaveDialog(options: { title: string; defaultPath: string; filters: { name: string; extensions: string[] }[] }): Promise<{ canceled: boolean; filePath?: string }>;
}
interface RemoteApp { getPath(name: 'documents'): string }

function remote(): { dialog?: SaveDialog; app?: RemoteApp } | undefined {
	return (window as unknown as { electron?: { remote?: { dialog?: SaveDialog; app?: RemoteApp } } }).electron?.remote;
}

const identityOf = (stat: { dev: number; ino: number }) => `${stat.dev}:${stat.ino}`;
const missing = (error: unknown) => error instanceof Error && 'code' in error && (error as { code?: string }).code === 'ENOENT';

/** The folder the dialog starts in: the last one used if it still exists, otherwise Documents. */
export async function startDirectory(last: string): Promise<string> {
	if (last) {
		try { if ((await lstat(last)).isDirectory()) return last; } catch { /* Fall back below. */ }
	}
	try { return remote()?.app?.getPath('documents') ?? ''; } catch { return ''; }
}

/** Ask for the destination; null when the writer cancels. */
export async function chooseSaveTarget(format: CompileFormat, directory: string, fileName: string): Promise<SaveTarget | null> {
	const dialog = remote()?.dialog;
	if (!dialog?.showSaveDialog) throw new Error('The desktop Save dialog is unavailable, so the export cannot choose a file.');
	const extension = FORMAT_EXTENSIONS[format];
	const { canceled, filePath } = await dialog.showSaveDialog({ title: 'Export manuscript',
		defaultPath: directory ? join(directory, fileName) : fileName, filters: [{ name: FORMAT_LABELS[format], extensions: [extension] }] });
	if (canceled || !filePath) return null;
	if (!isAbsolute(filePath) || extname(filePath).toLowerCase() !== '.' + extension)
		throw new Error(`Choose a file name ending in .${extension}.`);
	return inspectTarget(filePath);
}

export async function inspectTarget(filePath: string): Promise<SaveTarget> {
	const parent = await lstat(dirname(filePath));
	if (!parent.isDirectory()) throw new Error('The chosen folder is unavailable.');
	try {
		const stat = await lstat(filePath);
		if (!stat.isFile()) throw new Error('The chosen name belongs to a folder or link, not a file.');
		return { path: filePath, existed: true, identity: identityOf(stat), parent: identityOf(parent) };
	} catch (error) {
		if (!missing(error)) throw error;
		return { path: filePath, existed: false, identity: null, parent: identityOf(parent) };
	}
}

const SAGA_FILES = /\.(?:md|canvas|base|json)$/iu;

/** Refuse in-vault targets that would replace a note or Saga file, or create content Saga would pick up. */
export async function guardVaultTarget(target: SaveTarget, guard: VaultGuard): Promise<void> {
	const vault = await realpath(guard.base);
	const resolved = join(await realpath(dirname(target.path)), basename(target.path));
	const inside = relative(vault, resolved);
	if (!inside || inside === '..' || inside.startsWith('..' + sep) || isAbsolute(inside)) return;
	const path = inside.split(sep).join('/');
	if (configuredPathContains(guard.configDir, path)) throw new Error('Choose a destination outside Obsidian\'s configuration folder.');
	const isProtected = guard.protectedRoots.some(root => !!root && root !== '/' && configuredPathContains(root, path));
	if (target.existed && (SAGA_FILES.test(path) || isProtected))
		throw new Error('That file is a note or Saga file inside the vault. Choose another name or a folder outside the vault.');
	if (/\.md$/iu.test(path) && isProtected)
		throw new Error('A Markdown export inside a manuscript, Lore or Planning folder would be read as content. Choose a folder outside it.');
}

/** Write `bytes` to the confirmed target. Throws without publishing when cancelled or when the target changed. */
export async function publishFile(target: SaveTarget, bytes: Uint8Array, signal?: AbortSignal): Promise<void> {
	const folder = dirname(target.path);
	const temporary = join(folder, `.${basename(target.path)}.${crypto.randomUUID()}.part`);
	// Exclusive creation makes the staging file this export's own; only then is it filled, inside the cleanup, so a
	// write that fails part-way never leaves manuscript bytes beside the target. A refused creation removes nothing.
	const staging = await open(temporary, 'wx');
	try {
		try { await staging.writeFile(bytes); } finally { await staging.close(); }
		if (signal?.aborted) throw new Error('The export was cancelled.');
		if (identityOf(await lstat(folder)) !== target.parent) throw new Error('The destination folder changed during export. Nothing was written.');
		if (target.existed) {
			let current: string | null = null;
			try { const stat = await lstat(target.path); current = stat.isFile() ? identityOf(stat) : 'other'; } catch (error) { if (!missing(error)) throw error; }
			if (current !== target.identity) throw new Error('The file you chose to replace changed during export. Nothing was written.');
			await rename(temporary, target.path);
		} else {
			try { await link(temporary, target.path); }
			catch (error) {
				const code = error instanceof Error && 'code' in error ? String((error as { code?: string }).code) : '';
				if (code === 'EEXIST') throw new Error('A file with that name appeared during export. Nothing was written; export again to replace it.');
				if (!['ENOTSUP', 'EPERM', 'EXDEV', 'EOPNOTSUPP', 'EINVAL', 'ENOSYS'].includes(code)) throw error;
				await copyFile(temporary, target.path, constants.COPYFILE_EXCL);
			}
			await unlink(temporary);
		}
	} finally {
		await rm(temporary, { force: true });
	}
}
