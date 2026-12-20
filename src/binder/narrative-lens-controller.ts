import { Component, TFile, type TAbstractFile } from 'obsidian';
import { get } from 'svelte/store';
import type SagaPlugin from '../main';
import type { SagaSettings } from '../core/settings';
import { folderCache, manuscriptManager, narrativeLensStore, normalizedPath, targetFolderPath,
	type ManuscriptNode, type NarrativeLensState } from '../core/store';
import { SCENE_FIELDS, sceneTension } from '../planning/scenes/planning-scene-fields';
import { filterPlotLoreCandidates, sceneMentionedLore } from '../planning/plot-panel-model';
import { containsPath } from '../snapshots/snapshot-paths';
import type { SearchDropdownIcon } from '../shared/search-dropdown';
import type { CalendarRef } from '../timeline/calendar/calendar-model';
import type { CalendarScale } from '../timeline/calendar/calendar-conversion';
import {
	migrateNarrativeLensPaths, narrativeLensApplicable, narrativeLensKind, narrativeLensLinkTarget, narrativeLensListValue, narrativeLensMatches,
	narrativeLensNeedsPlanning, narrativeLensTensionLabel, removeNarrativeLensPaths,
	type NarrativeLensChapterCondition, type NarrativeLensCondition, type NarrativeLensConditionKind, type NarrativeLensEventCondition, type NarrativeLensPlanningFacts, type NarrativeLensQuery, type NarrativeLensSceneFacts,
} from './narrative-lens';
import {
	changeNarrativeLensPresets, narrativeLensPresetScope, narrativeLensPresetScopeCurrent, visibleNarrativeLensPresets,
	type NarrativeLensPreset, type NarrativeLensPresetChange, type NarrativeLensPresetScope,
} from './narrative-lens-presets';

/**
 * One choice of a condition's value list; `icon` is its identity marker (status icon and colour, storyline colour dot).
 * `path` is what the list searches and shows as its tooltip besides the label, when that isn't the value itself.
 */
export interface NarrativeLensChoice { value: string; label: string; detail?: string; icon?: SearchDropdownIcon; path?: string }

/** Canvas-derived facts plus the Promise choices read from the same snapshot. */
export interface NarrativeLensPlanning { facts: NarrativeLensPlanningFacts; promises: readonly NarrativeLensChoice[] }

/** Evaluates drafts against one gathered set of scene facts (the dialog's live count). */
export interface NarrativeLensSession {
	readonly sceneCount: number;
	count(query: NarrativeLensQuery, planning: NarrativeLensPlanningFacts | null): number;
	/** The matching scene paths, in Binder order (the Scene overview's filter). */
	matches(query: NarrativeLensQuery, planning: NarrativeLensPlanningFacts | null): string[];
}

/**
 * What the dialog filters when it isn't scenes: the Chapter overview's Chapters or a Timeline's events, with their own
 * conditions, choices and live count.
 */
export interface NarrativeLensSubject {
	readonly one: string;
	readonly many: string;
	readonly total: number;
	readonly kinds: readonly { kind: NarrativeLensConditionKind; label: string; icon: string }[];
	/** The live count's icon. */
	readonly icon: string;
	/** Asked only for the conditions `kinds` offers. */
	choices(kind: (NarrativeLensChapterCondition | NarrativeLensEventCondition)['kind']): readonly NarrativeLensChoice[];
	/** Why a condition has no choices, where that isn't only that nothing uses it. Also shown under an applied one. */
	unavailable?(kind: NarrativeLensConditionKind): string;
	count(query: NarrativeLensQuery, planning: NarrativeLensPlanningFacts | null): number;
	/** Date range conditions: their calendars, and what stops one from applying. Needed where `kinds` offers them. */
	readonly dates?: {
		readonly current: CalendarRef | null;
		scale(calendar: CalendarRef | null): CalendarScale | null;
		/** The events' span in that calendar's ticks, where an empty range opens; null when they aren't shown on it. */
		home(calendar: CalendarRef | null): readonly [number, number] | null;
		/** Whether an event begins within a span of those ticks. */
		marked(calendar: CalendarRef | null, start: number, end: number): boolean;
		/** Null when the range reads well. `blocked`: it can't be applied or saved as it stands. */
		check(condition: Extract<NarrativeLensCondition, { kind: 'worldDate' }>): { message: string; blocked: boolean } | null;
	};
}

