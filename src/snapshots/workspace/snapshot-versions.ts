import { TFile, TFolder, type App, type TAbstractFile } from 'obsidian';
import { compareBinderPaths } from '../../binder/binder-selection';
import { inspectSceneId } from '../../planning/scenes/planning-scene-identity';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { rootRelativePath, type SnapshotSceneIdRecord } from '../snapshot-manifest';
import { containsPath, operationalFolderPaths } from '../snapshot-paths';
import { readLegacyScene, readPackageScene } from '../snapshot-reader';
import type { CaptureCoverage } from '../snapshot-correspondence';
import type { SnapshotPackage, SnapshotStore } from '../snapshot-store';

/**
 * One side of a workspace comparison (docs/architecture.md › Snapshots workspace): a protected package, a legacy in-vault copy or the current
 * manuscript. Each lists its scenes in its own order (captured order, Binder order for legacy copies as derived,
 * current Binder order) and reads one scene's body on request; nothing is read to list a package.
 */
export interface VersionScene {
	/** Relative to the manuscript root (packages, current); relative to the copy for a legacy copy (derived). */
	relative: string;
	id: SnapshotSceneIdRecord;
	/** The live note, for the current manuscript. */
	path?: string;
}
export type SceneText = { status: 'verified' | 'changed' | 'stored' | 'current'; body: string } | { status: 'unavailable'; reason: string };

export interface ComparableVersion {
	key: string;
	title: string;
	live: boolean;
	coverage: CaptureCoverage;
	scenes: VersionScene[];
	read(scene: VersionScene): Promise<SceneText>;
}

const text = (body: SceneText | { status: 'unavailable'; reason: string }): SceneText => body;
const decodeId = (raw: string): SnapshotSceneIdRecord => {
	const id = inspectSceneId(raw);
	return id.kind === 'valid' ? { kind: 'valid', id: id.id! } : id.kind === 'malformed' ? { kind: 'malformed', message: id.message ?? 'Malformed scene ID.' } : { kind: 'missing' };
};

export function packageVersion(store: SnapshotStore, pkg: SnapshotPackage, title: string): ComparableVersion {
	const manifest = pkg.manifest;
	if (!manifest) throw new Error('This snapshot is unavailable.');
	const payloadPath = new Map<string, string>();
	const scenes = manifest.scenes.map(scene => {
		const relative = rootRelativePath(manifest, scene.path);
		payloadPath.set(relative, scene.path);
		return { relative, id: scene.id };
	});
	return {
		key: `package:${pkg.captureId}`, title, live: false, scenes,
		coverage: {
			scope: manifest.scope, origin: manifest.origin, scenes: scenes.map(({ relative, id }) => ({ relative, id })),
			folders: manifest.entries.filter(entry => entry.kind === 'folder').map(entry => rootRelativePath(manifest, entry.path)),
		},
		read: async scene => {
			const read = await readPackageScene(store, pkg, payloadPath.get(scene.relative) ?? '');
			return read.status === 'unavailable' ? read : text({ status: read.status === 'changed' ? 'changed' : 'verified', body: read.body });
		},
	};
}

function walk(item: TAbstractFile, excluded: readonly string[], visit: (file: TFile, relative: string) => void, folders: string[], prefix = ''): void {
	if (item instanceof TFile) { if (item.extension.toLocaleLowerCase() === 'md') visit(item, prefix || item.name); return; }
	if (!(item instanceof TFolder)) return;
	const children = [...item.children].filter(child => !excluded.some(path => containsPath(path, child.path)))
		.sort((a, b) => compareBinderPaths(a.path, b.path));
	for (const child of children) {
		const relative = prefix ? `${prefix}/${child.name}` : child.name;
		if (child instanceof TFolder) { folders.push(relative); walk(child, excluded, visit, folders, relative); }
		else walk(child, excluded, visit, folders, relative);
	}
}

/**
 * A legacy in-vault copy, presented as stored. Its captured scope cannot be proven, so it is \`legacy\` with no origin,
 * and its order is the derived Binder order. Scene IDs need its text, read once here in a bounded sequence.
 */
export async function legacyVersion(app: App, copy: TAbstractFile, projectId: string, title: string, signal?: AbortSignal): Promise<ComparableVersion> {
	const files: { file: TFile; relative: string }[] = [], folders: string[] = [];
	walk(copy, [], (file, relative) => files.push({ file, relative }), folders);
	const scenes: (VersionScene & { file: TFile })[] = [];
	for (const { file, relative } of files) {
		if (signal?.aborted) throw new Error('Cancelled.');
		scenes.push({ relative, file, id: decodeId(await app.vault.cachedRead(file)) });
	}
	const references = new Map(scenes.map(scene => [scene.relative, { file: scene.file, path: scene.file.path, projectId, relative: scene.relative }]));
	return {
		key: `legacy:${copy.path}`, title, live: false, scenes: scenes.map(({ relative, id }) => ({ relative, id })),
		coverage: { scope: 'legacy', origin: null, scenes: scenes.map(({ relative, id }) => ({ relative, id })), folders },
		read: async scene => {
			const reference = references.get(scene.relative);
			if (!reference) return { status: 'unavailable', reason: 'This scene is not in the older snapshot.' };
			const read = await readLegacyScene(app, reference);
			return read.status === 'unavailable' ? read : text({ status: 'stored', body: read.body });
		},
	};
}

/**
 * The current manuscript: the unfiltered traversal of the active root (operational folders excluded) in Binder order.
 * A scene open in the stack is read from its session, unsaved edits included; others from the vault.
 */
export async function currentVersion(app: App, root: TFolder, rootPath: string, sessionText: (file: TFile) => string | null, signal?: AbortSignal): Promise<ComparableVersion> {
	const files: { file: TFile; relative: string }[] = [], folders: string[] = [];
	walk(root, operationalFolderPaths(rootPath), (file, relative) => files.push({ file, relative }), folders);
	const scenes: VersionScene[] = [];
	for (const { file, relative } of files) {
		if (signal?.aborted) throw new Error('Cancelled.');
		scenes.push({ relative, path: file.path, id: decodeId(await app.vault.cachedRead(file)) });
	}
	const byPath = new Map(files.map(entry => [entry.file.path, entry.file]));
	return {
		key: 'current', title: 'Current manuscript', live: true, scenes,
		coverage: { scope: 'manuscript', origin: '', scenes: scenes.map(({ relative, id }) => ({ relative, id })), folders },
		read: async scene => {
			const file = scene.path ? byPath.get(scene.path) : undefined;
			if (!file || app.vault.getAbstractFileByPath(file.path) !== file) return { status: 'unavailable', reason: 'The scene was moved or removed.' };
			const open = sessionText(file);
			return { status: 'current', body: open ?? splitFrontmatter(await app.vault.read(file)).body };
		},
	};
}
