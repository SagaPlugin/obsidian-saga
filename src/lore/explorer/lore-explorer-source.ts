import { TFile, type App } from 'obsidian';
import type { EffectiveLoreIndex, LoreCandidate } from '../lore-index';
import type { LoreHistoryStorage } from '../history/storage/lore-history-storage';
import type { HistoryOwnerScope } from '../history/storage/lore-history-owner';
import type { HistoryChronology } from '../history/lore-history-chronology';
import type { TimelineCalendarChoices } from '../../timeline/calendar/calendar-chronology';
import type { HistoryDocument } from '../history/lore-history-model';
import type { HistoryFocus } from '../history/lore-history-navigation';
import { prepareHistoryResolver, readHistoryLiveValues } from '../history/lore-history-resolver';
import { prepareHistoryComposition } from '../history/lore-history-composition';
import { loreDetailProperties } from '../details/lore-details-properties';
import { LORE_ACTIVE_IMAGE_PROPERTY, LORE_IMAGES_PROPERTY } from '../images/lore-images';
import { loreTypeResolver, type LoreTypeCatalog } from '../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import type { LoreExplorerSavedView } from './lore-explorer-presets';
import { effectiveLoreAssociatedProperties, effectiveLoreCatalog, effectiveLoreTypeProperties, orderedSeriesProjects, type ProjectSettingsState } from '../../core/projects';
import {
	historyIdOf,
	lorePropertyKind,
	loreScopeClass,
	propertyColumnId,
	propertyKey,
	seriesLoreScopeClass,
	type LoreExplorerNote,
	type LorePropertyContext,
	type LorePropertyValue,
	type LoreScopeClass,
} from './lore-explorer';

/** What Lore explorer reads besides the vault: Saga's existing Lore, History and chronology services. */
export interface LoreExplorerHost {
	/** Shared presentation presets. Mutations run within the existing project configuration barrier. */
	savedViews: {
		read: () => unknown;
		change: (update: (current: unknown) => LoreExplorerSavedView[]) => Promise<void>;
	};
	loreIndex: EffectiveLoreIndex;
	loreHistory: Pick<LoreHistoryStorage, 'read'>;
	settings: () => Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>;
	activeProjectId: () => string | null;
	/** Project/Series settings transitions. */
	subscribe: (listener: () => void) => () => void;
	/** The active project's effective History owner (its Series for a member), or null when unavailable. */
	historyOwner: () => HistoryOwnerScope | null;
	/** One explicit chronology acquisition through History's authoritative reader; `current` guards across awaits. */
	acquireChronology: (owner: HistoryOwnerScope, current: () => boolean) => Promise<HistoryChronology>;
	/** The owner's session display calendar (custom calendars); absent in hosts without one. */
	calendarChoices?: Pick<TimelineCalendarChoices, 'set' | 'subscribeOwner'>;
	/** Whether a path is one of the owner's chronology sources (member manuscripts and Timeline folders). */
	chronologyPath: (owner: HistoryOwnerScope, path: string) => boolean;
	/** Opens the note's existing History surface, optionally at one state. */
	openHistory: (path: string, focus?: HistoryFocus) => Promise<void>;
	/** Obsidian's read-only property-type registry. */
	propertyTypes: () => Promise<LorePropertyTypeRegistry>;
}

/**
 * The note set and authorities one explorer shows: the active project's, or its Series' (classified against the
 * Series, with the members in Series order), through the same reader, caches and History owner.
 */
export interface LoreExplorerScope {
	kind: 'project' | 'series';
	/** The active project (for a Series scope, the active member whose Lore index covers the Series root). */
	projectId: string;
	seriesId: string | null;
	/** Current Series members in Series order; empty for a project scope. */
	members: readonly { id: string; name: string }[];
	catalog: LoreTypeCatalog | null;
	context: LorePropertyContext;
	owner: HistoryOwnerScope | null;
	classify: (candidate: LoreCandidate) => { scope: LoreScopeClass; message: string | null };
}

