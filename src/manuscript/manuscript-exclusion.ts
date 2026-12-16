/**
 * Manuscript content exclusion: Binder items cut from the manuscript in place
 * (docs/architecture.md › Manuscript content exclusion). A cut item keeps working as an ordinary scene or folder;
 * only the book's output and measurements leave it out (export of the whole book, word totals and goals,
 * statistics, Pacing and Chapter numbering).
 *
 * Direct marks are one vault-local path record in Saga's settings, kept like `itemStatuses` and moved by the
 * same rename handling (`migrateItemPaths`). An item is cut when it, or any folder above it, carries a direct
 * mark. Pure: no vault access.
 */

/** Settings shape: each directly marked Binder path maps to `true`. */
export type ManuscriptExclusions = Record<string, true>;

/** Fired on `window` after the direct marks change (detail: the changed paths, when known). */
export const MANUSCRIPT_EXCLUSION_CHANGED = 'saga-manuscript-exclusion-changed';

/** Keeps only well-formed entries; anything else is dropped on load. */
export function normalizeManuscriptExclusions(value: unknown): ManuscriptExclusions {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const result: ManuscriptExclusions = {};
	for (const [path, marked] of Object.entries(value)) if (path && marked === true) result[path] = true;
	return result;
}

/** Whether the path carries a direct mark. */
export function isDirectlyCut(marks: ManuscriptExclusions, path: string): boolean {
	return marks[path] === true;
}

/** The nearest directly marked folder above the path, or null. */
export function cutAncestor(marks: ManuscriptExclusions, path: string): string | null {
	for (let end = path.lastIndexOf('/'); end > 0; end = path.lastIndexOf('/', end - 1)) {
		const folder = path.slice(0, end);
		if (marks[folder] === true) return folder;
	}
	return null;
}

/** Cut directly or through a marked folder above it. */
export function isCut(marks: ManuscriptExclusions, path: string): boolean {
	if (!path) return false;
	return marks[path] === true || cutAncestor(marks, path) !== null;
}

/** A predicate over the marks; an empty record answers false without walking any path. */
export function cutPredicate(marks: ManuscriptExclusions): (path: string) => boolean {
	if (!Object.keys(marks).length) return () => false;
	return path => isCut(marks, path);
}

/**
 * A folder that directly holds scenes is a cut Chapter when it is cut itself or all of its own scenes are: it has no
 * Chapter number (see `timelineChapterFolders`). `ownScenes` are the scenes directly inside it; a folder without any
 * is not a Chapter, so it is never a cut one either.
 */
export function isCutChapter(cut: (path: string) => boolean, folder: string, ownScenes: readonly string[]): boolean {
	return ownScenes.length > 0 && (cut(folder) || ownScenes.every(cut));
}

/** Scene paths that are not cut, in the given order. */
export function activeScenePaths(scenes: readonly string[], cut: (path: string) => boolean): string[] {
	return scenes.filter(path => !cut(path));
}

/**
 * Whether a folder's own content is what it measures: a cut folder measures all of its descendants (they are all
 * cut with it), an active folder only its active descendants.
 */
export function folderMeasuresScene(cut: (path: string) => boolean, folder: string, scene: string): boolean {
	return cut(folder) || !cut(scene);
}

/**
 * The marks after cutting (`cut: true`) or returning (`cut: false`) Binder items. Cutting marks each item
 * directly, and keeps existing marks inside it, so a scene cut on its own stays cut if its folder returns later.
 * Returning removes only the items' own marks. The manuscript root is never marked. Returns the same record when
 * nothing changes.
 */
export function setManuscriptCut(marks: ManuscriptExclusions, paths: readonly string[], cut: boolean, root: string): ManuscriptExclusions {
	const rootKey = root.replace(/^\/+|\/+$/gu, '');
	let next: ManuscriptExclusions | null = null;
	for (const path of paths) {
		if (!path || path === '/' || path === rootKey) continue;
		if (cut === (marks[path] === true)) continue;
		next ??= { ...marks };
		if (cut) next[path] = true;
		else delete next[path];
	}
	return next ?? marks;
}

/** The menu action that applies to every item: Return when all of them are directly cut, otherwise Cut. */
export function manuscriptCutAction(marks: ManuscriptExclusions, paths: readonly string[]): 'cut' | 'return' {
	return paths.length > 0 && paths.every(path => marks[path] === true) ? 'return' : 'cut';
}

/** Marks whose path is the item or lies under it (a permanent delete removes them, like folder goals). */
export function exclusionsUnder(marks: ManuscriptExclusions, path: string): string[] {
	return Object.keys(marks).filter(key => key === path || key.startsWith(`${path}/`));
}

/**
 * Calls `listener` after the cut marks change; returns the unsubscribe. A host without window events (the Node
 * regression harness's stub) has nothing to listen to.
 */
export function subscribeManuscriptExclusion(listener: () => void): () => void {
	if (typeof window === 'undefined' || typeof window.addEventListener !== 'function') return () => {};
	const handler = () => listener();
	window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, handler);
	return () => window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, handler);
}
