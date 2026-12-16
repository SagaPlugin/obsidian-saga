import type { CachedMetadata, EventRef } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredPathContains } from '../../core/projects';
import { timelineSourceMembers } from '../../timeline/timeline-chronology-source';
import { SAGA_SCENE_ID_PROPERTY } from '../scenes/planning-scene-identity';
import type { KnowledgeItem } from './knowledge-model';
import type { KnowledgeSnapshot } from './knowledge-storage';
import type { KnowledgeAxis, KnowledgeChronology } from './knowledge-chronology';
import { issue } from './knowledge-controls';
import { ledgerName } from './knowledge-owner';
import { subscribeManuscriptExclusion } from '../../manuscript/manuscript-exclusion';

export type StorylineInventory = ReturnType<SagaPlugin['knowledge']['storylines']>;
export interface KnowledgeReadout {
	snapshot: KnowledgeSnapshot; stories?: StorylineInventory; source?: KnowledgeChronology; issues: string[];
	/** The read's prepared resolver, for cursor queries without another read. */
	resolver?: ReturnType<SagaPlugin['knowledge']['resolve']>;
	/** The resolved note of a group's anchor (without a group, of the reader Scene) as this readout found it; null when
	 * unresolved, unavailable or not read. Display only: every save re-verifies its targets. */
	path: (item: KnowledgeItem, groupId?: string) => string | null;
}
/** The items a consumer shows. `events`/`scenes` default to the anchors those items carry. `axis` defaults to the
 * manuscript when Scenes are shown, else World time; the Timeline Knowledge view asks for both. */
export interface KnowledgeQuery { items: readonly KnowledgeItem[]; scenes?: boolean; events?: boolean; stories?: boolean; axis?: KnowledgeAxis }

/** The `saga-scene-id` value(s) in a note's cached properties, for change detection only. */
function sceneIdentity(cache: CachedMetadata | null | undefined) {
	const frontmatter: Record<string, unknown> = cache?.frontmatter ?? {};
	return JSON.stringify(Object.keys(frontmatter).filter(key => key.toLowerCase() === SAGA_SCENE_ID_PROPERTY).map(key => frontmatter[key]));
}

/**
 * A visible workspace, inspector or shortcut row owns one read, its chronology source and its subscriptions.
 * Refreshes are event-driven and coalesced to a frame; a hidden host marks itself dirty and releases its source.
 * Manuscript prose saves do not refresh: only a changed Scene identity, a Scene entering or leaving the manuscript,
 * an Event edit, the ledger or the referenced Lore and storylines do. A still-fresh source is reused across reads.
 */