/**
 * Another consumer of the lens dialog's conditions (the Scene overview filter): it keeps its own query and receives
 * Apply and Clear, so the Binder's lens and the stack are untouched. Facts and choices still come from the controller.
 */
export interface NarrativeLensTarget {
	readonly query: NarrativeLensQuery | null;
	readonly title: string;
	readonly description: string;
	readonly applyLabel: string;
	/** Absent for scenes. */
	readonly subject?: NarrativeLensSubject;
	/** Whose presets the dialog offers and saves; absent, the active project's. Null: none. */
	readonly presetScope?: NarrativeLensPresetScope | null;
	apply(query: NarrativeLensQuery): void | Promise<void>;
	clear(): void;
}

type MetadataFacts = Pick<NarrativeLensSceneFacts, 'pov' | 'assigned' | 'mentioned' | 'tension'>;

const NO_PATHS: ReadonlySet<string> = new Set();
/** Re-evaluation after scene metadata, status, structure or Canvas changes; the stack is never rebuilt by it. */
const REFRESH_DELAY = 400;

/**
 * Owns the applied narrative lens of the active project: gathers each scene's facts from existing Saga data
 * (metadata cache, lore index, Plotline membership, Binder statuses, the registered Canvas), publishes the
 * result to `narrativeLensStore`, and keeps it current. It never writes notes, metadata, Canvas or settings.
 */
export class NarrativeLensController extends Component {
	private query: NarrativeLensQuery | null = null;
	private planningFacts: NarrativeLensPlanningFacts | null = null;
	/** Promise names from the Canvas read that produced `planningFacts`, for the condition labels (Binder summary). */
	private promiseChoices: readonly NarrativeLensChoice[] = [];
	private planningStale = false;
	/** Metadata-derived facts per scene path; bounded by the manuscript's scenes and dropped with the lens. */
	private readonly metadataFacts = new Map<string, MetadataFacts>();
	private refreshTimer: number | null = null;
	private generation = 0;
	private readonly presetListeners = new Set<() => void>();

	constructor(private readonly plugin: SagaPlugin,
		private readonly persistPresets: (update: (settings: SagaSettings) => NarrativeLensPreset[]) => Promise<void>) { super(); }

	get appliedQuery(): NarrativeLensQuery | null { return this.query; }

	get presetScope(): NarrativeLensPresetScope | null { return narrativeLensPresetScope(this.plugin.settings); }

	private isPresetScopeCurrent(scope: NarrativeLensPresetScope): boolean {
		return narrativeLensPresetScopeCurrent(this.plugin.settings, scope);
	}

	/** Only open dialogs subscribe. Membership and definitions come from the current plugin data. */
	subscribePresets(scope: NarrativeLensPresetScope, listener: (presets: readonly NarrativeLensPreset[] | null) => void): () => void {
		const refresh = () => listener(this.isPresetScopeCurrent(scope)
			? visibleNarrativeLensPresets(this.plugin.settings.narrativeLensPresets, scope) : null);
		this.presetListeners.add(refresh);
		const unsubscribeSettings = this.plugin.subscribeProjectSettings(refresh);
		refresh();
		return () => { this.presetListeners.delete(refresh); unsubscribeSettings(); };
	}

	async changePreset(scope: NarrativeLensPresetScope, change: NarrativeLensPresetChange): Promise<void> {
		try {
			await this.persistPresets(settings => {
				if (!this.isPresetScopeCurrent(scope)) throw new Error(scope.fixed ? 'This timeline’s project or Series changed. Reopen the filter.' : 'The active project or Series changed. Reopen the filter.');
				return changeNarrativeLensPresets(settings.narrativeLensPresets, scope, change);
			});
		} finally {
			for (const listener of this.presetListeners) listener();
		}
	}

