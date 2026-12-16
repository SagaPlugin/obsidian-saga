import { configuredPathContains, configuredPathKey, type ProjectSeriesConfiguration, type VaultPathKind } from '../../core/projects';
import type { MapOwner } from '../maps-model';
export interface MapsTransition { fromOwner: MapOwner; toOwner: MapOwner; from: string; to: string; loreRoot: string; }
function child(root: string, name = 'Maps'): string { return `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${name}`; }

/** Shared owner folders are independent of member project moves. Existing-Series joins transfer nothing. */
export function planMapsTransitions(before: ProjectSeriesConfiguration, proposed: ProjectSeriesConfiguration,
	pathKind?: (path: string) => VaultPathKind, childFolderNames?: (root: string) => readonly string[]): MapsTransition[] {
	const result: MapsTransition[] = [];
	const add = (fromOwner: MapOwner, toOwner: MapOwner, oldRoot: string | undefined, newRoot: string | undefined, loreRoot: string | undefined, name = 'Maps') => {
		if (!oldRoot || !pathKind) return;
		const names = childFolderNames?.(oldRoot).filter(candidate => candidate.toLocaleLowerCase() === name.toLocaleLowerCase()) ?? [];
		if (names.length > 1 || (names[0] && names[0] !== name)) throw new Error('The owner Maps folder has duplicate or case-variant names. Repair before transferring.');
		if (pathKind(child(oldRoot, name)) === 'missing') return;
		const from = child(oldRoot, name);
		if (pathKind(from) !== 'folder') throw new Error(`${from} is not an owner Maps folder.`);
		if (!newRoot || (newRoot !== '/' && pathKind(newRoot) !== 'folder') || !loreRoot) throw new Error('Choose existing owner Lore and Planning roots before transferring Maps.');
		const to = child(newRoot, name);
		if (from !== to && childFolderNames?.(newRoot).some(candidate => candidate.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error(`${to} has a case-insensitive destination collision.`);
		if (from === to && fromOwner.kind === toOwner.kind && fromOwner.id === toOwner.id) return;
		if (from !== to && (configuredPathContains(from, to) || pathKind(to) !== 'missing')) throw new Error(`${to} collides with an existing Maps destination. No merge is supported.`);
		if (result.some(item => item.from === from || item.to === to)) throw new Error('Ambiguous duplicate Maps ownership.');
		result.push({ fromOwner, toOwner, from, to, loreRoot });
	};
	for (const previous of before.projects) {
		if (previous.seriesId) continue;
		const next = proposed.projects.find(item => item.id === previous.id); if (!next) continue;
		if (!next.seriesId) add({ kind: 'project', id: previous.id }, { kind: 'project', id: previous.id }, previous.standalonePlanningRoot,
			next.standalonePlanningRoot, previous.standaloneLoreRoot, previous.mapsFolderName);
		else {
			const fresh = proposed.series.find(item => item.id === next.seriesId && !before.series.some(old => old.id === item.id));
			if (fresh && fresh.loreRoot === previous.standaloneLoreRoot) add({ kind: 'project', id: previous.id }, { kind: 'series', id: fresh.id },
				previous.standalonePlanningRoot, fresh.planningRoot, fresh.loreRoot, previous.mapsFolderName);
		}
	}
	for (const previous of before.series) {
		const next = proposed.series.find(item => item.id === previous.id); if (!next) continue;
		add({ kind: 'series', id: previous.id }, { kind: 'series', id: previous.id }, previous.planningRoot, next.planningRoot, previous.loreRoot, previous.mapsFolderName);
	}
	return result;
}
