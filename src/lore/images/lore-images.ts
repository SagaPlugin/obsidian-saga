import { Notice, TFile, TFolder, type App } from 'obsidian';
import type { EffectiveLoreIndex } from '../lore-index';
import type { LoreApplicabilityPreparation, SafeLoreEdit } from '../lore-preparation';
import { configuredPathContains, configuredPathKey, isProjectCoverExtension, type EffectiveLoreScope } from '../../core/projects';
import { availableProjectCoverPath, projectCoverName, type ProjectCoverSource } from '../../core/project-cover';
import { ensureVaultFolder } from '../../shared/safe-file-create';
import { loreDetailProperties, buildLoreDetailPropertyEdit } from '../details/lore-details-properties';
import { buildFrontmatterPropertyEdit } from '../../planning/scenes/planning-scene-fields';

export const LORE_IMAGES_PROPERTY = 'saga-lore-images';
export const LORE_ACTIVE_IMAGE_PROPERTY = 'saga-lore-active-image';
export interface LoreImagesReading { paths: readonly string[]; active: string | null; token: string; editable: boolean; }

export function readLoreImages(content: string): LoreImagesReading {
	const properties = loreDetailProperties(content);
	const list = properties.filter(item => item.key.toLocaleLowerCase() === LORE_IMAGES_PROPERTY);
	const active = properties.filter(item => item.key.toLocaleLowerCase() === LORE_ACTIVE_IMAGE_PROPERTY);
	return { paths: Array.isArray(list[0]?.value) ? list[0].value.filter((item): item is string => typeof item === 'string') : [],
		active: typeof active[0]?.value === 'string' ? active[0].value : null,
		token: JSON.stringify([list.map(item => item.token), active.map(item => item.token)]),
		editable: (!list.length || list.length === 1 && list[0]?.key === LORE_IMAGES_PROPERTY && list[0].editable && Array.isArray(list[0].value)
			&& list[0].value.every(item => typeof item === 'string' && !!item.trim()))
			&& (!active.length || active.length === 1 && active[0]?.key === LORE_ACTIVE_IMAGE_PROPERTY && active[0].editable
				&& (active[0].value === null || typeof active[0].value === 'string')) };
}

/** Shared resolver: only local supported vault images, with a deterministic fallback; no metadata writes. */
export function resolveActiveLoreImage(app: App, reading: LoreImagesReading): { file: TFile | null; files: TFile[]; missing: string[] } {
	const files: TFile[] = [], missing: string[] = [], seen = new Set<string>();
	for (const path of reading.paths) {
		if (seen.has(path)) continue; seen.add(path);
		const file = app.vault.getAbstractFileByPath(path);
		if (file instanceof TFile && isProjectCoverExtension(file.extension)) files.push(file); else missing.push(path);
	}
	return { file: files.find(file => file.path === reading.active) ?? files[0] ?? null, files, missing };
}

export function buildLoreImagesEdit(content: string, paths: readonly string[], active: string | null, expectedToken: string): SafeLoreEdit | null {
	const reading = readLoreImages(content);
	if (!reading.editable) throw new Error('Repair image metadata in native Properties/YAML before changing associations.');
	if (reading.token !== expectedToken) throw new Error('Image associations or selection changed; review and retry.');
	let updated = content;
	for (const [key, value] of [[LORE_IMAGES_PROPERTY, paths], [LORE_ACTIVE_IMAGE_PROPERTY, active]] as const) {
		const property = loreDetailProperties(updated).find(item => item.key === key);
		if (property && JSON.stringify(property.value) === JSON.stringify(value)) continue;
		if (property) updated = buildLoreDetailPropertyEdit(updated, key, value, property.token, key === LORE_IMAGES_PROPERTY ? 'list' : 'text')?.content ?? updated;
		else if (value !== null) updated = buildFrontmatterPropertyEdit(updated, key, [`${key}: ${JSON.stringify(value)}`], 'Lore')?.content ?? updated;
	}
	return updated === content ? null : { content: updated, edit: { from: 0, to: content.length, text: updated } };
}