	onload(): void {
		const { app } = this.plugin;
		// A project switch clears the store (`clearActiveProjectWorkingSet`); drop the query with it.
		this.register(narrativeLensStore.subscribe(state => { if (!state && this.query) this.forget(); }));
		// A lens belongs to one manuscript root. Root renames migrate it first (vault rename below).
		this.register(targetFolderPath.subscribe(root => {
			const state = get(narrativeLensStore);
			if (state && state.root !== normalizedPath(root)) this.clear(false);
		}));
		this.register(folderCache.subscribe(() => this.scheduleRefresh()));
		this.registerEvent(app.vault.on('rename', (file, oldPath) => { this.metadataFacts.clear(); this.renamed(file, oldPath); }));
		this.registerEvent(app.vault.on('delete', file => { this.metadataFacts.delete(normalizedPath(file.path)); this.deleted(file); }));
		this.registerEvent(app.metadataCache.on('changed', file => {
			const path = normalizedPath(file.path);
			this.metadataFacts.delete(path);
			if (this.inRoot(path)) this.scheduleRefresh();
		}));
		this.registerEvent(app.vault.on('modify', file => {
			if (file instanceof TFile && file.extension === 'canvas' && this.query && narrativeLensNeedsPlanning(this.query)) this.scheduleRefresh(true);
		}));
		const statusesChanged = () => this.scheduleRefresh();
		window.addEventListener('scene-statuses-changed', statusesChanged);
		this.register(() => window.removeEventListener('scene-statuses-changed', statusesChanged));
		// Canvas edits (Threads, Promise/Payoff) and Plotline note changes can change matches without a scene edit.
		this.register(this.plugin.planning.subscribe(() => {
			if (!this.query) return;
			if (narrativeLensNeedsPlanning(this.query)) this.scheduleRefresh(true);
			else if (this.query.conditions.some(condition => condition.kind === 'plotline')) this.scheduleRefresh();
		}));
		// A scene opened anywhere (link, Plot, search) while it is outside the lens stays visible in the Binder.
		this.registerEvent(app.workspace.on('file-open', file => { if (file) this.reveal(file.path); }));
	}

	onunload(): void {
		this.cancelRefresh();
		this.generation++;
		this.query = null;
		this.planningFacts = null;
		this.metadataFacts.clear();
		this.presetListeners.clear();
		narrativeLensStore.set(null);
	}

	/** Applies (or replaces) the lens with nothing revealed, then re-stacks the current manuscript selection through it. */
	async apply(query: NarrativeLensQuery): Promise<void> {
		if (!narrativeLensApplicable(query)) throw new Error('Complete every condition before applying the lens.');
		const projectId = this.plugin.settings.activeProjectId;
		const root = normalizedPath(get(targetFolderPath));
		if (!projectId || !root) throw new Error('Choose an active project with a manuscript folder first.');
		const generation = ++this.generation;
		const planning = narrativeLensNeedsPlanning(query) ? await this.loadPlanning() : null;
		if (generation !== this.generation || this.plugin.settings.activeProjectId !== projectId || normalizedPath(get(targetFolderPath)) !== root) return;
		this.cancelRefresh();
		this.query = { match: query.match, conditions: query.conditions.map(condition => ({ ...condition })) };
		this.planningFacts = planning?.facts ?? null;
		this.promiseChoices = planning?.promises ?? [];
		this.planningStale = false;
		this.publish(projectId, root, NO_PATHS);
		await manuscriptManager.reapplyNarrativeLens(this.plugin.app);
	}

	/** Clears the lens; `restore` re-stacks the ordinary (unfiltered) selection. */
	clear(restore = true): void {
		if (!this.query && !get(narrativeLensStore)) return;
		this.forget();
		narrativeLensStore.set(null);
		if (restore) void manuscriptManager.reapplyNarrativeLens(this.plugin.app);
	}

	/**
	 * Keeps an item that is outside the lens visible: a scene opened or focused elsewhere, or an item created in
	 * the Binder while the lens is active. Revealed scenes also stack with their folder until the lens changes.
	 */
	reveal(path: string): void {
		const state = get(narrativeLensStore);
		const normalized = normalizedPath(path);
		if (!state || !this.inRoot(normalized) || state.matched.has(normalized) || state.revealed.has(normalized)) return;
		narrativeLensStore.set({ ...state, revealed: new Set([...state.revealed, normalized]) });
	}

	/** Facts of the current Binder scenes, gathered lazily and reused for every draft the dialog evaluates. */
	session(): NarrativeLensSession {
		const scenes = this.scenePaths();
		if (!this.query) this.metadataFacts.clear();
		const facts = new Map<string, NarrativeLensSceneFacts>();
		const factsFor = (path: string) => { let value = facts.get(path); if (!value) facts.set(path, value = this.sceneFacts(path)); return value; };
		return {
			sceneCount: scenes.length,
			count: (query, planning) => narrativeLensMatches(query, scenes, factsFor, planning).length,
			matches: (query, planning) => narrativeLensMatches(query, scenes, factsFor, planning),
		};
	}

