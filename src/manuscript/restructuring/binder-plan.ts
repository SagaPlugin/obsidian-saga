import { TFile, TFolder, type TAbstractFile } from 'obsidian';
import { binderCoreTitle, newBinderItemName, planBinderRename, planBinderReorder, type BinderReorderItem } from '../../binder/binder-items';
import { compareBinderPaths } from '../../binder/binder-selection';
import { sceneChapterFolder } from '../../planning/scenes/planning-chapter-sync';
import { hasChapterSubfolder } from '../../planning/scenes/planning-scene-sync';
import { validChapterFolderPath } from '../../planning/planning-model';
import { planBodySplit } from './body-plan';

type Item = TFile | TFolder;
function scene(file: TAbstractFile): file is TFile {
	return file instanceof TFile && file.extension.toLowerCase() === 'md';
}
function rows(folder: TFolder): Item[] {
	return folder.children.filter((child): child is Item => scene(child) || child instanceof TFolder)
		.sort((a, b) => compareBinderPaths(a.path, b.path));
}
function chapterScenes(root: TFolder, chapter: TFolder): TFile[] {
	if (!validChapterFolderPath(root.path, chapter.path) || hasChapterSubfolder(chapter, root.path))
		throw new Error(`Choose a lowest-level Chapter folder: ${chapter.path}.`);
	const scenes = rows(chapter).filter(scene);
	if (!scenes.length) throw new Error(`Cannot establish a Chapter with scenes at ${chapter.path}.`);
	return scenes;
}

/** Source names are already Binder names. The new item is "<title> (New)", then "(New 2)", "(New 3)"…; a source that is
 * itself a continuation contributes its base title, so repeated splits never stack suffixes (owner decision 2026-12-05).
 */
function continuation(item: Item, siblingNames: readonly string[]) {
	const folder = item instanceof TFolder;
	const extension = item instanceof TFile ? item.extension : undefined;
	const title = (binderCoreTitle(item.name, folder, extension) || (folder ? 'Chapter' : 'Scene')).replace(/ \(New(?: \d+)?\)$/u, '') || (folder ? 'Chapter' : 'Scene');
	const used = new Set(siblingNames.map(name => binderCoreTitle(name, folder, extension).toLowerCase()));
	let number = 1;
	const label = () => `${title} (New${number > 1 ? ' ' + number : ''})`;
	while (used.has(label().toLowerCase())) number++;
	const core = label();
	const validation = planBinderRename(item.path, item.name, folder, extension, core, []);
	if (validation.kind === 'error') throw new Error(validation.message);
	return newBinderItemName(core, siblingNames, extension);
}

const childPath = (parent: string, name: string) => parent === '/' ? name : parent + '/' + name;

/** Reorder only participating Binder items. An asset may occupy a final or parking name. */
function order(items: readonly BinderReorderItem[], parent: string, reserved: readonly string[]) {
	const moves = planBinderReorder(items, parent === '/' ? '' : parent);
	const occupied = new Set(reserved.map(path => path.toLowerCase()));
	for (const { to } of moves) if (occupied.has(to.toLowerCase())) throw new Error(`The reorder would move onto ${to}.`);
	return moves;
}
function insertion(parent: TFolder, source: Item, name: string, eligible: (path: string) => boolean) {
	const items: BinderReorderItem[] = rows(parent).filter(item => eligible(item.path));
	const at = items.findIndex(item => item === source);
	if (at < 0) throw new Error('The original Binder item moved.');
	const path = childPath(parent.path, name);
	const paths = new Set(items.map(item => item.path));
	const reserved = parent.children.filter(child => !paths.has(child.path)).map(child => child.path);
	items.splice(at + 1, 0, { name, path });
	return order(items, parent.path, reserved);
}

/** The tree and actual right-clicked object are from the same current project capture.
 * The host supplies its normal active-manuscript eligibility test, including operational roots.
 * No lens rows, editor focus or click order enter this plan.
 */
export function prepareBinderMerge(root: TFolder, destination: Item, selected: readonly Item[],
	eligible: (path: string) => boolean) {
	const parent = destination.parent;
	const members = new Set(selected);
	if (!parent || !members.has(destination) || members.size < 2)
		throw new Error('Right-click the destination in a selection of at least two siblings.');
	const folders = destination instanceof TFolder;
	for (const item of members) {
		if (!eligible(item.path) || item === root || item.parent !== parent || (folders ? !(item instanceof TFolder) : !scene(item)))
			throw new Error('Choose consecutive siblings of one kind in the active manuscript.');
	}
	const siblings = rows(parent).filter(item => eligible(item.path)), start = siblings.findIndex(item => members.has(item));
	const ordered = siblings.slice(start, start + members.size);
	if (start < 0 || ordered.length !== members.size || ordered.some(item => !members.has(item)))
		throw new Error('The selection must be consecutive in the unfiltered Binder.');
	const absorbed = ordered.filter(item => item !== destination);
	const remaining = siblings.filter(item => !members.has(item) || item === destination);
	const paths = new Set(siblings.map(item => item.path));
	const reserved = parent.children.filter(item => !paths.has(item.path)).map(item => item.path);
	const parentMoves = order(remaining, parent.path, reserved);
	if (!folders) return { kind: 'merge-scenes' as const, destination, absorbed, parentMoves, scenes: ordered.filter(scene) };
	const chapters = ordered.filter((item): item is TFolder => item instanceof TFolder);
	const scenes = chapters.flatMap(item => chapterScenes(root, item));
	const assets = chapters.filter(item => item !== destination).flatMap(item => item.children.filter(child => !scene(child)));
	const sceneMoves = order(scenes, destination.path, destination.children.filter(child => !scene(child)).map(child => child.path));
	return { kind: 'merge-chapters' as const, destination, absorbed, parentMoves, sceneMoves, scenes, assets };
}

export function prepareBinderSplit(root: TFolder, source: TFile, body: string, at: number, chapter: boolean,
	eligible: (path: string) => boolean) {
	const parent = source.parent;
	if (!parent || !scene(source) || !eligible(source.path) || !parent.children.includes(source))
		throw new Error('The scene is unavailable in the active manuscript.');
	const cut = planBodySplit(body, at, chapter);
	if (!chapter) {
		if (cut.kind !== 'middle') throw new Error('Choose a position within the scene.');
		const newSceneName = continuation(source, parent.children.map(child => child.name));
		return { kind: 'split-scene' as const, source, cut, newSceneName, parentMoves: insertion(parent, source, newSceneName, eligible) };
	}
	if (!parent.parent || sceneChapterFolder(root.path, source.path) !== parent.path)
		throw new Error('Choose a scene in a Chapter to split its folder.');
	const scenes = chapterScenes(root, parent), index = scenes.indexOf(source);
	const boundary = cut.kind === 'start' ? index : index + 1;
	const stay = scenes.slice(0, boundary), move = scenes.slice(boundary);
	if (index < 0 || !stay.length || (!move.length && cut.kind !== 'middle'))
		throw new Error('The boundary must leave at least one scene in each Chapter.');
	const newChapterName = continuation(parent, parent.parent.children.map(child => child.name));
	const folderPath = childPath(parent.parent.path, newChapterName);
	const newSceneName = cut.kind === 'middle' ? continuation(source, move.map(child => child.name)) : null;
	const content = newSceneName ? [{ path: childPath(folderPath, newSceneName), name: newSceneName }, ...move] : move;
	return { kind: 'split-chapter' as const, source, chapter: parent, cut, stay, move, newChapterName, newSceneName,
		sceneMoves: order(content, folderPath, []), parentMoves: insertion(parent.parent, parent, newChapterName, eligible) };
}
