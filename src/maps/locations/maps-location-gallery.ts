import { Notice, TFile, type App, type TAbstractFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredPathContains, resolveEffectiveLoreScope } from '../../core/projects';
import type { MapsOwnerScope } from '../storage/maps-owner';
import { readLoreImages } from '../../lore/images/lore-images';
import { LoreImageGallery } from '../../lore/images/lore-image-gallery';
import { geographyType } from './geography';
import { resolveLoreType } from '../../lore/types/lore-type-identity';

/** Inspector-only consumer: no map write, map reload, terrain render or independent Lore index. */
export class MapsLocationGallery {
	readonly gallery: LoreImageGallery;
	private file: TFile | null = null;
	private path = '';
	private scopeKey = '';
	private host: HTMLElement | null = null;
	private version = 0;
	private reading = '';
	private queued = false;
	private request = 0;
	private dirty = false;
	private closed = false;
	private queue: Promise<void> = Promise.resolve();
	private unsubscribe: (() => void)[] = [];
	constructor(private app: App, private plugin: SagaPlugin, private owner: () => MapsOwnerScope | null, private visible: () => boolean) {
		this.gallery = new LoreImageGallery(app, plugin, {
			scope: () => this.scope(), guard: file => this.guard(file),
			enqueue: action => { const next = this.queue.then(action); this.queue = next.catch(() => {}); return next; },
			refresh: () => this.refresh(), notice: error => new Notice(error instanceof Error ? error.message : 'Image edit failed.'),
		});
	}
	private scope() {
		const owner = this.owner(), state = this.plugin.settings;
		const project = owner?.kind === 'series' ? state?.projects.find(project => project.seriesId === owner.id) : state?.projects.find(project => project.id === owner?.id);
		return resolveEffectiveLoreScope(state, project?.id ?? null);
	}
	private identity(): string { return JSON.stringify([this.owner(), this.scope()]); }
	private guard(file: TFile): () => boolean {
		const version = this.version, path = file.path, scope = this.scopeKey;
		return () => !this.closed && version === this.version && this.file === file && this.path === path && file.path === path
			&& this.app.vault.getAbstractFileByPath(path) === file && this.identity() === scope;
	}
	bind(host: HTMLElement | null, path: string | null): void {
		if (!host && !this.host && !this.file) return;
		const file = path ? this.app.vault.getAbstractFileByPath(path) : null, scope = this.identity();
		if (this.file !== file || this.path !== path || scope !== this.scopeKey) {
			this.version++; this.gallery.clear(); this.file = file instanceof TFile ? file : null; this.path = path ?? ''; this.scopeKey = scope; this.reading = '';
		}
		if (host !== this.host) this.reading = ''; this.host = host;
		if (host && this.file) this.refresh(); else { this.version++; this.gallery.clear(); host?.empty(); }
	}
	start(register: (ref: import('obsidian').EventRef) => void): void {
		this.closed = false;
		this.unsubscribe.push(this.plugin.loreIndex.subscribe(paths => {
			if (!paths || paths.some(path => path === this.path || this.path.startsWith(path + '/'))) this.refresh();
		}));
		const settings = this.plugin.subscribeProjectSettings?.(() => this.bind(this.host, this.path)); if (settings) this.unsubscribe.push(settings);
		const changed = (file: TAbstractFile, oldPath?: string) => {
			if (file === this.file && (file.path !== this.path || this.app.vault.getAbstractFileByPath(this.path) !== file)) this.bind(this.host, this.path);
			const paths = [file.path, ...(oldPath ? [oldPath] : [])];
			if (file === this.file || paths.some(path => this.path === path || this.path.startsWith(path + '/') || this.gallery.images?.paths.some(image => image === path || image.startsWith(path + '/')))) {
				this.reading = ''; this.refresh();
			}
		};
		register(this.app.vault.on('create', file => changed(file)));
		register(this.app.vault.on('modify', file => changed(file)));
		register(this.app.vault.on('delete', file => changed(file)));
		register(this.app.vault.on('rename', changed));
		register(this.app.workspace.on('editor-change', (_editor, view) => { if (view.file === this.file) this.refresh(); }));
		register(this.app.workspace.on('quick-preview', file => { if (file === this.file) this.refresh(); }));
		const exposed = () => { void this.gallery.selection.flush(); if (this.visible()) this.refresh(); };
		register(this.app.workspace.on('active-leaf-change', exposed)); register(this.app.workspace.on('file-open', exposed));
	}
	refresh(): void {
		this.dirty = true; this.request++;
		if (this.closed || this.queued || !this.host || !this.visible()) return;
		this.queued = true;
		queueMicrotask(() => { this.queued = false; if (!this.closed && this.visible() && this.dirty) { this.dirty = false; void this.render(); } });
	}
	private async render(): Promise<void> {
		const file = this.file, host = this.host, scope = this.scope(); if (!file || !host) return;
		const current = this.guard(file), request = this.request;
		try {
			if (scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path) || scope.root !== this.owner()?.loreRoot) { this.gallery.clear(); host.empty(); return; }
			// Always prefer live native buffers, including when returning to a previously hidden Maps tab.
			const content = await this.plugin.lorePreparation.readAuthoritative(file);
			if (!current() || request !== this.request || host !== this.host || !this.visible()) return;
			const catalog = scope.seriesId ? this.plugin.settings.series.find(series => series.id === scope.seriesId) : this.plugin.settings.projects.find(project => project.id === scope.projectId);
			if (resolveLoreType(catalog ?? null, geographyType(content)).status !== 'eligible') { this.gallery.clear(); host.empty(); return; }
			const reading = readLoreImages(content), key = JSON.stringify([reading, catalog?.loreAssociatedProperties]);
			if (key === this.reading) { this.gallery.update(); return; }
			if (!this.plugin.lorePreparation.guardAuthoritative(file, content)()) { this.refresh(); return; }
			host.empty(); this.gallery.render(host, file, reading); this.reading = key;
		} catch (error) {
			if (!current() || host !== this.host) return;
			this.gallery.clear(); host.empty(); host.createDiv({ cls: 'saga-maps-warning', text: error instanceof Error ? error.message : 'Location images could not load.' });
		}
	}
	async dispose(): Promise<void> {
		await this.gallery.selection.flush(); this.closed = true; this.version++; this.gallery.clear(); this.host = null; this.file = null; this.path = ''; this.reading = '';
		for (const unsubscribe of this.unsubscribe.splice(0)) unsubscribe();
	}
}