	/** Reads the registered Canvas once (live view, else the closed file); null without a usable Planning Canvas. */
	async loadPlanning(): Promise<NarrativeLensPlanning | null> {
		const projectId = this.plugin.settings.activeProjectId;
		if (!projectId) return null;
		let data: Awaited<ReturnType<SagaPlugin['planning']['statisticsPlanning']>>;
		try { data = await this.plugin.planning.statisticsPlanning(projectId); }
		catch (error) { console.error('[Saga] Could not read the Planning Canvas for the narrative lens.', error); return null; }
		if (!data) return null;
		const threadScenes = new Map<string, Set<string>>(), threadFolders = new Map<string, Set<string>>();
		for (const event of data.threadEvents) {
			for (const folder of event.chapterFolders) threadFolders.set(event.threadId, (threadFolders.get(event.threadId) ?? new Set()).add(normalizedPath(folder)));
			if (!event.scenes.length) continue;
			const scenes = threadScenes.get(event.threadId) ?? new Set<string>();
			for (const scene of event.scenes) scenes.add(normalizedPath(scene));
			threadScenes.set(event.threadId, scenes);
		}
		const promiseScenes = new Map<string, Set<string>>();
		const promises: NarrativeLensChoice[] = [];
		for (const row of data.promises) {
			const scenes = new Set([...row.introductions, ...row.payoffScenes].flatMap(ref => ref.path ? [normalizedPath(ref.path)] : []));
			promiseScenes.set(row.promiseId, scenes);
			const label = row.title || row.name;
			promises.push({ value: row.promiseId, label, detail: row.payoffScenes.length ? 'Paid off' : 'No payoff scene' });
		}
		return { facts: { threadScenes, promiseScenes, threadFolders }, promises };
	}

	/** POV choices: the character lore the Plot POV picker offers. */
	characterChoices(): NarrativeLensChoice[] {
		const candidates = filterPlotLoreCandidates(this.plugin.loreIndex.all(), 'character', this.plugin.getActiveLoreCatalog());
		return this.loreChoices(candidates);
	}

	loreNoteChoices(): NarrativeLensChoice[] { return this.loreChoices(this.plugin.loreIndex.all()); }

	plotlineChoices(): NarrativeLensChoice[] {
		return this.plugin.planning.plotlines.map(plotline => ({ value: plotline.id, label: plotline.name, icon: storylineDot(plotline.color) }))
			.sort((left, right) => left.label.localeCompare(right.label));
	}

	threadChoices(): NarrativeLensChoice[] {
		return this.plugin.planning.threads.map(thread => ({ value: thread.id, label: thread.name, icon: storylineDot(thread.color) }))
			.sort((left, right) => left.label.localeCompare(right.label));
	}

	statusChoices(): NarrativeLensChoice[] {
		return this.plugin.settings.statusDefinitions.map(status => ({ value: status.id, label: status.name, icon: { icon: status.icon, color: status.color } }));
	}

	/** Display name of a lore path (the lore index title, else the file name). */
	loreTitle(path: string): string {
		return this.plugin.loreIndex.get(path)?.title ?? path.split('/').pop()?.replace(/\.md$/iu, '') ?? path;
	}

	private loreChoices(candidates: readonly { title: string; path: string }[]): NarrativeLensChoice[] {
		// Like the Plot pickers: titles only; the dropdown disambiguates duplicate titles by path itself.
		return candidates.map(candidate => ({ value: candidate.path, label: candidate.title }))
			.sort((left, right) => left.label.localeCompare(right.label) || left.value.localeCompare(right.value));
	}

	private forget(): void {
		this.cancelRefresh();
		this.generation++;
		this.query = null;
		this.planningFacts = null;
		this.planningStale = false;
		this.metadataFacts.clear();
	}

	private publish(projectId: string, root: string, revealed: ReadonlySet<string>): void {
		const query = this.query;
		if (!query) return;
		const matched = new Set(narrativeLensMatches(query, this.scenePaths(), path => this.sceneFacts(path), this.planningFacts));
		const state: NarrativeLensState = { projectId, root, matched, revealed, match: query.match, chips: query.conditions.map(condition => this.chip(condition)) };
		narrativeLensStore.set(state);
	}

