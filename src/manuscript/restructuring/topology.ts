import { TFile, TFolder } from 'obsidian';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { projectTrashDestination } from '../../planning/scenes/planning-scene-files';
import type { prepareBinderMerge, prepareBinderSplit } from './binder-plan';
import { manuscriptTitle, type ManuscriptImpacts } from './impact';

type BinderPlan = ReturnType<typeof prepareBinderMerge> | ReturnType<typeof prepareBinderSplit>;
type Move = { from: string; to: string };
export type StructuralChange = { kind: 'move'; from: string; to: string } | { kind: 'folder' | 'scene'; path: string };
const child = (path: string, name: string) => path === '/' ? name : path + '/' + name;
const under = (path: string, from: string) => path === from || path.startsWith(from + '/');
function moved(path: string, move: Move): string {
	return under(path, move.from) ? move.to + path.slice(move.from.length) : path;
}

/** Leave new entries virtual during Binder parking and create them directly at the final free name.
 * A durable move therefore always has an inspectable original filesystem identity.
 */
function deferCreation(moves: readonly Move[], created: string): { final: string; moves: Move[] } {
	const existing: Move[] = [];
	let path = created;
	for (const move of moves) {
		if (move.from === path) path = move.to;
		else existing.push(move);
	}
	return { final: path, moves: existing };
}

export function manuscriptTopology(plan: BinderPlan, trash: { path: string; foldersToCreate: readonly string[] } | null,
	occupied: (path: string) => boolean, review: ManuscriptImpacts) {
	const changes: StructuralChange[] = [];
	const addMoves = (moves: readonly Move[]) => { for (const move of moves) changes.push({ kind: 'move', ...move }); };
	const projectPath = (path: string) => changes.reduce((value, change) => change.kind === 'move' ? moved(value, change) : value, path);
	let continuation: string | null = null, chapter: string | null = null;
	const absorbed = new Map<string, string>();
	if (plan.kind === 'split-scene') {
		const scene = deferCreation(plan.parentMoves, child(plan.source.parent!.path, plan.newSceneName));
		addMoves(scene.moves);
		continuation = scene.final;
		changes.push({ kind: 'scene', path: scene.final });
	} else if (plan.kind === 'split-chapter') {
		const initial = child(plan.chapter.parent!.path, plan.newChapterName);
		const inserted = deferCreation(plan.parentMoves, initial);
		addMoves(inserted.moves);
		chapter = inserted.final;
		changes.push({ kind: 'folder', path: chapter });
		const scene = plan.newSceneName ? deferCreation(plan.sceneMoves, child(initial, plan.newSceneName)) : null;
		const fromOriginal = (path: string) => under(path, initial) ? chapter! + path.slice(initial.length) : inserted.moves.reduce(moved, path);
		addMoves((scene?.moves ?? plan.sceneMoves).map(move => ({ from: fromOriginal(move.from), to: fromOriginal(move.to) })));
		if (scene) {
			continuation = fromOriginal(scene.final);
			changes.push({ kind: 'scene', path: continuation });
		}
	} else {
		if (!trash) throw new Error('Resolve the project Trash folder before merging.');
		for (const path of trash.foldersToCreate) changes.push({ kind: 'folder', path });
		const reserved = new Set<string>();
		const taken = (path: string) => reserved.has(path.toLowerCase()) || occupied(path);
		if (plan.kind === 'merge-chapters') {
			addMoves(plan.sceneMoves);
			for (const move of plan.sceneMoves) reserved.add(move.to.toLowerCase());
			for (const asset of plan.assets) {
				if (!(asset instanceof TFile)) throw new Error('Inspect the contents of ' + asset.path + ' before merging Chapters.');
				const name = asset.name, ext = asset.extension ? '.' + asset.extension : '';
				const proposed = projectTrashDestination(plan.destination.path, name, ext, taken);
				const archive = review.choose({ key: 'asset/' + asset.path, group: 'Chapter contents', subject: asset.name,
					consequence: 'Choose where to keep this file when its Chapter is archived.',
					options: [{ value: 'archive', label: 'Keep with the archived Chapter in Trash (links to it then point into Trash)' }, { value: 'move', label: 'Move into “' + manuscriptTitle(plan.destination.path) + '”', path: proposed }] });
				if (archive === 'move') {
					addMoves([{ from: asset.path, to: proposed }]);
					reserved.add(proposed.toLowerCase());
				}
			}
		}
		for (const item of plan.absorbed) {
			const folder = item instanceof TFolder;
			const name = folder ? item.name : stripBinderOrderPrefix(item.name);
			const path = projectTrashDestination(trash.path, name, folder ? '' : '.md', taken);
			reserved.add(path.toLowerCase());
			absorbed.set(item.path, plan.destination.path);
			addMoves([{ from: item.path, to: path }]);
		}
		addMoves(plan.parentMoves);
	}
	return { changes, continuation, chapter, physicalPath: projectPath, absorbed,
		activePath: (path: string) => projectPath(absorbed.get(path) ?? path) };
}

export type ManuscriptTopology = ReturnType<typeof manuscriptTopology>;
