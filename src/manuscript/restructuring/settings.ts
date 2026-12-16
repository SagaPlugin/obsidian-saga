import { migrateCollapsedFolderPaths } from '../../binder/binder-drag';
import { MANUSCRIPT_GOAL_MAX, manuscriptGoal, migrateItemPaths } from '../../core/manuscript-goals';
import { associateProjectFolder } from '../../core/projects';
import type { SagaSettings, StoredComment } from '../../core/settings';
import { migrateCompletionPaths, readBook, resetCompletion } from '../../scene-overview/revision';
import { isCut } from '../manuscript-exclusion';
import { migrateCutChapterEvents } from '../manuscript-cut';
import { mergeExplicitGoals, splitExplicitGoal } from './scene-metadata';
import { manuscriptTitle, type ManuscriptImpacts } from './impact';
import type { ManuscriptTopology } from './topology';

interface SettingsInput {
	project: string; topology: ManuscriptTopology; selected: readonly string[]; destination: string;
	folder: boolean; split: boolean; splitWords?: [number, number]; claimTrash?: string;
	/** Verified source scene IDs for actual body changes. */
	changedBodies: ReadonlyMap<string, string>;
	/** Includes already-detached comments for text transfers. Intact moves need only their new path. */
	commentEdits: ReadonlyMap<string, StoredComment>;
}

export function restructureSettings(settings: SagaSettings, input: SettingsInput, review: ManuscriptImpacts) {
	const { topology, destination, selected } = input;
	const project = settings.projects.find(p => p.id === input.project);
	if (!project) throw new Error('The active book changed.');
	let statuses = settings.itemStatuses, goals = settings.folderWordGoals, collapsed = settings.collapsedFolders;
	// Cut marks (manuscript content exclusion) follow moves like statuses; the native rename handler stands aside.
	const marksBefore = settings.excludedManuscriptPaths ?? {};
	let marks = marksBefore;
	// Events remembered for a cut Chapter follow their folder (and their own note) through the plan's moves.
	const cutEventsBefore = settings.cutChapterEvents ?? {};
	let cutEvents = cutEventsBefore;
	let revision = settings.revisionCompletion;
	const book = readBook(revision, input.project);
	if (book.problem) throw new Error(book.problem);
	const resets = [...input.changedBodies].flatMap(([path, sceneId]) => {
		const scene = book.record?.scenes[sceneId];
		if (!scene) return [];
		if (scene.path !== path) throw new Error('The revision locator changed for ' + path);
		return [{ sceneId, passIds: Object.keys(scene.passes) }];
	});
	if (resets.length) revision = resetCompletion(revision, input.project, resets);
	for (const step of topology.changes) {
		if (step.kind !== 'move') continue;
		statuses = migrateItemPaths(statuses, step.from, step.to);
		marks = migrateItemPaths(marks, step.from, step.to);
		cutEvents = migrateCutChapterEvents(cutEvents, step.from, step.to);
		goals = migrateItemPaths(goals, step.from, step.to);
		collapsed = migrateCollapsedFolderPaths(collapsed, step.from, step.to);
		revision = migrateCompletionPaths(revision, step.from, step.to) as typeof revision;
	}
	const direct = selected.flatMap(path => settings.itemStatuses[path] ?? []);
	const authorStatuses = (path: string | null, ids: string[]) => {
		if (path && ids.length) statuses = { ...statuses, [path]: [...new Set(ids)] };
	};
	if (input.split) {
		authorStatuses(input.folder ? topology.chapter : topology.continuation, direct);
		if (input.folder && topology.continuation && input.changedBodies.size)
			authorStatuses(topology.continuation, settings.itemStatuses[[...input.changedBodies.keys()][0]!] ?? []);
	} else authorStatuses(topology.activePath(destination), direct);
	// A split never makes a cut item's new part active (CX-06): a directly cut source marks the new Chapter or the
	// continuation directly; one cut through its folder passes it on, because the new part is created beside it.
	const markDirectly = (path: string | null) => { if (path && marks[path] !== true) marks = { ...marks, [path]: true }; };
	if (input.split) {
		const splitScene = input.folder ? (input.changedBodies.size ? [...input.changedBodies.keys()][0]! : null) : selected[0] ?? null;
		if (input.folder && marksBefore[destination] === true) markDirectly(topology.chapter);
		if (splitScene && marksBefore[splitScene] === true) markDirectly(topology.continuation);
	} else {
		// A mixed merge follows the item it was started from (the survivor, D02); the review names the change.
		const survivorCut = isCut(marksBefore, destination);
		for (const path of selected) {
			if (path === destination || isCut(marksBefore, path) === survivorCut) continue;
			const title = manuscriptTitle(path);
			review.add({ key: 'manuscript-cut/' + path, group: 'Manuscript cut', subject: title,
				consequence: input.folder
					? survivorCut ? `“${title}” joins a cut Chapter: its scenes are cut from the manuscript with it.`
						: `“${title}” is cut and joins an active Chapter: its scenes count as manuscript again, except scenes cut on their own.`
					: survivorCut ? `“${title}” joins a cut scene and is cut from the manuscript with it.`
						: `Cut text from “${title}” joins an active scene and counts as manuscript again.` });
		}
	}
	let partialGoal = false;
	if (input.folder) {
		const explicit = selected.map(path => {
			const n = settings.folderWordGoals[path];
			if (n !== undefined && manuscriptGoal(n) === null) throw new Error('Invalid Chapter goal at ' + path);
			return n ?? null;
		});
		const update = (path: string, value: number | null) => {
			goals = { ...goals };
			if (value === null) delete goals[path]; else goals[path] = value;
		};
		if (input.split && explicit[0] != null) {
			if (!input.splitWords || !topology.chapter) throw new Error('Missing Chapter word totals.');
			const [a, b] = splitExplicitGoal(explicit[0], ...input.splitWords, destination, review);
			update(topology.activePath(destination), a);
			update(topology.chapter, b);
		} else if (!input.split && explicit.some(n => n !== null)) {
			update(topology.activePath(destination), mergeExplicitGoals(explicit, MANUSCRIPT_GOAL_MAX, destination, review));
			partialGoal = explicit.includes(null);
		}
	}
	const comments = settings.comments.map(comment => {
		const replacement = input.commentEdits.get(comment.id);
		if (replacement && comment.projectId && comment.projectId !== input.project) throw new Error('The comment belongs to another book.');
		const path = topology.physicalPath(comment.path);
		return replacement ?? (comment.path === path ? comment : { ...comment, path });
	});
	return { values: { itemStatuses: statuses, folderWordGoals: goals, collapsedFolders: collapsed, comments,
		...(marks !== marksBefore || settings.excludedManuscriptPaths !== undefined ? { excludedManuscriptPaths: marks } : {}),
		...(cutEvents !== cutEventsBefore || settings.cutChapterEvents !== undefined ? { cutChapterEvents: cutEvents } : {}),
		...(revision !== undefined ? { revisionCompletion: revision } : {}),
		...(input.claimTrash ? { projects: associateProjectFolder(settings.projects, input.project, 'trashFolderName', input.claimTrash) } : {}) }, partialGoal };
}
