import { Component, TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../../main';
import { configuredPathContains, type VaultRename } from '../../../core/projects';
import { resolveHistoryOwner, type HistoryOwnerScope } from '../storage/lore-history-owner';
import { acquireHistoryChronology, historyChronologyPath, type HistoryChronology } from '../lore-history-chronology';
import { LoreHistoryOperations, type HistoryOperation, type HistoryOperationDraft } from '../editing/lore-history-operations';
import { inspectHistoryAssociation, buildHistoryAssociation } from '../storage/lore-history-storage';
import { HISTORY_EVENT_PROPERTY, newHistoryId, requireHistory, type HistoryAnchor, type HistoryDocument } from '../lore-history-model';
import { prepareHistoryResolver, readHistoryLiveValues } from '../lore-history-resolver';
import { readObsidianPropertyTypes, type LorePropertyTypeRegistry } from '../../types/lore-property-types';
import { buildSceneIdEdit, inspectSceneId, newSceneId } from '../../../planning/scenes/planning-scene-identity';
import type { HistoryJournal } from '../storage/lore-history-transaction';
import { prepareHistoryComposition } from '../lore-history-composition';
import { authorizeEventHistoryRecovery } from '../editing/lore-history-events';

export interface HistoryAnchorChoice { kind: 'unanchored' | 'event' | 'scene' | 'chapter'; projectId: string; path: string; label: string; }
export const historyError = (error: unknown) => error instanceof Error ? error.message : String(error);

// Kept here for existing importers; the predicate lives with the chronology.
export { historyChronologyPath };

/** One requested target's disposable read authority. No cursor or editor is shared
 * between leaves. Configuration alone never acquires chronology. */
export class HistorySurfaceSession extends Component {
	readonly owner: HistoryOwnerScope;
	readonly path: string;
	source = '';
	document: HistoryDocument | null = null;
	registry: LorePropertyTypeRegistry = new Map();
	chronology: HistoryChronology | null = null;
	chronologyError = '';
	resolver: ReturnType<typeof prepareHistoryResolver> | null = null;
	compose: ReturnType<typeof prepareHistoryComposition> | null = null;
	pending: Awaited<ReturnType<SagaPlugin['loreHistory']['transactions']['records']>> = [];
	retained: Awaited<ReturnType<SagaPlugin['loreHistory']['inventory']>>['companions'] = [];
	stale = true;
	private closed = false;
	private configuration: string;
	private version = 0;
	private chronologyVersion = 0;
	private acceptedChronologyVersion = -1;
	private listeners = new Set<(rename?: VaultRename) => void>();
	constructor(readonly plugin: SagaPlugin, readonly file: TFile, private attached: () => boolean = () => true) {
		super(); this.path = file.path; this.configuration = this.configKey();
		this.owner = resolveHistoryOwner(plugin.settings, plugin.settings.activeProjectId, path => { const entry = path === '/' ? plugin.app.vault.getRoot() : plugin.app.vault.getAbstractFileByPath(path); return entry instanceof TFolder ? 'folder' : entry instanceof TFile ? 'file' : 'missing'; });
		requireHistory(configuredPathContains(this.owner.loreRoot, this.path), 'Choose a Lore note in the active owner.');
	}
	private configKey(): string { return JSON.stringify([this.plugin.settings.activeProjectId, this.plugin.settings.projects, this.plugin.settings.series]); }
	current = (): boolean => !this.closed && this.attached() && this.file.path === this.path && this.plugin.app.vault.getAbstractFileByPath(this.path) === this.file && this.configKey() === this.configuration;
	chronologyCurrent = (): boolean => this.current() && this.acceptedChronologyVersion === this.chronologyVersion;
	private relevantChronology(path: string): boolean { return historyChronologyPath(this.plugin, this.owner, path); }
	onload(): void {
		const changed = (file: { path: string }, old?: string) => {
			if (file.path === `${this.owner.folder}/drafts` || file.path.startsWith(`${this.owner.folder}/drafts/`)) return;
			const chrono = this.relevantChronology(file.path) || !!old && this.relevantChronology(old);
			const own = file === this.file || configuredPathContains(this.owner.folder, file.path) || !!old && configuredPathContains(old, this.path);
			if (chrono) this.chronologyVersion++;
			if (chrono || own) this.invalidate(old ? { oldPath: old, newPath: file.path } : undefined);
		};
		this.registerEvent(this.plugin.app.vault.on('create', file => { if (!(file instanceof TFolder && file.path === this.owner.folder)) changed(file); })); this.registerEvent(this.plugin.app.vault.on('modify', changed));
		this.registerEvent(this.plugin.app.vault.on('delete', changed)); this.registerEvent(this.plugin.app.vault.on('rename', changed));
		// Metadata's second argument is content, never a rename's old path.
		this.registerEvent(this.plugin.app.metadataCache.on('changed', file => changed(file)));
		this.registerEvent(this.plugin.app.workspace.on('editor-change', (_editor, view) => { if (view.file) changed(view.file); }));
		this.register(this.plugin.subscribeProjectSettings(() => { if (this.configKey() !== this.configuration) { this.chronologyVersion++; this.invalidate(); } }));
		// The owner's display calendar (custom calendars): World positions move to another scale, so reacquire.
		this.register(this.plugin.timelineCalendarChoices.subscribeOwner(() => this.owner, () => { this.chronologyVersion++; this.invalidate(); }));
		this.register(() => { this.closed = true; this.listeners.clear(); this.resolver = null; this.compose = null; this.chronology = null; this.chronologyError = ''; this.document = null; this.source = ''; this.pending = []; this.retained = []; this.registry = new Map(); });
	}
	subscribe(listener: (rename?: VaultRename) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	private invalidate(rename?: VaultRename): void { this.version++; this.stale = true; for (const listener of this.listeners) listener(rename); }
	catalog() { const catalog = this.plugin.getActiveLoreCatalog(); requireHistory(catalog, 'Lore catalog unavailable.'); return catalog; }
	async refresh(withChronology: boolean, visible: () => boolean = () => true): Promise<void> {
		requireHistory(this.current(), 'History target or owner changed. Drafts remain retained.');
		const version = this.version, chronologyVersion = this.chronologyVersion;
		const loading = () => requireHistory(this.current() && visible() && version === this.version, 'History changed or hidden while loading. Refresh to review it.');
		loading(); const registry = await readObsidianPropertyTypes(this.plugin.app); loading();
		const source = await this.plugin.lorePreparation.readAuthoritative(this.file); loading();
		const pending = (await this.plugin.loreHistory.transactions.records(this.owner.folder, this.owner)).filter(entry => 'participants' in entry.record);
		loading();
		const id = pending.length ? null : inspectHistoryAssociation(source), document = id ? (await this.plugin.loreHistory.read(this.owner, id)).document : null;
		loading();
		const retained = !id && !pending.length && this.plugin.app.vault.getAbstractFileByPath(this.owner.folder)
			? (await this.plugin.loreHistory.inventory(this.owner)).companions.filter(companion => companion.lorePath === this.path) : [];
		if (document) requireHistory(document.loreLocator.relativePath === this.path.slice(this.owner.loreRoot === '/' ? 0 : this.owner.loreRoot.length + 1), 'History belongs to another note locator. Repair the copied/foreign association in the ordinary note.');
		let chronology = this.chronology;
		if (withChronology && !pending.length && (!chronology || chronologyVersion !== this.acceptedChronologyVersion)) try { chronology = await acquireHistoryChronology(this.plugin.app, this.plugin, this.owner, async path => {
			const file = this.plugin.app.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Chronology file disappeared.');
			return (await this.plugin.loreLinker.documents.snapshot(file)).content;
		}, () => this.current() && visible() && chronologyVersion === this.chronologyVersion, this.plugin.chronologyCalendar(this.owner)); this.chronologyError = ''; }
		catch (error) { requireHistory(this.current() && chronologyVersion === this.chronologyVersion && version === this.version, 'History changed while loading.'); chronology = null; this.chronologyError = historyError(error); }
		loading();
		this.registry = registry; this.source = source; this.document = document; this.pending = pending; this.retained = retained; this.chronology = chronology;
		if (withChronology && chronology) this.acceptedChronologyVersion = chronologyVersion;
		this.resolver = document ? prepareHistoryResolver(document, chronology ?? { owner: this.owner, projects: [], events: [] }, readHistoryLiveValues(document, source, this.catalog(), registry), 'active') : null;
		this.compose = prepareHistoryComposition(source, this.path, document, this.catalog(), registry);
		this.stale = false;
	}
	async prepare(operation: HistoryOperation): Promise<HistoryOperationDraft> {
		requireHistory(!this.stale && this.current() && !this.pending.length, 'History changed. Retain the draft and refresh/review before saving.');
		const fresh = await readObsidianPropertyTypes(this.plugin.app);
		requireHistory(JSON.stringify([...fresh].sort()) === JSON.stringify([...this.registry].sort()), 'Property types changed. Refresh and review the draft.');
		const chronology = this.chronology ?? { owner: { kind: this.owner.kind, id: this.owner.id }, projects: [], events: [] };
		const authority = operation.kind === 'save-state' || operation.kind === 'configure' || operation.kind === 'edit' || operation.kind === 'delete-state' || operation.kind === 'reset-initial' || operation.kind === 'repair-item' ? this.current : this.chronologyCurrent;
		return new LoreHistoryOperations(this.plugin.loreHistory, this.plugin.lorePreparation, () => this.plugin.loreIndex.whenIdle()).prepare(this.owner, this.file, operation, { chronology, current: authority }, this.catalog(), this.registry, { source: this.source, revision: this.document?.revision ?? 0 });
	}
	choices(): HistoryAnchorChoice[] {
		requireHistory(this.chronology && this.chronologyCurrent(), 'Refresh chronology before choosing an anchor.');
		const choices: HistoryAnchorChoice[] = [{ kind: 'unanchored', projectId: '', path: '', label: 'Unanchored · assign later' }];
		for (const project of this.chronology.projects) {
			const name = this.plugin.settings.projects.find(p => p.id === project.id)?.name ?? project.id;
			for (const item of this.chronology.events.filter(item => item.event.project?.id === project.id)) choices.push({ kind: 'event', projectId: project.id, path: item.event.path, label: `${item.event.title} · Event · ${name} · ${item.event.path}` });
			for (const path of project.manuscript.scenes) choices.push({ kind: 'scene', projectId: project.id, path, label: `${path.split('/').at(-1)!.replace(/\.md$/u, '')} · Scene · ${name} · ${path}` });
			for (const path of project.chapterFolders ?? []) choices.push({ kind: 'chapter', projectId: project.id, path, label: `${path.split('/').at(-1)} · Chapter · ${name} · ${path}` });
		}
		return choices;
	}
	async recover(entry: HistorySurfaceSession['pending'][number], choice: 'complete' | 'rollback'): Promise<void> {
		requireHistory(this.current(), 'Repair target changed.');
		await this.plugin.loreHistory.recover(this.owner, entry.path, choice, this.current, journal => {
			if (JSON.stringify(journal) === JSON.stringify(entry.record) && authorizeEventHistoryRecovery(this.plugin, this.owner, journal)) return true;
			if (JSON.stringify(journal) !== JSON.stringify(entry.record) || journal.action !== 'reference-maintenance' || journal.stateIds.length || journal.participants.length !== 1) return false;
			const p = journal.participants[0]!;
			if (p.kind !== 'file' || (p.role !== 'scene' && p.role !== 'event') || p.nativeBefore === null || p.before !== p.nativeBefore) return false;
			const projects = this.plugin.settings.projects.filter(project => this.owner.kind === 'project' ? project.id === this.owner.id && !project.seriesId : project.seriesId === this.owner.id);
			const scoped = projects.some(project => p.role === 'scene' ? !!project.manuscriptRoot && configuredPathContains(project.manuscriptRoot, p.path)
				: this.plugin.getEffectiveTimelineScope(project.id).status === 'ready' && !!this.plugin.getEffectiveTimelineScope(project.id).folder && p.path.slice(0, p.path.lastIndexOf('/')) === `${this.plugin.getEffectiveTimelineScope(project.id).folder}/Events`);
			if (!scoped) return false;
			// Unchecked, as a journal written before the frontmatter parse-back check holds the edit.
			return (p.role === 'scene' ? buildSceneIdEdit(p.before, p.identity, false, false)?.content : buildHistoryAssociation(p.before, p.identity, HISTORY_EVENT_PROPERTY, false)?.content) === p.after;
		});
	}
	async anchor(choice: HistoryAnchorChoice, side: 'before' | 'after', assign: boolean): Promise<HistoryAnchor> {
		requireHistory(this.chronology && this.chronologyCurrent() && !this.stale, 'Refresh before using this anchor.');
		if (choice.kind === 'unanchored') return { kind: 'unanchored' };
		const project = this.chronology.projects.find(project => project.id === choice.projectId); requireHistory(project, 'Anchor project changed.');
		if (choice.kind === 'chapter') return { kind: 'chapter', projectId: project.id, relativeFolderPath: choice.path.slice(project.root === '/' ? 0 : project.root!.length + 1), side };
		const kind = choice.kind;
		let id = [...(kind === 'event' ? project.eventIds : project.sceneIds)].find(([, path]) => path === choice.path)?.[0];
		if (!id) {
			requireHistory(assign, 'This anchor has no durable identity yet. Create a state to assign it; browsing never edits it.');
			const file = this.plugin.app.vault.getAbstractFileByPath(choice.path); requireHistory(file instanceof TFile, 'Anchor disappeared.');
			// Flushing an existing manuscript session uses its own save queue. The
			// journal then observes an exact stored/native pair through LoreLinkDocuments.
			const documents = this.plugin.loreLinker.documents;
			let snapshot = await documents.snapshot(file);
			if (snapshot.scene) { await snapshot.scene.flush(); requireHistory(!snapshot.scene.hasUnsavedChanges, 'Scene remains unsaved.'); }
			else await this.plugin.lorePreparation.captureForHistory(file, this.current);
			snapshot = await documents.snapshot(file); requireHistory(snapshot.stored === snapshot.content && this.current(), 'Anchor buffers changed while flushing.');
			await this.refresh(true);
			const version = this.chronologyVersion;
			const guard = () => this.current() && this.chronologyVersion === version;
			id = kind === 'event' ? inspectHistoryAssociation(snapshot.content, HISTORY_EVENT_PROPERTY) ?? newHistoryId('event') : inspectSceneId(snapshot.content).id ?? newSceneId();
			const edit = kind === 'event' ? buildHistoryAssociation(snapshot.content, id, HISTORY_EVENT_PROPERTY) : buildSceneIdEdit(snapshot.content, id);
			if (edit) {
				// The exact selected identity write invalidates the UI snapshot. Other
				// chronology sources must remain unchanged throughout its journal.
				let otherChanged = false;
				const changed = (entry: { path: string }) => { if (entry.path !== file.path && this.relevantChronology(entry.path)) otherChanged = true; };
				const refs = [this.plugin.app.vault.on('modify', changed), this.plugin.app.vault.on('create', changed), this.plugin.app.vault.on('delete', changed), this.plugin.app.vault.on('rename', changed), this.plugin.app.metadataCache.on('changed', changed)];
				const editor = this.plugin.app.workspace.on('editor-change', (_editor, view) => { if (view.file) changed(view.file); });
				try {
					requireHistory(guard() && await documents.validate(snapshot, this.current), 'Anchor source changed.');
					const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId: newHistoryId('operation'), owner: { kind: this.owner.kind, id: this.owner.id }, configurationIdentity: this.configuration,
						action: 'reference-maintenance', revision: 1, status: 'prepared', stateIds: [], eventId: kind === 'event' ? id : null,
						participants: [{ kind: 'file', role: kind, path: file.path, before: snapshot.stored, nativeBefore: snapshot.content, after: edit.content, identity: id, attempted: false, outcome: 'unobserved' }] };
					await this.plugin.loreHistory.exclusive(this.owner, () => this.plugin.loreHistory.transactions.execute(this.owner.folder, journal, () => this.current() && !otherChanged));
				} finally { for (const ref of refs) this.plugin.app.vault.offref(ref); this.plugin.app.metadataCache.offref(refs.at(-1)!); this.plugin.app.workspace.offref(editor); this.plugin.loreHistory.changed(); }
			}
			await this.refresh(true);
		}
		return kind === 'event' ? { kind, projectId: project.id, eventId: id, pathHint: choice.path, side } : { kind, projectId: project.id, sceneId: id, pathHint: choice.path, side };
	}
}
