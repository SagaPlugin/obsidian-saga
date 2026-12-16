import { TFolder, type App } from 'obsidian';
import { configuredPathKey } from '../core/projects';

/**
 * Outcome of creating one of Saga's `.base` files. `exists` covers any same-named child (any case, any kind);
 * `unavailable` means the target folder is not there (automatic creation stays silent about it). Messages are
 * complete sentences for a Notice.
 */
export type BaseCreationResult =
	| { status: 'created'; path: string }
	| { status: 'exists'; path: string }
	| { status: 'unavailable'; message: string }
	| { status: 'failed'; message: string };

/** Whether a direct child already occupies the Base's name (case-insensitive, any kind). */
export function baseNameTaken(childNames: readonly string[], fileName: string): boolean {
	const key = fileName.toLocaleLowerCase();
	return childNames.some(name => name.toLocaleLowerCase() === key);
}

export function baseRefused(fileName: string, reason: string): BaseCreationResult {
	return { status: 'unavailable', message: `Could not create ${fileName}: ${reason}` };
}

/** Creates `<folder>/<fileName>` unless the folder is gone or the name is taken. Never overwrites; never throws. */
export async function createBaseIfAbsent(app: App, folderPath: string, fileName: string, content: () => string): Promise<BaseCreationResult> {
	const key = configuredPathKey(folderPath);
	const folder = key ? app.vault.getAbstractFileByPath(key) : app.vault.getRoot();
	if (!(folder instanceof TFolder)) return baseRefused(fileName, `${key || '/'} is not an existing folder.`);
	const taken = folder.children.find(child => baseNameTaken([child.name], fileName));
	if (taken) return { status: 'exists', path: taken.path };
	const path = key ? `${key}/${fileName}` : fileName;
	try {
		await app.vault.create(path, content());
		return { status: 'created', path };
	} catch (error) {
		// A file that appeared meanwhile is the Base (or a user file Saga leaves alone).
		if (app.vault.getAbstractFileByPath(path)) return { status: 'exists', path };
		return { status: 'failed', message: `Could not create ${fileName}: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/** The Notice text an explicit "Create … Base" command reports. */
export function baseCreationNotice(result: BaseCreationResult): string {
	switch (result.status) {
		case 'created': return `Created ${result.path}.`;
		case 'exists': return `${result.path} already exists. Saga left it unchanged.`;
		default: return result.message;
	}
}
