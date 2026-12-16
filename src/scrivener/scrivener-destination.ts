import { checkedVaultPath as local } from '../shared/checked-vault-path';
import { constants } from 'node:fs';
import { copyFile, link, lstat, mkdir, open, readFile, readdir, realpath, rename, unlink, writeFile } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, sep } from 'node:path';
import type { ScrivenerProposal } from './scrivener-proposal';

const absent = (error: unknown) => error instanceof Error && 'code' in error && error.code === 'ENOENT';
const identity = (stat: { dev: number; ino: number }) => stat.dev + ':' + stat.ino;
const inside = (parent: string, child: string) => {
	const diff = relative(parent, child);
	return !isAbsolute(diff) && diff !== '..' && !diff.startsWith('..' + sep);
};

export const IMPORT_RECEIPT = 'scrivener-imports/pending.jsonl';

export async function inspectDestination(vaultPath: string, pluginDir: string, root: string, source: string) {
	const base = await realpath(vaultPath), plugin = await local(base, pluginDir);
	let destination: string;
	try { destination = await local(base, root, true); }
	catch (error) {
		if (absent(error)) throw new Error('Create the folder that will contain ' + root + ', or choose another manuscript root. Saga creates only the empty root itself.');
		throw error;
	}
	if (inside(source, destination) || inside(destination, source) || inside(source, plugin) || inside(destination, plugin) || inside(plugin, destination)) {
		throw new Error('Choose an empty manuscript folder separate from the Scrivener project and Saga plugin files.');
	}
	const parent = await lstat(dirname(destination));
	if (!parent.isDirectory()) throw new Error('The manuscript parent folder is unavailable.');
	let rootIdentity: string | null = null;
	try {
		const stat = await lstat(destination);
		if (!stat.isDirectory() || (await readdir(destination)).length) throw new Error('The configured manuscript folder must be empty, including hidden files.');
		rootIdentity = identity(stat);
	} catch (error) { if (!absent(error)) throw error; }
	return { base, pluginDir, root, parent: identity(parent), rootIdentity };
}

export type Destination = Awaited<ReturnType<typeof inspectDestination>>;

export async function readRecovery(base: string, pluginDir: string): Promise<string | null> {
	try {
		const path = await local(await realpath(base), pluginDir + '/' + IMPORT_RECEIPT);
		if ((await lstat(path)).size > 48 * 1024 * 1024) throw new Error('Inspect the oversized import receipt at ' + path);
		return await readFile(path, 'utf8');
	} catch (error) { if (absent(error)) return null; throw error; }
}
export async function archiveRecovery(base: string, pluginDir: string, expected: string): Promise<string> {
	if (await readRecovery(base, pluginDir) !== expected) throw new Error('The recovery record changed. Open it again.');
	const path = await local(await realpath(base), pluginDir + '/' + IMPORT_RECEIPT);
	const archive = join(dirname(path), 'reviewed-' + crypto.randomUUID() + '.jsonl');
	await rename(path, archive);
	return archive;
}

export async function beginReceipt(destination: Destination, plan: ScrivenerProposal) {
	const dir = destination.pluginDir + '/scrivener-imports';
	const path = await local(destination.base, dir, true);
	try { await mkdir(path); } catch (error) { if (!(error instanceof Error && 'code' in error && error.code === 'EEXIST')) throw error; }
	const file = await local(destination.base, destination.pluginDir + '/' + IMPORT_RECEIPT, true);
	const handle = await open(file, 'wx');
	const append = async (event: object) => { await handle.appendFile(JSON.stringify(event) + '\n'); await handle.sync(); };
	try {
		await append({ phase: 'confirmed', owner: plan.history.owner, manuscript: destination.root, source: plan.source,
			fingerprint: plan.fingerprint, folders: plan.folders.map(f => f.path), scenes: plan.scenes.map(s => [s.path, s.sceneId]),
			historyDays: plan.history.eligible.map(day => day.date) });
	} catch (error) { await handle.close(); throw error; }
	return { append, close: () => handle.close(), /** A clean outcome deletes the record, or keeps it as completed-<uuid>.jsonl when it holds removed data. */
		finish: async (keep = false): Promise<string | null> => {
			if (!keep) { await unlink(file); return null; }
			const kept = join(path, 'completed-' + crypto.randomUUID() + '.jsonl');
			await rename(file, kept);
			return kept;
		}, path: file,
		scratch: join(path, crypto.randomUUID() + '.tmp') };
}

