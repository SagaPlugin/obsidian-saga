import { TFile, type App } from 'obsidian';
import {
	configuredPathKey,
	derivedProjectImagesFolder,
	isProjectCoverExtension,
	normalizeCoverImagePath,
	type EffectiveProjectFolder,
	type SagaProject,
} from './projects';
import { ensureVaultFolder } from '../shared/safe-file-create';

/** An image picked in the vault, or a file's bytes picked from the computer. */
export type ProjectCoverSource =
	| { kind: 'vault'; path: string }
	| { kind: 'data'; name: string; data: ArrayBuffer };

export interface ImportedProjectCover {
	path: string;
	/** The file this import created; null when the chosen image already was in the project's `Images` folder. */
	created: TFile | null;
}

export const PROJECT_COVER_FORMATS = 'PNG, JPEG, GIF, WebP, SVG, BMP or AVIF';

/** The configured cover as a vault image, or null (no cover, missing, a folder, or an unsupported type). */
export function projectCoverFile(app: App, project: Pick<SagaProject, 'coverImage'> | null | undefined): TFile | null {
	const path = normalizeCoverImagePath(project?.coverImage);
	if (!path) return null;
	const file = app.vault.getAbstractFileByPath(path);
	return file instanceof TFile && isProjectCoverExtension(file.extension) ? file : null;
}

/** Splits a picked file name into a safe stem and its extension; null for a name without a supported image extension. */
export function projectCoverName(name: string): { stem: string; extension: string } | null {
	const base = name.replace(/\\/g, '/').split('/').pop() ?? '';
	const dot = base.lastIndexOf('.');
	if (dot < 0) return null;
	const extension = base.slice(dot + 1).toLocaleLowerCase();
	if (!isProjectCoverExtension(extension)) return null;
	const stem = Array.from(base.slice(0, dot), character => character.charCodeAt(0) < 32 || '\\/:*?"<>|#^[]'.includes(character) ? '-' : character)
		.join('').replace(/\s+/g, ' ').trim().replace(/[. ]+$/g, '').slice(0, 100).replace(/[. ]+$/g, '');
	return { stem: stem || 'Cover', extension };
}

/**
 * `<folder>/<stem>.<ext>`, or `<stem> 1.<ext>`, `<stem> 2.<ext>` … when that name is taken (compared without case,
 * as on case-insensitive file systems). Never names an existing file or folder.
 */
export function availableProjectCoverPath(folderPath: string, existingNames: readonly string[], stem: string, extension: string): string {
	const taken = new Set(existingNames.map(name => name.toLocaleLowerCase()));
	const prefix = configuredPathKey(folderPath);
	for (let index = 0; ; index++) {
		const name = `${stem}${index ? ` ${index}` : ''}.${extension}`;
		if (!taken.has(name.toLocaleLowerCase())) return `${prefix ? `${prefix}/` : ''}${name}`;
	}
}

/**
 * Copies the chosen image into `<project folder>/Images/`, creating the project folder and `Images` only now.
 * The copy gets a free name, so no existing file is ever overwritten; the source is never changed. An image
 * already in this project's `Images` folder is used as it is.
 */
export async function importProjectCover(app: App, scope: EffectiveProjectFolder, source: ProjectCoverSource,
	claimProjectFolder?: () => Promise<string>): Promise<ImportedProjectCover> {
	if (scope.status !== 'ready' || !scope.projectFolder) {
		throw new Error(scope.status === 'unset' ? 'Choose a Planning root before adding a cover image.' : scope.message ?? 'The project folder is unavailable.');
	}
	const imagesPath = derivedProjectImagesFolder(scope.projectFolder);
	let name: string;
	let read: () => Promise<ArrayBuffer>;
	if (source.kind === 'vault') {
		const file = app.vault.getAbstractFileByPath(source.path);
		if (!(file instanceof TFile)) throw new Error(`${source.path} no longer exists.`);
		if (!isProjectCoverExtension(file.extension)) throw new Error(`Choose a ${PROJECT_COVER_FORMATS} image.`);
		if (configuredPathKey(file.parent?.path ?? '').toLocaleLowerCase() === imagesPath.toLocaleLowerCase()) return { path: file.path, created: null };
		name = file.name;
		read = () => app.vault.readBinary(file);
	} else {
		name = source.name;
		read = () => Promise.resolve(source.data);
	}
	const parsed = projectCoverName(name);
	if (!parsed) throw new Error(`Choose a ${PROJECT_COVER_FORMATS} image.`);
	const data = await read();
	// A proposed project folder is associated before it is first created.
	if (scope.associated === false) {
		if (!claimProjectFolder) throw new Error('The project folder is not associated yet.');
		if (configuredPathKey(await claimProjectFolder()).toLocaleLowerCase() !== configuredPathKey(scope.projectFolder).toLocaleLowerCase())
			throw new Error('The project folder changed while the cover was imported. Try again.');
	}
	await ensureVaultFolder(app, scope.projectFolder, 'project images');
	const folder = await ensureVaultFolder(app, imagesPath, 'project images');
	const path = availableProjectCoverPath(folder.path, folder.children.map(child => child.name), parsed.stem, parsed.extension);
	// createBinary refuses an existing path, so a file appearing meanwhile is never overwritten.
	const created = await app.vault.createBinary(path, data);
	return { path: created.path, created };
}

/** Image files in the vault a cover can be chosen from, by path. */
export function projectCoverCandidates(app: App): TFile[] {
	return app.vault.getFiles().filter(file => isProjectCoverExtension(file.extension)).sort((left, right) => left.path.localeCompare(right.path));
}