/** Shares cover import naming/folder primitives, but stores in the effective Lore owner, never settings. */
export async function importLoreImage(app: App, scope: EffectiveLoreScope, source: ProjectCoverSource, current: () => boolean): Promise<TFile> {
	if (scope.status !== 'ready' || !scope.root || !current()) throw new Error('The effective Lore root changed.');
	const root = configuredPathKey(scope.root), imagesPath = `${root ? `${root}/` : ''}Images`;
	let name: string, data: ArrayBuffer;
	if (source.kind === 'vault') {
		const file = app.vault.getAbstractFileByPath(source.path);
		if (!(file instanceof TFile) || !isProjectCoverExtension(file.extension)) throw new Error('Choose a supported vault image.');
		if (configuredPathKey(file.parent?.path ?? '') === imagesPath) return file;
		name = file.name; data = await app.vault.readBinary(file);
	} else { name = source.name; data = source.data; }
	const parsed = projectCoverName(name);
	if (!parsed || !current()) throw new Error('The image or effective Lore root is unavailable.');
	const folder = await ensureVaultFolder(app, imagesPath, 'Lore images');
	if (!current()) throw new Error('The effective Lore root changed before image import.');
	const path = availableProjectCoverPath(folder.path, folder.children.map(child => child.name), parsed.stem, parsed.extension);
	return app.vault.createBinary(path, data);
}

/** Trailing debounce plus serialized guarded writes. The sole persistent selection stays in the note. */
export class LoreImageSelection {
	private timer: number | undefined;
	private version = 0;
	private queue: Promise<void> = Promise.resolve();
	private pending: { path: string; token: string } | null = null;
	get path(): string | null { return this.pending?.path ?? null; }
	constructor(private persist: (path: string, token: string, current: () => boolean) => Promise<string | null>,
		private changed: () => void, private failed: (error: unknown) => void) {}
	select(path: string, token: string): void {
		this.pending = { path, token: this.pending?.token ?? token }; const version = ++this.version;
		window.clearTimeout(this.timer); this.changed();
		this.timer = window.setTimeout(() => { this.timer = undefined; this.commit(version); }, 300);
	}
	private commit(version: number): void {
		this.queue = this.queue.then(async () => {
				if (version !== this.version || !this.pending) return;
				const pending = this.pending;
				try {
					const next = await this.persist(pending.path, pending.token, () => !!this.pending && version === this.version);
					if (next !== null && this.pending) this.pending.token = next;
				} catch (error) { if (version === this.version) this.failed(error); }
				finally { if (version === this.version) { this.pending = null; this.changed(); } }
		}).catch(this.failed);
	}
	/** Finish an intentional arrow selection before its panel closes or the main-area tab changes. */
	flush(): Promise<void> { if (this.timer !== undefined) { window.clearTimeout(this.timer); this.timer = undefined; this.commit(this.version); } return this.queue; }
	cancel(): void { ++this.version; window.clearTimeout(this.timer); this.timer = undefined; this.pending = null; }
	whenIdle(): Promise<void> { return this.queue; }
}

interface PendingImageMigration {
	file: TFile; path: string; scope: EffectiveLoreScope; roots: Set<string | null>;
	reading: LoreImagesReading; paths: string[]; active: string | null; version: number; inactive?: boolean;
}

