import { binderCoreTitle, newBinderItemName } from './binder-items';
import { containsPath } from '../snapshots/snapshot-paths';

/**
 * Transient Binder multi-selection rules. The selection holds explicitly clicked
 * Binder rows only; folders never select their hidden descendants. Everything
 * derived from it (manuscript scenes, structural operations) is computed here.
 */

export type BinderSelectionMode = 'replace' | 'toggle' | 'range' | 'toggle-range';

export interface BinderSelectionState {
	selection: string[];
	anchor: string | null;
}

export function compareBinderPaths(left: string, right: string): number {
	return left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
}

/** Deduplicated paths in Binder order (numeric-aware, case-insensitive full path). */
export function orderBinderPaths(paths: readonly string[]): string[] {
	return [...new Set(paths)].sort(compareBinderPaths);
}

function isStrictAncestor(parent: string, path: string): boolean {
	return parent !== path && containsPath(parent, path);
}

/** Drop every path already covered by a selected ancestor so structural operations act once per item. */
export function topLevelBinderPaths(paths: readonly string[]): string[] {
	const ordered = orderBinderPaths(paths);
	return ordered.filter(path => !ordered.some(other => isStrictAncestor(other, path)));
}

export function selectionModeForClick(event: { shiftKey: boolean; ctrlKey: boolean; metaKey: boolean }, isMac: boolean): BinderSelectionMode {
	const toggle = isMac ? event.metaKey : event.ctrlKey;
	if (event.shiftKey) return toggle ? 'toggle-range' : 'range';
	return toggle ? 'toggle' : 'replace';
}

/** Contiguous visible rows between anchor and target, inclusive, in visible order. */
export function binderRangeSelection(visiblePaths: readonly string[], anchor: string, target: string): string[] | null {
	const from = visiblePaths.indexOf(anchor);
	const to = visiblePaths.indexOf(target);
	if (from < 0 || to < 0) return null;
	return visiblePaths.slice(Math.min(from, to), Math.max(from, to) + 1);
}

export function nextBinderSelection(
	state: BinderSelectionState,
	path: string,
	mode: BinderSelectionMode,
	visiblePaths: readonly string[],
): BinderSelectionState {
	if (mode === 'toggle') {
		const selection = state.selection.includes(path)
			? state.selection.filter(selected => selected !== path)
			: [...state.selection, path];
		return { selection, anchor: path };
	}
	if (mode === 'range' || mode === 'toggle-range') {
		const range = state.anchor ? binderRangeSelection(visiblePaths, state.anchor, path) : null;
		if (!range) return { selection: [path], anchor: path };
		const selection = mode === 'range' ? range : [...state.selection, ...range.filter(item => !state.selection.includes(item))];
		return { selection, anchor: state.anchor };
	}
	return { selection: [path], anchor: path };
}

export interface BinderPathEvent {
	type: 'create' | 'delete' | 'rename';
	path: string;
	oldPath?: string;
}

/** Follow renames/deletes so surviving selected items stay selected; returns the same array when unchanged. */
export function migrateBinderSelection(
	selection: string[],
	events: readonly BinderPathEvent[],
	isEligible: (path: string) => boolean,
): string[] {
	let next = selection;
	for (const event of events) {
		if (event.type === 'rename' && event.oldPath) {
			const oldPath = event.oldPath;
			if (!next.some(path => containsPath(oldPath, path))) continue;
			next = next.map(path => containsPath(oldPath, path) ? `${event.path}${path.slice(oldPath.length)}` : path);
		} else if (event.type === 'delete') {
			if (!next.some(path => containsPath(event.path, path))) continue;
			next = next.filter(path => !containsPath(event.path, path));
		}
	}
	const eligible = next.filter(isEligible);
	const deduplicated = [...new Set(eligible)];
	if (deduplicated.length === selection.length && deduplicated.every((path, index) => path === selection[index])) return selection;
	return deduplicated;
}

/** Deduplicated union of every selected Scene (folders expand recursively), always in Binder order. */
export function binderSelectionScenePaths(selection: readonly string[], expand: (path: string) => readonly string[]): string[] {
	const scenes = new Set<string>();
	for (const path of topLevelBinderPaths(selection)) {
		for (const scene of expand(path)) scenes.add(scene);
	}
	return [...scenes].sort(compareBinderPaths);
}

