/**
 * The export scope. The dialog is bound to its project and target Binder rows, not to a frozen scene list: the
 * inventory is resolved when the writer presses Export, so a scene added or renamed meanwhile is included in its
 * Binder position. Rows and results are validated against the captured project ID, root and operational paths,
 * because the collector silently skips missing paths and does not check project ownership.
 *
 * A selection exports what the Binder shows for it: an active Narrative lens filters the scenes of selected folders
 * by the Binder's own rule (matched or revealed scenes, plus scenes selected directly). The entire book is exported
 * whole, lens or not (owner decision, 2026-12-09). Chapter numbers always come from the whole book.
 *
 * Cut items (manuscript content exclusion): the whole book (the project card, Entire book or the lens view of the
 * card) leaves cut scenes out; a selection below the root exports what it covers, cut scenes included, and reports
 * them so the dialog can warn (owner decision CX-04). Chapter numbers come from the book's active scenes.
 */
import { TFile, TFolder, type App } from 'obsidian';
import { binderLensScenes, collectBinderScenes } from '../../core/store';
import { binderCoreTitle } from '../../binder/binder-items';
import { containsPath, operationalFolderPaths } from '../../snapshots/snapshot-paths';

export interface ExportScope {
	readonly projectId: string;
	/** The manuscript root as the Binder shows it (the project card's path). */
	readonly root: string;
	/** The context rows: the project card, a folder, a scene or the top-level multi-selection. */
	readonly rows: readonly string[];
}

export interface ResolvedScope {
	readonly files: TFile[];
	readonly all: string[];
	/** Whether a Narrative lens filtered the selection. */
	readonly lens: boolean;
	/** The book's scenes that are not cut, in Binder order (Chapter numbering). Equals `all` with nothing cut. */
	readonly active: string[];
	/** Cut scenes this export includes (a selection only). */
	readonly cut: string[];
	/** Cut scenes the whole book leaves out. */
	readonly omitted: number;
}

const key = (path: string) => path.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '').toLocaleLowerCase();

export function isWholeBook(scope: ExportScope): boolean {
	return scope.rows.length === 1 && key(scope.rows[0]!) === key(scope.root);
}

const eligible = (path: string, root: string, operational: readonly string[]) =>
	containsPath(root, path) && !operational.some(folder => containsPath(folder, path));

/**
 * Current eligible scenes of the scope (or the whole book), in Binder order. Throws a readable reason for a changed
 * project or root, a target row that no longer exists, or an empty scope.
 */
export function resolveScope(app: App, scope: ExportScope, wholeBook: boolean, current: { projectId: string | null; root: string | null },
	isCut: (path: string) => boolean = () => false): ResolvedScope {
	if (current.projectId !== scope.projectId || current.root === null || key(current.root) !== key(scope.root))
		throw new Error('The active project or its manuscript folder changed. Open the export again.');
	const operational = operationalFolderPaths(scope.root);
	const rootItem = scope.root ? app.vault.getAbstractFileByPath(scope.root) : app.vault.getRoot();
	if (!(rootItem instanceof TFolder)) throw new Error('The manuscript folder no longer exists.');
	const rows = wholeBook ? [scope.root] : [...scope.rows];
	for (const row of rows) {
		const item = key(row) === key(scope.root) ? rootItem : app.vault.getAbstractFileByPath(row);
		if (!item || !eligible(item.path === '/' ? '' : item.path, scope.root, operational))
			throw new Error(`"${binderCoreTitle(row.slice(row.lastIndexOf('/') + 1), false, 'md')}" is no longer in the manuscript.`);
	}
	const check = (files: TFile[]) => {
		for (const file of files) if (file.extension !== 'md' || !eligible(file.path, scope.root, operational))
			throw new Error(`"${file.basename}" is outside the manuscript.`);
		return files;
	};
	const all = check(collectBinderScenes(app, [scope.root]));
	let files = all, lens = false;
	if (!wholeBook) {
		const selected = check(collectBinderScenes(app, rows));
		const shown = binderLensScenes(selected.map(file => file.path), rows);
		const visible = new Set(shown.paths);
		files = selected.filter(file => visible.has(file.path));
		lens = shown.applied;
		if (!files.length && selected.length) throw new Error('No scene in the selection matches the Narrative lens. Clear the lens or choose Entire book.');
	}
	let omitted = 0, cut: string[] = [];
	if (wholeBook || isWholeBook(scope)) {
		const kept = files.filter(file => !isCut(file.path));
		omitted = files.length - kept.length;
		if (!kept.length && files.length) throw new Error(lens ? 'Every scene the Narrative lens shows is cut from the manuscript. Clear the lens or choose Entire book.'
			: 'Every scene is cut from the manuscript. Return scenes to the manuscript or export a selection.');
		files = kept;
	} else cut = files.filter(file => isCut(file.path)).map(file => file.path);
	if (!files.length) throw new Error(wholeBook ? 'The manuscript has no scenes to export.' : 'The selection has no scenes to export.');
	const allPaths = all.map(file => file.path);
	return { files, all: allPaths, lens, active: allPaths.filter(path => !isCut(path)), cut, omitted };
}