/** Transient rename work over the existing index. Rapid renames compose before a guarded write. */
export class LoreImagePathMigrations {
	private pending = new Map<TFile, PendingImageMigration>();
	private queue: Promise<void> = Promise.resolve();
	private disposed = false;
	constructor(private app: App, private index: EffectiveLoreIndex, private preparation: LoreApplicabilityPreparation,
		private scopeNow: () => EffectiveLoreScope, private ownerScopes?: () => readonly EffectiveLoreScope[]) {}
	renamed(oldPath: string, newPath: string, discover = true): void {
		if (this.disposed) return;
		const map = (path: string) => path === oldPath || path.startsWith(oldPath + '/') ? newPath + path.slice(oldPath.length) : path;
		for (const candidate of discover ? this.index.all() : []) {
			const file = this.app.vault.getAbstractFileByPath(map(candidate.path));
			if (!(file instanceof TFile) || this.pending.has(file)) continue;
			const source = this.index.content(candidate.path); if (!source?.includes(oldPath)) continue;
			try {
				const reading = readLoreImages(source);
				if (!reading.paths.some(path => map(path) !== path) && (!reading.active || map(reading.active) === reading.active)) continue;
				const scope = this.scopeNow();
				this.pending.set(file, { file, path: file.path, scope, roots: new Set([scope.root]), reading, paths: [...reading.paths], active: reading.active, version: 0 });
			} catch { /* Invalid YAML remains untouched; the panel/native Properties disclose repair. */ }
		}
		// An inactive owner's own Images folder still follows vault moves. Discover only that configured
		// Lore subtree through cached metadata; no vault-wide traversal/read or persistent second index.
		const visited = new Set<string>();
		for (const scope of discover ? this.ownerScopes?.() ?? [] : []) {
			if (!scope.root || scope.root === this.scopeNow().root || visited.has(scope.root)
				|| !configuredPathContains(scope.root, oldPath) && !configuredPathContains(oldPath, scope.root)) continue;
			visited.add(scope.root);
			const root = this.app.vault.getAbstractFileByPath(map(scope.root)); if (!(root instanceof TFolder)) continue;
			const visit = (folder: TFolder): void => {
				for (const child of folder.children) {
					if (child instanceof TFolder) visit(child);
					else if (child instanceof TFile && child.extension === 'md' && !this.pending.has(child)) {
						const metadata = this.app.metadataCache.getFileCache(child)?.frontmatter;
						const paths: unknown = metadata?.[LORE_IMAGES_PROPERTY], selected: unknown = metadata?.[LORE_ACTIVE_IMAGE_PROPERTY];
						if (!Array.isArray(paths) || !paths.every((path): path is string => typeof path === 'string')
							|| !paths.some(path => map(path) !== path) && !(typeof selected === 'string' && map(selected) !== selected)) continue;
						const active = typeof selected === 'string' ? selected : null;
						this.pending.set(child, { file: child, path: child.path, scope, roots: new Set([scope.root]),
							reading: { paths, active, token: '', editable: true }, paths: [...paths], active, version: 0, inactive: true });
					}
				}
			};
			visit(root);
		}
		for (const task of this.pending.values()) {
			const paths = task.paths.map(map), active = task.active ? map(task.active) : null;
			const moved = map(task.path) !== task.path; task.path = task.file.path;
			if (!moved && JSON.stringify(paths) === JSON.stringify(task.paths) && active === task.active) continue;
			task.paths = paths; task.active = active; task.version++;
			for (const root of [...task.roots]) if (root) task.roots.add(map(root));
		}
		this.queue = this.queue.then(() => this.flush()).catch(error => { new Notice(error instanceof Error ? error.message : 'Image migration needs review.'); });
	}
	private async flush(): Promise<void> {
		for (const task of this.pending.values()) {
			if (this.disposed) return;
			const version = task.version;
			const current = () => {
				const scope = task.inactive ? this.ownerScopes?.().find(scope => scope.projectId === task.scope.projectId && scope.seriesId === task.scope.seriesId) : this.scopeNow();
				return !this.disposed && task.version === version && !!scope && scope.projectId === task.scope.projectId && scope.seriesId === task.scope.seriesId
					&& task.roots.has(scope.root) && this.app.vault.getAbstractFileByPath(task.file.path) === task.file;
			};
			try {
				let next: LoreImagesReading | undefined;
				const wrote = await this.preparation.editFile(task.file, source => {
					if (!task.reading.token) {
						const reading = readLoreImages(source);
						if (JSON.stringify(reading.paths) !== JSON.stringify(task.reading.paths) || reading.active !== task.reading.active)
							throw new Error('Image metadata changed since rename discovery; review and retry.');
						task.reading = reading;
					}
					const edit = buildLoreImagesEdit(source, task.paths, task.active, task.reading.token);
					next = readLoreImages(edit?.content ?? source); return edit;
				}, current);
				if (wrote && next) task.reading = next;
				if (wrote) this.index.modified(task.file);
			} catch (error) { if (task.version === version) new Notice(`Image paths in ${task.file.path} need review: ${error instanceof Error ? error.message : String(error)}`); }
			finally { if (task.version === version) this.pending.delete(task.file); }
		}
	}
	whenIdle(): Promise<void> { return this.queue; }
	dispose(): void { this.disposed = true; this.pending.clear(); }
}

/** One-shot adapter for callers that don't own a plugin lifecycle. */
export async function migrateLoreImagePaths(app: App, index: EffectiveLoreIndex, preparation: LoreApplicabilityPreparation,
	oldPath: string, newPath: string, scopeNow: () => EffectiveLoreScope): Promise<void> {
	const work = new LoreImagePathMigrations(app, index, preparation, scopeNow);
	try { work.renamed(oldPath, newPath); await work.whenIdle(); } finally { work.dispose(); }
}