	private chip(condition: NarrativeLensCondition): { label: string; icon: string } {
		const icon = narrativeLensKind(condition.kind).icon;
		const named = (choices: readonly NarrativeLensChoice[], value: string) => choices.find(choice => choice.value === value)?.label ?? 'Missing';
		switch (condition.kind) {
			case 'pov': return { icon, label: `POV: ${this.loreTitle(condition.path)}` };
			case 'lore': return { icon, label: `${condition.match === 'assigned' ? 'Assigned' : condition.match === 'mentioned' ? 'Mentions' : 'Lore'}: ${this.loreTitle(condition.path)}` };
			case 'plotline': return { icon, label: `Plotline: ${named(this.plotlineChoices(), condition.id)}` };
			case 'thread': return { icon, label: `Thread: ${named(this.threadChoices(), condition.id)}` };
			case 'promise': return { icon, label: `Promise: ${named(this.promiseChoices, condition.id)}` };
			case 'tension': return { icon, label: `Tension: ${narrativeLensTensionLabel(condition.min, condition.max)}` };
			case 'status': return { icon, label: `Status: ${named(this.statusChoices(), condition.id)}` };
			// Chapter conditions are offered only by the Chapter overview, never by the Binder's lens.
			default: return { icon, label: narrativeLensKind(condition.kind).label };
		}
	}

	private scenePaths(): string[] {
		return get(folderCache).filter((node: ManuscriptNode) => !node.isFolder).map(node => node.path);
	}

	private inRoot(path: string): boolean {
		const root = normalizedPath(get(targetFolderPath));
		return Boolean(root) && containsPath(root, normalizedPath(path)) && normalizedPath(path) !== root;
	}

	/**
	 * One scene's facts: the metadata-derived part is cached per scene and invalidated by that scene's own metadata
	 * change, so re-evaluating after a save resolves one scene's links, not the manuscript's. Plotline membership
	 * and Binder statuses are cheap lookups read fresh every time.
	 */
	private sceneFacts(path: string): NarrativeLensSceneFacts {
		const { settings } = this.plugin;
		let metadata = this.metadataFacts.get(path);
		if (!metadata) this.metadataFacts.set(path, metadata = this.readMetadataFacts(path));
		const root = normalizedPath(get(targetFolderPath));
		const statuses = new Set(settings.itemStatuses[path] ?? []);
		// A status on a containing folder (Chapter, Act or the project) covers its scenes.
		for (let folder = path.slice(0, Math.max(0, path.lastIndexOf('/'))); folder && containsPath(root, folder); folder = folder.slice(0, Math.max(0, folder.lastIndexOf('/')))) {
			for (const id of settings.itemStatuses[folder] ?? []) statuses.add(id);
		}
		return { ...metadata, plotlines: this.plugin.planning.scenePlotlineIds(path), statuses: [...statuses] };
	}

	/** A scene's resolved POV note (`saga-pov`, by the Plot panel's rule), read from the metadata cache; null if none. */
	scenePov(path: string): string | null {
		const { app } = this.plugin;
		const file = app.vault.getAbstractFileByPath(path);
		const frontmatter: Record<string, unknown> | undefined = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter : undefined;
		if (!frontmatter) return null;
		return narrativeLensListValue(frontmatter[SCENE_FIELDS.pov]).map(raw => this.resolveLore(raw, path)).find((value): value is string => Boolean(value)) ?? null;
	}

	/** POV, assignments, mentions and Tension from the metadata cache, resolved as the Plot panel resolves them. */
	private readMetadataFacts(path: string): MetadataFacts {
		const { app } = this.plugin;
		const file = app.vault.getAbstractFileByPath(path);
		const frontmatter: Record<string, unknown> = file instanceof TFile ? app.metadataCache.getFileCache(file)?.frontmatter ?? {} : {};
		const loreProperties = this.plugin.getActiveLoreTypeProperties();
		const resolve = (raw: string) => this.resolveLore(raw, path);
		const pov = narrativeLensListValue(frontmatter[SCENE_FIELDS.pov]).map(resolve).find((value): value is string => Boolean(value)) ?? null;
		const assignmentKeys = [SCENE_FIELDS.pov, SCENE_FIELDS.characters, SCENE_FIELDS.locations, SCENE_FIELDS.lore, ...loreProperties.map(entry => entry.property)];
		const assigned = new Set(assignmentKeys.flatMap(key => narrativeLensListValue(frontmatter[key]).map(resolve).filter((value): value is string => Boolean(value))));
		const mentioned = file instanceof TFile ? sceneMentionedLore(app.metadataCache, path, loreProperties) : NO_PATHS;
		return { pov, assigned, mentioned, tension: sceneTension(frontmatter[SCENE_FIELDS.tension]) };
	}

