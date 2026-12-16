import { legacySnapshotPath, operationalParentPath, projectOperationalPath } from '../core/projects';

export function cleanVaultPath(path: string): string {
	return path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/^\.$/, '');
}

export function containsPath(parent: string, path: string): boolean {
	const root = cleanVaultPath(parent), child = cleanVaultPath(path);
	return !root || child === root || child.startsWith(root + '/');
}

/** `<manuscript parent>/Snapshots/<project folder>`, or the shared folder itself without a project folder name. */
export function snapshotFolderPath(targetFolder: string, folderName?: string): string {
	if (folderName) return projectOperationalPath(targetFolder, 'Snapshots', folderName);
	const legacy = legacySnapshotPath(targetFolder);
	return cleanVaultPath(targetFolder).toLocaleLowerCase() === legacy.toLocaleLowerCase() ? `${legacy} archive` : legacy;
}

export function trashFolderPath(targetFolder: string, folderName: string): string {
	return projectOperationalPath(targetFolder, 'Trash', folderName);
}

export function operationalFolderPaths(targetFolder: string): string[] {
	return [legacySnapshotPath(targetFolder), operationalParentPath(targetFolder, 'Trash')];
}

export function snapshotDate(date = new Date()): string {
	return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function snapshotLabel(label: string): string {
	return Array.from(label, character => character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character) ? '-' : character)
		.join('').replace(/\s+/g, ' ').trim().replace(/[. ]+$/, '');
}

export const SNAPSHOT_PENDING_PREFIX = '__saga_snapshot_pending_';
export const LEGACY_SNAPSHOT_PENDING_PREFIX = '__scene_stacker_snapshot_pending_';

const SNAPSHOT_PENDING_PREFIXES = [SNAPSHOT_PENDING_PREFIX, LEGACY_SNAPSHOT_PENDING_PREFIX] as const;

/** Recognizes current and pre-rename unfinished snapshot names through one compatibility path. */
export function isSnapshotPendingName(name: string): boolean {
	return SNAPSHOT_PENDING_PREFIXES.some(prefix => name.startsWith(prefix));
}
