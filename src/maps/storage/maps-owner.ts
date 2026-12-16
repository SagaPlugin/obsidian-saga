import { configuredPathKey, resolveEffectivePlanningScope, resolveEffectiveLoreScope, validateProjectRoots, type ProjectSeriesConfiguration, type VaultPathKind } from '../../core/projects';
import type { MapOwner } from '../maps-model';
import type { MapsTransition } from './maps-transitions';
export interface MapsOwnerScope extends MapOwner { loreRoot: string; planningRoot: string; folder: string; }
export type MapsOwnerResolution = { status: 'ready'; owner: MapsOwnerScope } | { status: 'unavailable'; message: string };
/** Includes dormant standalone domains for targeted native rename maintenance; never used to authorize creation. */
export function configuredMapsOwners(state: ProjectSeriesConfiguration): MapsOwnerScope[] {
	return [...state.projects.flatMap(record => record.standalonePlanningRoot && record.standaloneLoreRoot ? [{ kind: 'project' as const, id: record.id,
		loreRoot: record.standaloneLoreRoot, planningRoot: record.standalonePlanningRoot, folder: `${configuredPathKey(record.standalonePlanningRoot) ? `${configuredPathKey(record.standalonePlanningRoot)}/` : ''}${record.mapsFolderName ?? 'Maps'}` }] : []),
	...state.series.flatMap(record => record.planningRoot && record.loreRoot ? [{ kind: 'series' as const, id: record.id, loreRoot: record.loreRoot,
		planningRoot: record.planningRoot, folder: `${configuredPathKey(record.planningRoot) ? `${configuredPathKey(record.planningRoot)}/` : ''}${record.mapsFolderName ?? 'Maps'}` }] : [])];
}
/** Compare all configured domains, including dormant records. Membership/order/catalog/UI
 * changes have their own existing consumers; unchanged spatial ownership needs no eviction. */
export function mapsConfigurationPaths(before: ProjectSeriesConfiguration, after: ProjectSeriesConfiguration, transitions: readonly MapsTransition[] = []): string[] {
	const previous = configuredMapsOwners(before), next = configuredMapsOwners(after), paths = new Set<string>();
	for (const owner of previous) if (!next.some(candidate => JSON.stringify(candidate) === JSON.stringify(owner))) paths.add(owner.folder);
	for (const owner of next) if (!previous.some(candidate => JSON.stringify(candidate) === JSON.stringify(owner))) paths.add(owner.folder);
	for (const transition of transitions) { paths.add(transition.from); paths.add(transition.to); }
	return [...paths];
}
export function resolveMapsOwner(state: ProjectSeriesConfiguration, projectId: string | null, pathKind: (path: string) => VaultPathKind): MapsOwnerResolution {
	const scope = resolveEffectiveLoreScope(state, projectId, pathKind);
	if (scope.status !== 'ready' || !scope.root) return { status: 'unavailable', message: scope.message ?? 'Choose a ready effective Lore root in Saga settings.' };
	const project = state.projects.find(item => item.id === projectId)!;
	const root = resolveEffectivePlanningScope(state, projectId, pathKind).root;
	if (!root || pathKind(root) !== 'folder') return { status: 'unavailable', message: 'Choose an existing Planning root for this Lore owner in Saga settings.' };
	const record = scope.seriesId ? state.series.find(item => item.id === scope.seriesId)! : project;
	const name = record.mapsFolderName ?? 'Maps';
	if (!name || /[\\/:]/u.test(name) || name === '.' || name === '..') return { status: 'unavailable', message: 'The owner Maps folder moved outside its Planning root. Restore the folder before creating maps.' };
	const issue = validateProjectRoots(state.projects, pathKind, state.series).find(item => item.projectId === project.id || (!!scope.seriesId && item.seriesId === scope.seriesId));
	if (issue) return { status: 'unavailable', message: issue.message };
	return { status: 'ready', owner: { kind: scope.seriesId ? 'series' : 'project', id: scope.seriesId ?? project.id, loreRoot: scope.root,
		planningRoot: root, folder: `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${name}` } };
}