	/**
	 * An assignment value as Plot resolves its chips: exact lore path, Obsidian's link resolution, then lore titles/aliases.
	 * Shared with the Scene overview, so both read assignments by one rule.
	 */
	resolveLore(raw: string, scenePath: string): string | null {
		const target = narrativeLensLinkTarget(raw);
		if (!target) return null;
		const index = this.plugin.loreIndex;
		return index.get(target)?.path
			?? this.plugin.app.metadataCache.getFirstLinkpathDest(target, scenePath)?.path
			?? index.resolve(target).candidates[0]?.path
			?? null;
	}

	private renamed(file: TAbstractFile, oldPath: string): void {
		const state = get(narrativeLensStore);
		if (!state || !oldPath) return;
		const from = normalizedPath(oldPath), to = normalizedPath(file.path);
		const root = state.root === from || state.root.startsWith(`${from}/`) ? `${to}${state.root.slice(from.length)}` : state.root;
		const matched = migrateNarrativeLensPaths(state.matched, from, to);
		const revealed = migrateNarrativeLensPaths(state.revealed, from, to);
		// Synchronous, so the Binder's batched selection refresh already stacks renamed scenes through the lens.
		if (root !== state.root || matched !== state.matched || revealed !== state.revealed) narrativeLensStore.set({ ...state, root, matched, revealed });
	}

	private deleted(file: TAbstractFile): void {
		const state = get(narrativeLensStore);
		if (!state) return;
		const path = normalizedPath(file.path);
		const matched = removeNarrativeLensPaths(state.matched, path), revealed = removeNarrativeLensPaths(state.revealed, path);
		if (matched !== state.matched || revealed !== state.revealed) narrativeLensStore.set({ ...state, matched, revealed });
	}

	private scheduleRefresh(planning = false): void {
		if (!this.query) return;
		if (planning) this.planningStale = true;
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = window.setTimeout(() => { this.refreshTimer = null; void this.refresh(); }, REFRESH_DELAY);
	}

	private cancelRefresh(): void {
		if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
		this.refreshTimer = null;
	}

	/**
	 * Re-evaluates the applied lens for the Binder. The stacked manuscript is not rebuilt (an editor never
	 * disappears mid-sentence); its scenes stay visible in the Binder and the next selection uses the new result.
	 */
	private async refresh(): Promise<void> {
		const query = this.query, state = get(narrativeLensStore);
		if (!query || !state) return;
		const generation = this.generation;
		if (this.planningStale && narrativeLensNeedsPlanning(query)) {
			this.planningStale = false;
			const planning = await this.loadPlanning();
			if (generation !== this.generation || this.query !== query) return;
			this.planningFacts = planning?.facts ?? null;
			this.promiseChoices = planning?.promises ?? [];
		}
		const current = get(narrativeLensStore);
		if (!current || this.query !== query) return;
		const matched = new Set(narrativeLensMatches(query, this.scenePaths(), path => this.sceneFacts(path), this.planningFacts));
		const chips = query.conditions.map(condition => this.chip(condition));
		const chipsChanged = chips.some((chip, index) => chip.label !== current.chips[index]?.label);
		if (sameSet(matched, current.matched) && !chipsChanged) return;
		narrativeLensStore.set({ ...current, matched, chips: chipsChanged ? chips : current.chips });
	}
}

/** Plotlines and Threads show their color dot, hollow when uncolored, as in Plot. */
function storylineDot(color: string | null): SearchDropdownIcon {
	return color ? { dot: true, color } : { dot: true };
}

function sameSet(left: ReadonlySet<string>, right: ReadonlySet<string>): boolean {
	if (left.size !== right.size) return false;
	for (const value of left) if (!right.has(value)) return false;
	return true;
}