/** One history note prepared for chronology reading: the resolver and composition, or why it can't be read. */
export type LoreHistoryEntry =
	| { status: 'ready'; document: HistoryDocument; resolver: ReturnType<typeof prepareHistoryResolver>; compose: ReturnType<typeof prepareHistoryComposition> }
	| { status: 'error'; message: string };

const message = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Collects Lore explorer inputs from existing authorities: the Lore index's candidates and authoritative captured
 * content (current Lore, read through Lore Details' property reader), History companions through the validated
 * storage, and the History owner's chronology through the established acquisition. Caches are disposable and
 * validated: notes by index content revision and registry/catalog, documents by companion stat, prepared resolvers
 * additionally by the chronology version. Nothing is written; the Lore tab never touches History.
 */
export class LoreExplorerSource {
	private notes = new Map<string, { key: string; note: LoreExplorerNote }>();
	private documents = new Map<string, { mtime: number; size: number; document: HistoryDocument | null; error: string }>();
	private entries = new Map<string, { key: string; entry: LoreHistoryEntry }>();
	private chronologyState: { version: number; owner: string; task: Promise<HistoryChronology> } | null = null;
	private chronologyVersion = 0;
	private disposed = false;

	constructor(private app: App, readonly host: LoreExplorerHost) {}

	dispose(): void { this.disposed = true; this.reset(); }
	/** Releases every cache (project/Series transitions); the next read starts fresh. */
	reset(): void { this.notes.clear(); this.documents.clear(); this.entries.clear(); this.invalidateChronology(); }
	/** A chronology source changed: the next Chronology read reacquires; prepared resolvers are rebuilt. */
	invalidateChronology(): void { this.chronologyVersion++; this.chronologyState = null; }
	get chronologyRevision(): number { return this.chronologyVersion; }

	/** The active project's scope, or null when the Lore index isn't ready for `projectId` (another project's Base). */
	projectScope(projectId: string): LoreExplorerScope | null {
		const index = this.host.loreIndex.effectiveScope;
		if (index.status !== 'ready' || index.projectId !== projectId || this.host.activeProjectId() !== projectId) return null;
		return { ...this.shared(projectId), kind: 'project', seriesId: null, members: [], owner: this.host.historyOwner(),
			classify: candidate => ({ scope: loreScopeClass(candidate.applicability), message: candidate.applicability.message ?? null }) };
	}

	/**
	 * The Series scope: the shared Series Lore root through the active index, which covers it only while a member is
	 * active, the Series-owned catalog and the Series History owner. Classification is against the Series, never the
	 * active book. Otherwise a message says why.
	 */
	seriesScope(seriesId: string): LoreExplorerScope | { message: string } {
		const settings = this.host.settings(), series = settings.series.find(record => record.id === seriesId);
		if (!series) return { message: 'This Base belongs to a Saga Series that no longer exists.' };
		const members = orderedSeriesProjects(settings.projects, seriesId).map(project => ({ id: project.id, name: project.name }));
		const projectId = this.host.activeProjectId(), index = this.host.loreIndex.effectiveScope;
		if (!projectId || !members.some(member => member.id === projectId)) return { message: `Switch to a project in ${series.name} to explore its shared Lore.` };
		if (index.status !== 'ready' || index.seriesId !== seriesId || index.projectId !== projectId)
			return { message: `${series.name} has no ready Lore root. Choose or repair it in Saga settings.` };
		const owner = this.host.historyOwner();
		return { ...this.shared(projectId), kind: 'series', seriesId, members,
			owner: owner?.kind === 'series' && owner.id === seriesId ? owner : null,
			classify: candidate => ({ scope: seriesLoreScopeClass(candidate.applicability), message: candidate.applicability.message ?? null }) };
	}

	/** The effective (Series-owned for a member) catalog and property context. */
	private shared(projectId: string): Pick<LoreExplorerScope, 'projectId' | 'catalog' | 'context'> {
		const settings = this.host.settings();
		const associated = new Map<string, string>();
		for (const properties of Object.values(effectiveLoreAssociatedProperties(settings, projectId)))
			for (const property of properties) if (property.key) associated.set(propertyKey(property.key), property.label);
		return { projectId, catalog: effectiveLoreCatalog(settings, projectId),
			context: { associated, sceneProperties: new Set(effectiveLoreTypeProperties(settings, projectId).map(entry => propertyKey(entry.property))) } };
	}

	/** Every candidate of the active Lore index as an explorer note, re-read only when its content revision changed. */
	readNotes(scope: LoreExplorerScope, registry: LorePropertyTypeRegistry): LoreExplorerNote[] {
		const index = this.host.loreIndex, resolveType = loreTypeResolver(scope.catalog);
		const signature = JSON.stringify([[...registry].sort(), scope.catalog?.loreTypes ?? [], [...scope.context.associated], [...scope.context.sceneProperties]]);
		const notes: LoreExplorerNote[] = [], live = new Set<string>();
		for (const candidate of index.all()) {
			live.add(candidate.path);
			const classified = scope.classify(candidate);
			const key = `${index.contentRevision(candidate.path) ?? -1}\n${signature}\n${candidate.loreType}\n${classified.scope}\n${classified.message}\n${candidate.applicability.validIds.join(',')}`;
			const cached = this.notes.get(candidate.path);
			if (cached && cached.key === key) { notes.push(cached.note); continue; }
			const note = this.note(candidate, index.content(candidate.path) ?? '', registry, scope, resolveType, classified);
			this.notes.set(candidate.path, { key, note }); notes.push(note);
		}
		for (const path of this.notes.keys()) if (!live.has(path)) this.notes.delete(path);
		return notes;
	}

	private note(candidate: LoreCandidate, content: string, registry: LorePropertyTypeRegistry, scope: LoreExplorerScope,
		resolveType: ReturnType<typeof loreTypeResolver>, classified: { scope: LoreScopeClass; message: string | null }): LoreExplorerNote {
		const resolved = candidate.loreType ? resolveType(candidate.loreType) : null;
		const typeKey = !candidate.loreType ? 'unclassified' : resolved?.label ? `type:${resolved.label}` : `unknown:${candidate.loreType}`;
		const typeLabel = !candidate.loreType ? 'Unclassified' : resolved?.label ?? candidate.loreType;
		const properties = new Map<string, LorePropertyValue>();
		let propertyError: string | null = null, historyId: string | null = null, images: LoreExplorerNote['images'] = null;
		try {
			const readings = loreDetailProperties(content, registry);
			const all = readings.map(reading => ({ key: reading.key, type: reading.type, value: reading.value, raw: reading.raw }));
			historyId = historyIdOf(all);
			for (const property of all) {
				const id = propertyColumnId(property.key);
				// A duplicate normalized key is ambiguous YAML; the first spelling is shown and native Properties repairs it.
				if (!properties.has(id) && lorePropertyKind(property.key, scope.context, true)) properties.set(id, property);
			}
			const value = (key: string) => all.find(property => propertyKey(property.key) === key)?.value;
			const paths = value(LORE_IMAGES_PROPERTY), active = value(LORE_ACTIVE_IMAGE_PROPERTY);
			if (Array.isArray(paths)) images = { paths: paths.filter((path): path is string => typeof path === 'string'), active: typeof active === 'string' ? active : null };
		} catch (error) { propertyError = message(error); }
		const seriesWide = candidate.applicability.kind === 'series-wide';
		return { path: candidate.path, title: candidate.title, aliases: candidate.aliases, typeKey, typeLabel,
			scope: classified.scope, scopeMessage: classified.message, seriesWide, books: seriesWide ? [] : candidate.applicability.validIds,
			properties, propertyError, historyId, images };
	}

	/** The owner's chronology, acquired once per version; a failure is returned, never replaced by an empty timeline. */
	async chronology(owner: HistoryOwnerScope): Promise<{ chronology: HistoryChronology | null; error: string }> {
		const ownerKey = `${owner.kind}:${owner.id}:${owner.folder}`, version = this.chronologyVersion;
		if (!this.chronologyState || this.chronologyState.version !== version || this.chronologyState.owner !== ownerKey) {
			const task = this.host.acquireChronology(owner, () => !this.disposed && this.chronologyVersion === version);
			this.chronologyState = { version, owner: ownerKey, task };
			task.catch(() => { if (this.chronologyState?.task === task) this.chronologyState = null; });
		}
		try { return { chronology: await this.chronologyState.task, error: '' }; }
		catch (error) { return { chronology: null, error: message(error) }; }
	}

	/**
	 * Prepared History entries for the given notes (those with a History association). Documents are read through
	 * `LoreHistoryStorage.read` and reused while the companion's stat is unchanged; the resolver also follows the
	 * note's content revision, registry and chronology version. Live values read the Lore index's authoritative
	 * captured content. A note that can't be read gets an explanation, never a guessed history.
	 */
	async historyEntries(scope: LoreExplorerScope, notes: readonly LoreExplorerNote[], registry: LorePropertyTypeRegistry,
		chronology: HistoryChronology | null): Promise<Map<string, LoreHistoryEntry>> {
		const result = new Map<string, LoreHistoryEntry>(), owner = scope.owner, ids = new Set<string>();
		if (!owner || !scope.catalog) return result;
		const signature = JSON.stringify([[...registry].sort(), scope.catalog.loreTypes, this.chronologyVersion, !!chronology]);
		for (const note of notes) {
			if (!note.historyId) continue;
			const id = note.historyId; ids.add(id);
			const companion = this.app.vault.getAbstractFileByPath(`${owner.folder}/${id}.json`);
			if (!(companion instanceof TFile)) { this.documents.delete(id); result.set(note.path, { status: 'error', message: 'Its History companion is missing. Open History to repair it.' }); continue; }
			let stored = this.documents.get(id);
			if (!stored || stored.mtime !== companion.stat.mtime || stored.size !== companion.stat.size) {
				const stat = { mtime: companion.stat.mtime, size: companion.stat.size };
				try { stored = { ...stat, document: (await this.host.loreHistory.read(owner, id)).document, error: '' }; }
				catch (error) { stored = { ...stat, document: null, error: message(error) }; }
				if (this.disposed) return result;
				this.documents.set(id, stored);
			}
			if (!stored.document) { result.set(note.path, { status: 'error', message: stored.error || 'History could not be read.' }); continue; }
			const key = `${companion.stat.mtime}:${companion.stat.size}\n${this.host.loreIndex.contentRevision(note.path) ?? -1}\n${signature}`;
			const cached = this.entries.get(note.path);
			if (cached && cached.key === key) { result.set(note.path, cached.entry); continue; }
			// Same guard as the History controller: a copied association never reads another note's archive.
			const relative = note.path.slice(owner.loreRoot === '/' ? 0 : owner.loreRoot.length + 1);
			const entry: LoreHistoryEntry = stored.document.loreLocator.relativePath !== relative
				? { status: 'error', message: 'This History belongs to another note (a copied association). Repair it in the ordinary note.' }
				: this.prepare(stored.document, note.path, scope.catalog, registry, chronology ?? { owner: { kind: owner.kind, id: owner.id }, projects: [], events: [] });
			this.entries.set(note.path, { key, entry }); result.set(note.path, entry);
		}
		for (const id of this.documents.keys()) if (!ids.has(id)) this.documents.delete(id);
		for (const path of this.entries.keys()) if (!result.has(path)) this.entries.delete(path);
		return result;
	}

	private prepare(document: HistoryDocument, path: string, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry, chronology: HistoryChronology): LoreHistoryEntry {
		const source = this.host.loreIndex.content(path);
		if (source === undefined) return { status: 'error', message: 'The note is not in the Lore index.' };
		try {
			return { status: 'ready', document,
				resolver: prepareHistoryResolver(document, chronology, readHistoryLiveValues(document, source, catalog, registry), 'active'),
				compose: prepareHistoryComposition(source, path, document, catalog, registry) };
		} catch (error) { return { status: 'error', message: message(error) }; }
	}
}