export interface BinderMoveItem {
	path: string;
	name: string;
	isFolder: boolean;
	extension?: string;
}

export type BinderGroupMovePlan =
	| { kind: 'move'; steps: { from: string; to: string }[] }
	| { kind: 'noop' }
	| { kind: 'error'; message: string };

function parentPath(path: string): string {
	const separator = path.lastIndexOf('/');
	return separator < 0 ? '' : path.slice(0, separator);
}

/**
 * The folder row to mark as holding the active Scene: its direct parent, only while the
 * stacked manuscript spans more than one folder. A single-folder stack needs no marker,
 * and Scenes directly in the manuscript root have no chapter row.
 */
export function activeChapterFolderPath(activeScenePath: string, stackedScenePaths: readonly string[], rootPath: string): string | null {
	if (!activeScenePath) return null;
	const chapter = parentPath(activeScenePath);
	if (!chapter || chapter === rootPath) return null;
	let stacked = false;
	let otherFolder = false;
	for (const path of stackedScenePaths) {
		if (path === activeScenePath) stacked = true;
		else if (parentPath(path) !== chapter) otherFolder = true;
		if (stacked && otherFolder) return chapter;
	}
	return null;
}

/**
 * Append a group of Binder items at the end of one destination folder, preserving
 * their relative Binder order. Each item takes the next unused numeric prefix after
 * every current destination sibling, so existing items are never renumbered and no
 * new name can collide with a name that is still occupied mid-move.
 */
export function planBinderGroupMove(
	items: readonly BinderMoveItem[],
	destinationPath: string,
	destinationChildNames: readonly string[],
): BinderGroupMovePlan {
	const destination = destinationPath === '/' ? '' : destinationPath;
	const byPath = new Map(items.map(item => [item.path, item]));
	const ordered = topLevelBinderPaths(items.map(item => item.path)).map(path => byPath.get(path)!);
	if (!ordered.length) return { kind: 'noop' };
	if (ordered.some(item => item.isFolder && containsPath(item.path, destination))) {
		return { kind: 'error', message: 'A folder cannot be moved into itself.' };
	}

	const sortedChildren = [...destinationChildNames].sort(compareBinderPaths);
	const tail = sortedChildren.slice(sortedChildren.length - ordered.length);
	if (ordered.every((item, index) => parentPath(item.path) === destination && tail[index] === item.name)) return { kind: 'noop' };

	const siblings = [...destinationChildNames];
	const steps: { from: string; to: string }[] = [];
	for (const item of ordered) {
		const extension = item.isFolder ? undefined : item.extension;
		const name = newBinderItemName(binderCoreTitle(item.name, item.isFolder, extension), siblings, extension);
		siblings.push(name);
		const to = destination ? `${destination}/${name}` : name;
		if (to !== item.path) steps.push({ from: item.path, to });
	}
	return steps.length ? { kind: 'move', steps } : { kind: 'noop' };
}

/**
 * Whether a status choice shows as checked for the given explicitly selected items:
 * `null` is "No status". A status is checked only when every item carries it.
 */
export function batchStatusChecked(itemStatuses: Record<string, string[]>, paths: readonly string[], statusId: string | null): boolean {
	return paths.every(path => {
		const ids = itemStatuses[path] ?? [];
		return statusId === null ? ids.length === 0 : ids.includes(statusId);
	});
}

/**
 * Apply one status choice to exactly the given paths (never their descendants), in place.
 * `null` clears; a status carried by every item is removed from all, otherwise added to all.
 */
export function applyBatchStatus(itemStatuses: Record<string, string[]>, paths: readonly string[], statusId: string | null): void {
	const removing = statusId !== null && batchStatusChecked(itemStatuses, paths, statusId);
	for (const path of paths) {
		const current = itemStatuses[path] ?? [];
		const next = statusId === null ? []
			: removing ? current.filter(id => id !== statusId)
			: current.includes(statusId) ? current : [...current, statusId];
		if (next.length) itemStatuses[path] = next;
		else delete itemStatuses[path];
	}
}
