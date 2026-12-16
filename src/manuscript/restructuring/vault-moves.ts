import { createHash } from 'node:crypto';
import { lstat, open, readdir } from 'node:fs/promises';
import { join } from 'node:path';
import { TFile, TFolder, type App } from 'obsidian';
import { checkedVaultPath } from '../../shared/checked-vault-path';
import { moveWithManuscriptCanvasGuard } from '../../planning/canvas/manuscript-rename-adapter';
import type { MoveEntry, RestructuringStep } from './transaction';

type Move = Extract<RestructuringStep, { kind: 'move' }>;
const missing = (e: unknown) => e instanceof Error && 'code' in e && e.code === 'ENOENT';

/** Snapshot exactly the subtree the desktop rename will carry, including unindexed assets.
 * Stream attachments so memory use is independent of the largest file.
 */
export async function inspectMoveTree(base: string, path: string, content = true): Promise<MoveEntry[] | null> {
	let root: string;
	// A missing ancestor (a Trash or Chapter folder the plan creates first) means the entry is absent.
	try { root = await checkedVaultPath(base, path, true); } catch (e) { if (missing(e)) return null; throw e; }
	const entries: MoveEntry[] = [];
	const visit = async (absolute: string, suffix: string): Promise<void> => {
		const before = await lstat(absolute, { bigint: true });
		const identity = before.dev + ':' + before.ino;
		if (!before.ino || before.isSymbolicLink() || !(before.isFile() || before.isDirectory()))
			throw new Error('Unsupported or redirected manuscript entry at ' + path + suffix);
		let digest = '';
		if (before.isFile() && content) {
			const handle = await open(absolute, 'r');
			try {
				const actual = await handle.stat({ bigint: true });
				if (actual.dev !== before.dev || actual.ino !== before.ino) throw new Error('The move source was replaced: ' + path + suffix);
				const hash = createHash('sha256');
				for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk as Buffer);
				digest = hash.digest('hex');
			} finally { await handle.close(); }
		} else if (before.isDirectory()) {
			for (const name of (await readdir(absolute)).sort()) await visit(join(absolute, name), suffix + '/' + name);
		}
		const after = await lstat(absolute, { bigint: true });
		if (before.ino !== after.ino || before.dev !== after.dev || before.ctimeNs !== after.ctimeNs || before.size !== after.size)
			throw new Error('The move source changed during inspection: ' + path + suffix);
		entries.push({ suffix, identity, kind: before.isFile() ? 'file' : 'folder', digest });
	};
	try { await lstat(root); } catch (e) { if (missing(e)) return null; throw e; }
	await visit(root, '');
	return entries;
}

/** Identity always; content only when requested. A later edit to an intact moved file is the
 * author's own writing: Undo moves that same file back with its current bytes instead of refusing.
 */
function matches(entries: MoveEntry[] | null, expected: MoveEntry[], content: boolean) {
	if (!entries || entries.length !== expected.length) return false;
	const bySuffix = new Map(entries.map(entry => [entry.suffix, entry]));
	return expected.every(e => {
		const current = bySuffix.get(e.suffix);
		return current && current.identity === e.identity && current.kind === e.kind && (!content || current.digest === e.digest);
	});
}

/** One entry (not its subtree) at a path: identity, kind and optionally its bytes. */
export async function inspectMoveEntry(base: string, path: string, expected: MoveEntry, content: boolean): Promise<boolean> {
	const tree = await inspectMoveTree(base, path, false);
	const root = tree?.find(entry => entry.suffix === '');
	if (!root || root.identity !== expected.identity || root.kind !== expected.kind) return false;
	if (!content || root.kind !== 'file') return true;
	return (await inspectMoveTree(base, path, true))?.[0]?.digest === expected.digest;
}

export async function observeManuscriptMove(base: string, step: Move, content = false) {
	const [from, to] = await Promise.all([inspectMoveTree(base, step.from, content), inspectMoveTree(base, step.to, content)]);
	if (!to && matches(from, step.entries, content)) return 'before' as const;
	if (!from && matches(to, step.entries, content)) return 'after' as const;
	return 'conflict' as const;
}

/** Direction is reversed for rollback and Undo. Both take the same immediate absence,
 * identity and contents guards, independent of Obsidian's index update timing.
 */
export async function writeManuscriptMove(app: App, base: string, step: Move, forward: boolean, current: () => boolean) {
	const from = forward ? step.from : step.to, to = forward ? step.to : step.from;
	if (await observeManuscriptMove(base, step) !== (forward ? 'before' : 'after')) throw new Error('The move changed at ' + from + ' or ' + to);
	const item = app.vault.getAbstractFileByPath(from);
	if (!(item instanceof TFile || item instanceof TFolder)) throw new Error('Obsidian cannot move ' + from);
	const indexed: { file: TFile; path: string }[] = [];
	for (const entry of step.entries) {
		const path = from + entry.suffix, child = app.vault.getAbstractFileByPath(path);
		if (entry.kind === 'file' && child instanceof TFile) indexed.push({ path, file: child });
		else if (!(entry.kind === 'folder' && child instanceof TFolder)) throw new Error('Resolve the unindexed move participant at ' + path);
	}
	await moveWithManuscriptCanvasGuard(app, item, from, to, indexed, current, async () => {
		if (await app.vault.adapter.exists(to) || !current()) throw new Error('The move destination or project changed: ' + to);
		await app.vault.rename(item, to);
	});
	if (await observeManuscriptMove(base, step) !== (forward ? 'after' : 'before')) throw new Error('Could not verify the move to ' + to);
}
