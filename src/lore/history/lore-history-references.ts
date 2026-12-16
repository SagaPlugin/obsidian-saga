import { TFile, TFolder, type Vault } from 'obsidian';
import { configuredPathContains, configuredPathKey, type SagaProject, type VaultRename } from '../../core/projects';
import { newHistoryId, parseHistory, requireHistory, serializeHistory } from './lore-history-model';
import type { HistoryOwnerDomain } from './storage/lore-history-owner';
import { HistoryVaultIO, LoreHistoryTransactions, type HistoryJournal, type HistoryParticipant } from './storage/lore-history-transaction';

/** Proven online native identity changes only. No offline title/ordinal guessing. */
export async function maintainHistoryReferences(vault: Vault, oldPath: string, newPath: string, owners: readonly HistoryOwnerDomain[], projects: readonly SagaProject[], configurationIdentity: string, guard: () => boolean): Promise<void> {
	return maintainHistoryReferenceBatch(vault, [{ oldPath, newPath }], owners, projects, configurationIdentity, guard);
}
/** Central native rename batches visit each affected owner archive once. */
export async function maintainHistoryReferenceBatch(vault: Vault, renames: readonly VaultRename[], owners: readonly HistoryOwnerDomain[], projects: readonly SagaProject[], configurationIdentity: string, guard: () => boolean): Promise<void> {
	const rewrite = (path: string): string => renames.reduce((current, rename) => configuredPathContains(rename.oldPath, current) ? rename.newPath + current.slice(configuredPathKey(rename.oldPath).length) : current, path);
	const protocol = new LoreHistoryTransactions(vault, new HistoryVaultIO(vault));
	for (const owner of owners) {
		if (!configuredPathContains(owner.planningRoot, owner.folder)) continue;
		// Central configuration follows the same proven native rename. Relative
		// locators stay relative; capture/link source paths still need maintenance.
		const currentFolder = rewrite(owner.folder), currentLoreRoot = owner.loreRoot ? rewrite(owner.loreRoot) : null;
		const folder = vault.getAbstractFileByPath(currentFolder); if (!folder) continue;
		requireHistory(folder instanceof TFolder, 'History owner storage needs repair.');
		const participants: HistoryParticipant[] = [], operationId = newHistoryId('operation');
		await protocol.assertAvailable(currentFolder, owner);
		for (const file of [...folder.children]) {
			if (file instanceof TFolder && (file.name === 'transactions' || file.name === 'drafts')) continue;
			requireHistory(file instanceof TFile, 'Unknown History reference entry.');
			const before = await vault.read(file), document = parseHistory(before, owner), original = serializeHistory(document);
			if (owner.loreRoot) {
				const root = configuredPathKey(owner.loreRoot), lorePath = `${root ? `${root}/` : ''}${document.loreLocator.relativePath}`, moved = rewrite(lorePath);
				if (currentLoreRoot && configuredPathContains(currentLoreRoot, moved)) document.loreLocator.relativePath = moved.slice(configuredPathKey(currentLoreRoot).length + (currentLoreRoot === '/' ? 0 : 1));
			}
			for (const cell of document.values) cell.sourcePath = rewrite(cell.sourcePath);
			for (const capture of document.recoveryCaptures) capture.sourcePath = rewrite(capture.sourcePath);
			for (const state of document.states) {
				const anchor = state.anchor;
				if (anchor.kind === 'scene' || anchor.kind === 'event') anchor.pathHint = rewrite(anchor.pathHint);
				else if (anchor.kind === 'chapter') {
					const root = projects.find(project => project.id === anchor.projectId)?.manuscriptRoot;
					if (!root) continue;
					const full = `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${anchor.relativeFolderPath}`, movedRoot = rewrite(root), moved = rewrite(full);
					if (configuredPathContains(movedRoot, moved)) anchor.relativeFolderPath = moved.slice(configuredPathKey(movedRoot).length + (movedRoot === '/' ? 0 : 1));
				}
			}
			if (serializeHistory(document) === original) continue;
			document.revision++; document.lastOperationId = operationId;
			participants.push({ kind: 'file', role: 'history', path: file.path, before, nativeBefore: null, after: serializeHistory(document), identity: document.historyId, attempted: false, outcome: 'unobserved' });
		}
		if (!participants.length) continue;
		const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId, owner: { kind: owner.kind, id: owner.id }, configurationIdentity, action: 'reference-maintenance', revision: 1, status: 'prepared', stateIds: [], eventId: null, participants };
		await protocol.execute(currentFolder, journal, guard);
	}
}