export class KnowledgeConsumer {
	private source?: KnowledgeChronology;
	private sourceKey = '';
	private frame?: number;
	private generation = 0;
	private closed = false;
	private removals: (() => void)[] = [];
	private manuscriptRoots: string[] = [];
	private eventRoots: string[] = [];
	private ledgerPath = '';
	/** Scene path → cached identity at the last read; prose saves that keep it do not refresh. */
	private sceneIds = new Map<string, string>();
	private lore = new Set<string>();
	private stories = false;
	private observer?: IntersectionObserver;
	private dirty = true;
	private win: Window;
	constructor(private plugin: SagaPlugin, private host: HTMLElement, private query: (snapshot: KnowledgeSnapshot) => KnowledgeQuery,
		private draw: (data: KnowledgeReadout | string) => void) {
		const { app } = plugin;
		this.win = host.ownerDocument.defaultView ?? window;
		const listen = (source: { offref(ref: EventRef): void }, ref: EventRef) => this.removals.push(() => source.offref(ref));
		const under = (roots: readonly string[], path: string) => roots.some(root => configuredPathContains(root, path) || configuredPathContains(path, root));
		const ledger = (path: string) => !!this.ledgerPath && (path === this.ledgerPath || configuredPathContains(path, this.ledgerPath));
		const structural = (file: { path: string }, old?: string) => {
			if ([file.path, old].some(path => path && (under(this.manuscriptRoots, path) || under(this.eventRoots, path) || ledger(path)))) this.refresh();
		};
		listen(app.vault, app.vault.on('create', file => structural(file)));
		listen(app.vault, app.vault.on('delete', file => structural(file)));
		listen(app.vault, app.vault.on('rename', structural));
		listen(app.vault, app.vault.on('modify', file => { if (file.path === this.ledgerPath || under(this.eventRoots, file.path)) this.refresh(); }));
		listen(app.metadataCache, app.metadataCache.on('changed', (file, _data, cache) => {
			const known = this.sceneIds.get(file.path);
			if (known !== undefined && known !== sceneIdentity(cache)) this.refresh();
		}));
		this.removals.push(
			plugin.knowledge.subscribe(path => { if (!path || !this.ledgerPath || path === this.ledgerPath) this.refresh(); }),
			plugin.subscribeProjectSettings(() => this.refresh()),
			// Cut marks change Chapter numbers: a still-fresh source would keep the old ones, so read again.
			subscribeManuscriptExclusion(() => { this.release(); this.refresh(); }),
			plugin.loreIndex.subscribe(paths => { if (!paths || paths.some(path => this.lore.has(path))) this.refresh(); }),
			plugin.planning.subscribeStorylines(() => { if (this.stories) this.refresh(); }));
		const visibility = () => {
			if (!this.host.isShown()) { this.dirty = true; this.release(); }
			else if (this.dirty) this.refresh();
		};
		listen(app.workspace, app.workspace.on('layout-change', visibility));
		listen(app.workspace, app.workspace.on('active-leaf-change', visibility));
		// The host window's own observer, so a pop-out leaf is observed by its window.
		const Observer = (this.win as Window & { IntersectionObserver?: typeof IntersectionObserver }).IntersectionObserver;
		if (Observer) { this.observer = new Observer(visibility); this.observer.observe(host); }
		this.refresh();
	}
	private release() { this.source?.dispose(); this.source = undefined; this.sourceKey = ''; this.sceneIds.clear(); }
	private adopt(source: KnowledgeChronology, key: string, scenes: boolean) {
		if (this.source !== source) this.release();
		this.source = source; this.sourceKey = key;
		const cache = this.plugin.app.metadataCache;
		this.sceneIds = new Map(scenes ? source.parts.flatMap(part => part.manuscript.scenes.map(path => [path, sceneIdentity(cache.getCache(path))] as const)) : []);
	}
	refresh() {
		if (this.closed) return;
		this.generation++; this.dirty = true;
		if (this.frame !== undefined || !this.host.isShown()) return;
		this.frame = this.win.requestAnimationFrame(() => { this.frame = undefined; void this.read(); });
	}
	private async read() {
		const project = this.plugin.getActiveProject(), version = this.generation;
		const current = () => !this.closed && this.generation === version && this.host.isShown() && this.plugin.settings.activeProjectId === project?.id;
		if (this.closed || !this.host.isShown()) return;
		this.dirty = false;
		if (!project) { this.release(); this.draw('Choose an active project.'); return; }
		try {
			const snapshot = await this.plugin.knowledge.read(project.id);
			if (!current()) return;
			this.ledgerPath = snapshot.scope.folder + '/' + ledgerName;
			const query = this.query(snapshot), issues: string[] = [];
			const events = query.events ?? query.items.some(i => i.acquisitions.some(a => a.anchor.kind === 'event'));
			const scenes = query.scenes ?? query.items.some(i => i.revelation || i.acquisitions.some(a => a.anchor.kind === 'scene'));
			const members = timelineSourceMembers(this.plugin.settings, snapshot.scope.owner);
			this.manuscriptRoots = scenes ? members.flatMap(p => p.manuscriptRoot ? [p.manuscriptRoot] : []) : [];
			this.eventRoots = events ? members.flatMap(p => { const folder = this.plugin.getEffectiveTimelineScope(p.id).folder; return folder ? [folder] : []; }) : [];
			this.lore = new Set(snapshot.items.flatMap(item => [...item.relatedLore, ...item.acquisitions.flatMap(group => group.characters)].map(ref => ref.path)));
			this.stories = !!query.stories;
			let stories: StorylineInventory | undefined;
			if (query.stories) {
				try { stories = this.plugin.knowledge.storylines(snapshot); issues.push(...stories.issues); }
				catch (error) { issues.push(issue(error)); }
			}
			let resolver: ReturnType<SagaPlugin['knowledge']['resolve']> | undefined;
			if (events || scenes) {
				// Event names alone need no manuscript reads; Scene anchors and Event Scene context do.
				const axis: KnowledgeAxis = query.axis ?? (scenes ? 'manuscript' : 'world');
				const key = JSON.stringify([project.id, snapshot.scope.owner, axis, events]);
				// Prose edits leave a source fresh: it is reused for display, never as write authority.
				if (!this.source?.fresh() || key !== this.sourceKey) {
					this.release();
					// The source outlives this read while it stays valid, so it is bound to the project, not to this read.
					const projectId = project.id;
					const source = await this.plugin.knowledge.chronology(projectId, axis, () => !this.closed && this.plugin.settings.activeProjectId === projectId, events);
					if (this.closed) { source.dispose(); return; }
					this.adopt(source, key, scenes);
					if (!current()) return;
				}
				resolver = this.plugin.knowledge.resolve(snapshot, this.source!);
				issues.push(...this.source!.reasons);
			} else this.release();
			const paths = new Map<string, string | null>();
			if (resolver) for (const item of snapshot.items) {
				if (item.revelation) paths.set(item.id, resolver.path(item.id, item.revelation));
				for (const group of item.acquisitions) paths.set(item.id + '/' + group.id, resolver.path(item.id, group.anchor, group.id));
			}
			if (current()) this.draw({ snapshot, stories, source: this.source, resolver, issues, path: (item, groupId) => paths.get(groupId ? item.id + '/' + groupId : item.id) ?? null });
		} catch (error) { if (current()) this.draw(issue(error)); }
	}
	close() {
		this.closed = true; this.release(); this.observer?.disconnect();
		if (this.frame !== undefined) this.win.cancelAnimationFrame(this.frame);
		this.removals.splice(0).forEach(stop => stop());
	}
}
