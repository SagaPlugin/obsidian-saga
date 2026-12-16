import { configuredPathContains, configuredPathKey, resolveEffectiveLoreScope, resolveEffectivePlanningScope, validateProjectRoots, type ProjectSeriesConfiguration, type VaultPathKind } from '../../../core/projects';
import { historyPath, sameHistoryOwner, type HistoryOwner } from '../lore-history-model';
export interface HistoryOwnerScope extends HistoryOwner { loreRoot: string; planningRoot: string; folder: string; }
export interface HistoryOwnerDomain extends HistoryOwner { loreRoot: string | null; planningRoot: string; folder: string; }
export const historyFolderPath = (root: string, name = 'Lore history'): string => `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${name}`;
const retainedFolder = (root: string, name?: string): string => name?.startsWith('needs-repair:') ? name.slice('needs-repair:'.length) : historyFolderPath(root, name);
export function configuredHistoryOwners(state: ProjectSeriesConfiguration): HistoryOwnerDomain[] {
	return [...state.projects.flatMap(record => record.standalonePlanningRoot ? [{ kind: 'project' as const, id: record.id, loreRoot: record.standaloneLoreRoot ?? null, planningRoot: record.standalonePlanningRoot, folder: retainedFolder(record.standalonePlanningRoot, record.loreHistoryFolderName) }] : []),
		...state.series.flatMap(record => record.planningRoot ? [{ kind: 'series' as const, id: record.id, loreRoot: record.loreRoot ?? null, planningRoot: record.planningRoot, folder: retainedFolder(record.planningRoot, record.loreHistoryFolderName) }] : [])];
}
export function resolveHistoryOwner(state: ProjectSeriesConfiguration, projectId: string | null, kind: (path: string) => VaultPathKind): HistoryOwnerScope {
	const lore = resolveEffectiveLoreScope(state, projectId, kind), planning = resolveEffectivePlanningScope(state, projectId, kind);
	if (lore.status !== 'ready' || !lore.root || !planning.root || kind(planning.root) !== 'folder') throw new Error('History needs ready existing effective Lore and Planning roots.');
	const owner = configuredHistoryOwners(state).find(record => record.kind === (lore.seriesId ? 'series' : 'project') && record.id === (lore.seriesId ?? projectId));
	if (!owner || owner.loreRoot !== lore.root || !historyPath(owner.folder) || owner.folder.slice(0, owner.folder.lastIndexOf('/')) !== configuredPathKey(planning.root)
		&& !(planning.root === '/' && !owner.folder.includes('/'))) throw new Error('History folder must remain a direct child of its owner Planning root; repair its locator.');
	const issue = validateProjectRoots(state.projects, kind, state.series).find(entry => entry.projectId === projectId || lore.seriesId && entry.seriesId === lore.seriesId);
	if (issue) throw new Error(issue.message);
	if (configuredPathContains(lore.root, owner.folder) || configuredPathContains(owner.folder, lore.root)) throw new Error('History storage cannot overlap Lore.');
	return { ...owner, loreRoot: lore.root };
}
export interface HistoryOwnerTransition { fromOwner: HistoryOwner; toOwner: HistoryOwner; from: string; to: string; }
/** Retained standalone archives are not adopted on an existing-Series join. */
export function planHistoryTransitions(before: ProjectSeriesConfiguration, after: ProjectSeriesConfiguration, pathKind?: (path: string) => VaultPathKind, children?: (root: string) => readonly string[]): HistoryOwnerTransition[] {
	if (!pathKind) return [];
	const result: HistoryOwnerTransition[] = [], nextOwners = configuredHistoryOwners(after);
	for (const old of configuredHistoryOwners(before)) {
		const name = old.folder.slice(configuredPathKey(old.planningRoot).length + (old.planningRoot === '/' ? 0 : 1));
		const direct = historyPath(name) && !name.includes('/') && historyFolderPath(old.planningRoot, name) === old.folder;
		if (!direct && pathKind(old.folder) === 'missing') continue; // Proven native restoration can repair its locator.
		if (!direct) throw new Error('Repair the History folder locator before changing ownership.');
		const variants = children?.(old.planningRoot).filter(candidate => candidate.toLocaleLowerCase() === name.toLocaleLowerCase()) ?? [];
		if (variants.length > 1 || variants[0] && variants[0] !== name) throw new Error('History folder has a case collision.');
		if (pathKind(old.folder) === 'missing') continue;
		if (pathKind(old.folder) !== 'folder') throw new Error('History storage is not a folder.');
		let next = nextOwners.find(candidate => sameHistoryOwner(candidate, old));
		if (old.kind === 'project') {
			const oldProject = before.projects.find(project => project.id === old.id)!, project = after.projects.find(project => project.id === old.id);
			if (!oldProject.seriesId && project?.seriesId) {
				const fresh = after.series.find(series => series.id === project.seriesId && !before.series.some(previous => previous.id === series.id));
				if (fresh && fresh.loreRoot === old.loreRoot) next = nextOwners.find(candidate => candidate.kind === 'series' && candidate.id === fresh.id);
			}
		}
		if (!next) throw new Error(`Preserve ${old.folder} and its owner locator before removing the owner or clearing Planning.`);
		if (old.folder === next.folder && sameHistoryOwner(old, next)) continue;
		if (pathKind(next.planningRoot) !== 'folder') throw new Error('History transfer requires an existing Planning root.');
		if (old.folder !== next.folder && (pathKind(next.folder) !== 'missing' || configuredPathContains(old.folder, next.folder)
			|| children?.(next.planningRoot).some(candidate => candidate.toLocaleLowerCase() === next.folder.split('/').pop()!.toLocaleLowerCase()))) throw new Error('History destination collides; archives are never merged.');
		if (result.some(transition => transition.from === old.folder || transition.to === next.folder)) throw new Error('Conflicting History owner transitions.');
		result.push({ fromOwner: { kind: old.kind, id: old.id }, toOwner: { kind: next.kind, id: next.id }, from: old.folder, to: next.folder });
	}
	return result;
}