export type ImportReceipt = Awaited<ReturnType<typeof beginReceipt>>;

/** Exclusive publication. Final names are never opened for overwrite. Retain partial results for inspection. */
export async function publishManuscript(d: Destination, plan: ScrivenerProposal, receipt: ImportReceipt,
	check: () => void, progress: (message: string) => void, counts: { folders: number; scenes: number }) {
	const folders = new Map<string, string>();
	const expected = new Map<string, Set<string>>();
	const parentOf = (path: string) => path.slice(0, path.lastIndexOf('/'));
	const root = await local(d.base, d.root, true);
	check();
	if (identity(await lstat(dirname(root))) !== d.parent) throw new Error('The destination parent changed.');
	if (d.rootIdentity === null) { check(); await mkdir(root); }
	const rootStat = await lstat(root);
	if (!rootStat.isDirectory() || rootStat.isSymbolicLink() || (d.rootIdentity && d.rootIdentity !== identity(rootStat)) || (await readdir(root)).length) {
		throw new Error('The manuscript destination changed after review.');
	}
	folders.set(d.root, identity(rootStat)); expected.set(d.root, new Set());
	async function target(path: string) {
		if (!path.startsWith(d.root + '/')) throw new Error('Proposed path outside the manuscript.');
		const final = await local(d.base, path, true), parent = parentOf(path);
		if (identity(await lstat(dirname(final))) !== folders.get(parent)) throw new Error('The intended parent folder changed: ' + parent);
		check();
		return final;
	}
	for (const folder of plan.folders) {
		const file = await target(folder.path);
		await mkdir(file);
		folders.set(folder.path, identity(await lstat(file))); expected.set(folder.path, new Set());
		expected.get(parentOf(folder.path))!.add(folder.path.split('/').pop()!);
		counts.folders++;
	}
	await receipt.append({ phase: 'folders created', count: counts.folders });
	for (const scene of plan.scenes) {
		if (scene.markdown === null) throw new Error('Missing verified scene text.');
		check();
		await writeFile(receipt.scratch, scene.markdown, { flag: 'wx' });
		try {
			const file = await target(scene.path);
			try { await link(receipt.scratch, file); }
			catch (error) {
				if (!(error instanceof Error && 'code' in error && ['ENOTSUP', 'EPERM', 'EXDEV', 'EOPNOTSUPP'].includes(String(error.code)))) throw error;
				check(); await copyFile(receipt.scratch, file, constants.COPYFILE_EXCL);
			}
			counts.scenes++;
			expected.get(parentOf(scene.path))!.add(scene.path.split('/').pop()!);
		} finally { await unlink(receipt.scratch); }
		progress('Publishing scene ' + counts.scenes + ' of ' + plan.scenes.length);
	}
	for (const [folder, names] of expected) {
		const path = await local(d.base, folder);
		const entries = await readdir(path);
		if (identity(await lstat(path)) !== folders.get(folder) || entries.length !== names.size || entries.some(name => !names.has(name))) {
			throw new Error('The manuscript changed during import: ' + folder);
		}
	}
	for (const scene of plan.scenes) {
		check();
		const path = await local(d.base, scene.path);
		if ((await lstat(path)).size !== Buffer.byteLength(scene.markdown!) || await readFile(path, 'utf8') !== scene.markdown) {
			throw new Error('An imported scene changed: ' + scene.path);
		}
	}
	check();
	await receipt.append({ phase: 'manuscript verified', ...counts });
}
