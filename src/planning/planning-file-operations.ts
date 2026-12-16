import { preflightMapsTransitions, applyMapsRewrite, restoreMapsRewrite, recordMapsTransitionRepair, type MapsRewrite } from '../maps/storage/maps-file-operations';
import { applyHistoryConfiguration, type HistoryConfigurationCommit } from '../lore/history/storage/lore-history-file-operations';
import { TFile, TFolder, type TAbstractFile, type Vault } from 'obsidian';
import { configuredRootParent, type PlanningCanvasMove, type PlanningConfigurationTransition } from '../core/projects';

function requireMoveReady(vault: Vault, move: PlanningCanvasMove): TAbstractFile {
	const file = vault.getAbstractFileByPath(move.from);
	const folderMove = move.kind !== 'canvas';
	if (!file || (folderMove ? !(file instanceof TFolder) : !(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'canvas')) {
		throw new Error(`${move.from} is missing or is not ${folderMove ? 'the project folder' : 'a native Canvas file'}.`);
	}
	const parent = configuredRootParent(move.to);
	const folder = parent ? vault.getAbstractFileByPath(parent) : vault.getRoot();
	if (!(folder instanceof TFolder)) throw new Error(`${parent || '/'} is missing or is not a folder.`);
	if (vault.getAbstractFileByPath(move.to)) throw new Error(`${move.to} already exists. No Planning file or folder was overwritten.`);
	// The planner chose a free project-folder name; anything appearing there since is never merged into.
	if (move.kind !== 'canvas' && folder.children.some(child => child.name.toLocaleLowerCase() === move.to.split('/').pop()!.toLocaleLowerCase())) throw new Error(`${move.to} has a case-insensitive destination collision.`);
	return file;
}

/** Move only registered Canvases and project folders (with their Timeline), then commit configuration; reverse every attempted move on failure. */
export async function applyPlanningConfigurationTransition(
	vault: Vault,
	plan: PlanningConfigurationTransition,
	commit: () => Promise<void>,
	historyConfiguration?: HistoryConfigurationCommit,
): Promise<void> {
	for (const move of plan.moves) requireMoveReady(vault, move);
	const rewrites = await preflightMapsTransitions(vault, plan.mapsTransitions ?? []);
	if (plan.historyTransitions?.length || plan.knowledgeTransitions?.length || plan.relationshipTransitions?.length) {
		if (!historyConfiguration) throw new Error('History ownership changes require the durable configuration journal.');
		await applyHistoryConfiguration(vault, plan, rewrites, historyConfiguration, commit);
		return;
	}
	const attemptedRewrites: MapsRewrite[] = [];
	const attempted: { move: PlanningCanvasMove; file: TAbstractFile }[] = [];
	try {
		for (const move of plan.moves) {
			const file = requireMoveReady(vault, move);
			// A Vault rename may move the file and still reject. Retain its identity before awaiting it.
			attempted.push({ move, file });
			await vault.rename(file, move.to);
		}
		for (const rewrite of rewrites.filter(item => item.before !== item.after)) { attemptedRewrites.push(rewrite); await applyMapsRewrite(vault, rewrite); }
		await commit();
	} catch (error) {
		const rollbackErrors: unknown[] = [];
		for (const rewrite of attemptedRewrites.reverse()) { try { await restoreMapsRewrite(vault, rewrite); } catch (rollbackError) { rollbackErrors.push(rollbackError); } }
		for (const { move, file } of attempted.reverse()) {
			try {
				const original = vault.getAbstractFileByPath(move.from);
				const current = vault.getAbstractFileByPath(move.to);
				if (original === file && !current) continue;
				if (current !== file || original) {
					throw new Error(`Could not safely restore ${move.from}; inspect the Planning root.`);
				}
				try { await vault.rename(file, move.from); }
				catch (rollbackError) {
					if (vault.getAbstractFileByPath(move.from) !== file || vault.getAbstractFileByPath(move.to)) throw rollbackError;
				}
				if (vault.getAbstractFileByPath(move.from) !== file || vault.getAbstractFileByPath(move.to)) {
					throw new Error(`Could not safely restore ${move.from}; inspect the Planning root.`);
				}
			} catch (rollbackError) { rollbackErrors.push(rollbackError); }
		}
		if (rollbackErrors.length) {
			const records = await recordMapsTransitionRepair(vault, rewrites, rollbackErrors);
			throw new AggregateError([error, ...rollbackErrors],
				`Planning configuration failed and a file/folder or Maps ownership rewrite could not be rolled back. Inspect before retrying: ${rollbackErrors.map(failure => failure instanceof Error ? failure.message : 'Unknown rollback failure.').join(' ')}${records.length ? ` Repair evidence: ${records.join(', ')}.` : ''}`);
		}
		throw error;
	}
}

/** Plugin settings save can write and still reject. Restore only its exact pre-save snapshot; refuse external conflicts. */
export async function saveConfigurationSnapshot(next: unknown, read: () => Promise<unknown>, write: (data: unknown) => Promise<void>): Promise<void> {
	const before = await read();
	try { await write(next); }
	catch (error) {
		try {
			const observed = await read();
			if (JSON.stringify(observed) === JSON.stringify(next)) await write(before);
			else if (JSON.stringify(observed) !== JSON.stringify(before)) throw new Error('Settings changed externally during a failed configuration save; inspect data.json before retrying.');
		} catch (failure) { throw new AggregateError([error, failure], `Configuration save failed and settings restoration needs repair. ${failure instanceof Error ? failure.message : 'Inspect data.json.'}`); }
		throw error;
	}
}
