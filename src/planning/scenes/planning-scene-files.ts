import { TFile, TFolder, type App } from 'obsidian';
import { binderCoreTitle, newBinderItemName, planBinderRename, stripBinderOrderPrefix } from '../../binder/binder-items';
import { changeManuscriptStructure } from '../../manuscript/manuscript-structure';

/** Binder and Planning use the same ordered Markdown creation path. */
export async function createOrderedScene(app: App, folderPath: string, title: string, content = '',
	beforeCreate?: (path: string) => void): Promise<TFile> {
	const folder = folderPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(folderPath);
	if (!(folder instanceof TFolder)) throw new Error('The manuscript folder is missing.');
	const cleanTitle = title.trim().replace(/\.md$/iu, '');
	const validation = planBinderRename('00_Untitled.md', '00_Untitled.md', false, 'md', cleanTitle, []);
	if (validation.kind === 'error') throw new Error(validation.message);
	const name = newBinderItemName(title, folder.children.map(child => child.name), 'md');
	const path = folderPath === '/' ? name : `${folderPath}/${name}`;
	if (app.vault.getAbstractFileByPath(path)) throw new Error('A scene with that ordered name already exists.');
	beforeCreate?.(path);
	return changeManuscriptStructure(() => app.vault.create(path, content));
}

/** Binder New Folder and Planning's chapter creation: last-sibling numbering and Binder name validation. */
export async function createOrderedChapterFolder(app: App, parentPath: string, title: string,
	beforeCreate?: (path: string) => void): Promise<TFolder> {
	const parent = parentPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(parentPath);
	if (!(parent instanceof TFolder)) throw new Error('The manuscript parent folder is missing.');
	const validation = planBinderRename('00_Untitled', '00_Untitled', true, undefined, title.trim(), []);
	if (validation.kind === 'error') throw new Error(validation.message);
	const name = newBinderItemName(title, parent.children.map(child => child.name));
	const path = parentPath === '/' ? name : `${parentPath}/${name}`;
	if (app.vault.getAbstractFileByPath(path)) throw new Error('A folder with that ordered name already exists.');
	beforeCreate?.(path);
	return app.vault.createFolder(path);
}

/**
 * A Canvas Chapter drop uses Binder's last-sibling ordering and, like Binder moves, `renameFile`: a raw vault rename
 * would leave links to the scene behind, the Scene of its Timeline Events included.
 */
export async function moveOrderedSceneToFolder(app: App, file: TFile, folderPath: string): Promise<string> {
	const folder = folderPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(folderPath);
	if (!(folder instanceof TFolder)) throw new Error('The connected Chapter folder is missing.');
	if (file.parent?.path === folder.path) return file.path;
	const name = newBinderItemName(binderCoreTitle(file.name, false, 'md'), folder.children.map(child => child.name), 'md');
	const path = folderPath === '/' ? name : `${folderPath}/${name}`;
	if (app.vault.getAbstractFileByPath(path)) throw new Error('A scene already occupies the destination path.');
	await changeManuscriptStructure(() => app.fileManager.renameFile(file, path));
	return path;
}

/**
 * Claims the project's Trash folder association (`<manuscript parent>/Trash/<project folder>`) and returns its
 * path; the folder itself is created by the move.
 */
export type ProjectTrashFolder = () => Promise<string>;

/** Move to Saga's project Trash without deleting prose or replacing the source file. */
export async function moveSceneToProjectTrash(app: App, file: TFile, trashFolder: ProjectTrashFolder): Promise<string> {
	return moveItemToProjectTrash(app, file, trashFolder, `${stripBinderOrderPrefix(file.basename)}.md`);
}

/** Folder identity includes Binder ordering; restore must not have to reconstruct it from a title. */
export async function moveFolderToProjectTrash(app: App, folder: TFolder, manuscriptRoot: string, trashFolder: ProjectTrashFolder): Promise<string> {
	if (folder.path === manuscriptRoot || folder.path === '/') throw new Error('Cannot move the manuscript root to Trash.');
	return moveItemToProjectTrash(app, folder, trashFolder, folder.name);
}

async function moveItemToProjectTrash(app: App, file: TFile | TFolder, trashFolder: ProjectTrashFolder, name: string): Promise<string> {
	const trash = await trashFolder();
	if (file.path === trash || trash.startsWith(`${file.path}/`)) throw new Error('Cannot move the Trash folder into itself.');
	const parent = trash.slice(0, trash.lastIndexOf('/'));
	for (const path of [parent, trash]) {
		if (!path) continue;
		const existing = app.vault.getAbstractFileByPath(path);
		if (existing && !(existing instanceof TFolder)) throw new Error(`${path} is occupied by a file.`);
		if (!existing) await app.vault.createFolder(path);
	}
	const path = projectTrashDestination(trash, name, file instanceof TFile ? '.md' : '', candidate => !!app.vault.getAbstractFileByPath(candidate));
	await changeManuscriptStructure(() => app.vault.rename(file, path));
	return path;
}

export function projectTrashDestination(trash: string, name: string, extension: string, occupied: (path: string) => boolean): string {
	const base = extension ? name.slice(0, -extension.length) : name;
	let path = `${trash}/${name}`, number = 1;
	while (occupied(path)) path = `${trash}/${base} (${number++})${extension}`;
	return path;
}
