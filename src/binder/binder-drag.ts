export const BINDER_DRAG_START_DISTANCE = 4;

export type BinderDropPosition = 'top' | 'inside' | 'bottom';

export function passedBinderDragThreshold(
	startX: number,
	startY: number,
	clientX: number,
	clientY: number,
): boolean {
	return Math.hypot(clientX - startX, clientY - startY) >= BINDER_DRAG_START_DISTANCE;
}

export function binderDropPosition(
	clientY: number,
	top: number,
	height: number,
	isFolder = false,
): BinderDropPosition {
	if (isFolder) {
		const relativeY = clientY - top;
		if (relativeY < height / 3) return 'top';
		if (relativeY > height * 2 / 3) return 'bottom';
		return 'inside';
	}
	return clientY - top > height / 2 ? 'bottom' : 'top';
}

export function migrateCollapsedFolderPaths(
	collapsedFolders: Record<string, boolean>,
	oldPath: string,
	newPath: string,
): Record<string, boolean> {
	if (!oldPath || oldPath === newPath) return collapsedFolders;
	let changed = false;
	const next: Record<string, boolean> = {};
	for (const [path, collapsed] of Object.entries(collapsedFolders)) {
		if (path === oldPath || path.startsWith(`${oldPath}/`)) {
			next[`${newPath}${path.slice(oldPath.length)}`] = collapsed;
			changed = true;
		} else {
			next[path] = collapsed;
		}
	}
	return changed ? next : collapsedFolders;
}

export function onlyCollapsedFolderPaths(
	collapsedFolders: Record<string, boolean>,
): Record<string, boolean> {
	return Object.fromEntries(Object.entries(collapsedFolders).filter(([, collapsed]) => collapsed === true));
}

export function binderEdgeScrollSpeed(clientY: number, top: number, bottom: number): number {
	const height = Math.max(0, bottom - top);
	if (height === 0) return 0;
	const edgeSize = Math.min(64, height / 4);
	if (clientY < top + edgeSize) return -Math.max(4, Math.ceil((top + edgeSize - clientY) / 4));
	if (clientY > bottom - edgeSize) return Math.max(4, Math.ceil((clientY - (bottom - edgeSize)) / 4));
	return 0;
}
