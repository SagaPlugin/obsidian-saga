import { MarkdownView, TFile } from 'obsidian';
import { get } from 'svelte/store';
import type SagaPlugin from '../main';
import { folderCache, normalizedPath, targetFolderPath } from '../core/store';
import { narrativeLensListValue } from '../binder/narrative-lens';
import type { NarrativeLensChoice } from '../binder/narrative-lens-controller';
import { SCENE_FIELDS, sceneTension, sceneWordGoal, type SceneFieldRef } from '../planning/scenes/planning-scene-fields';
import { filterPlotLoreCandidates, OTHER_LORE_KEY, plotLoreTypeSections, type PlotLoreSection } from '../planning/plot-panel-model';
import { plotlineEntryLabel } from '../planning/storylines/planning-plotline-membership';
import { threadRoleLabel } from '../planning/storylines/planning-threads';
import { threadResolutionLabel } from '../planning/storylines/planning-series-storylines';
import { PLANNING_COLORS, plotPointColor } from '../planning/canvas/planning-colors';
import { scenePlotPointTitle } from '../planning/planning-model';
import { stripBinderOrderPrefix } from '../binder/binder-items';
import { configuredPathContains } from '../core/projects';
import { SceneWordCounter } from '../binder/binder-project-stats';
import { documentFingerprint } from '../manuscript/manuscript-metrics';
import { buildSceneIdEdit, inspectSceneId, newSceneId, SAGA_SCENE_ID_PROPERTY, validSceneId } from '../planning/scenes/planning-scene-identity';
import { resolveRevisionScenes, revisionMarkRefusal, type ResolvedScene, type RevisionMark, type RevisionSceneIdentity } from './revision';
import {
	sceneOverviewColumnValues, sceneOverviewListEdit, sceneOverviewPovEdit, sceneOverviewStatusEdit, sceneOverviewTitle,
	SCENE_OVERVIEW_TEXT_FIELDS, type SceneOverviewColumn, type SceneOverviewListMode, type SceneOverviewPovMode, type SceneOverviewSceneValues, type SceneOverviewStatusMode,
	type SceneOverviewTextColumn, type SceneOverviewValue,
} from './scene-overview';

/** One lore assignment property the overview edits: Characters, Locations, a configured Lore type, or Other lore. */
export interface SceneOverviewLoreField {
	/** The scene property; unique, so it doubles as the field's key. */
	property: string;
	label: string;
	ref: SceneFieldRef;
	/** Which lore notes the Plot picker offers for it (Lore classification). */
	section: PlotLoreSection;
}

export type SceneOverviewEdit =
	| { kind: 'pov'; mode: SceneOverviewPovMode; target: string }
	| { kind: 'assignments'; field: SceneOverviewLoreField; mode: SceneOverviewListMode; targets: readonly string[] }
	| { kind: 'plotlines'; mode: SceneOverviewListMode; targets: readonly string[] }
	| { kind: 'status'; mode: SceneOverviewStatusMode; targets: readonly string[] }
	/** Word-count goal (Narrative tab): a positive whole number, or null to clear. */
	| { kind: 'goal'; goal: number | null }
	/** Tension (Planning tab): 1–10, or null to clear. */
	| { kind: 'tension'; tension: number | null };

/** Canvas-derived narrative values per scene, from one read of the registered Planning Canvas. */
export interface SceneOverviewNarrative {
	/** Direct assignments by target: scene paths and Chapter folders. */
	plotPoints: ReadonlyMap<string, readonly SceneOverviewValue[]>;
	/** Each direct Plot point → Chapter assignment, which the Chapter folder's scenes inherit as context. */
	chapterPlotPoints: readonly { folder: string; chapter: string; index: number; value: SceneOverviewValue }[];
	/** Canonical beat order by card, for merging a scene's direct and inherited values. */
	pointIndex: ReadonlyMap<string, number>;
	threads: ReadonlyMap<string, readonly SceneOverviewValue[]>;
	/** Threads whose cards are connected to a Chapter group, by its folder. They are not scene participation. */
	chapterThreads: ReadonlyMap<string, readonly SceneOverviewValue[]>;
	promises: ReadonlyMap<string, readonly SceneOverviewValue[]>;
}

export interface SceneOverviewPreview {
	changed: number;
	unchanged: number;
	/** Scenes the edit would refuse (a malformed property); they are reported, never rewritten. */
	refused: { path: string; reason: string }[];
}

export interface SceneOverviewResult {
	changed: string[];
	unchanged: string[];
	failed: { path: string; title: string; reason: string }[];
	/** Set when the active project or manuscript changed mid-run; remaining scenes were not attempted. */
	stopped: boolean;
}

const CHARACTERS: SceneOverviewLoreField = { property: SCENE_FIELDS.characters, label: 'Characters', ref: 'characters', section: 'character' };
const LOCATIONS: SceneOverviewLoreField = { property: SCENE_FIELDS.locations, label: 'Locations', ref: 'locations', section: 'location' };

type CachedValues = Omit<SceneOverviewSceneValues, 'plotlines' | 'status' | 'plotPoints' | 'threads' | 'promises' | 'words'> & { plotlineEntries: readonly string[] };
const NONE: readonly SceneOverviewValue[] = [];

/** Only text is a planning value, as in Plot. */
const text = (value: unknown): string => typeof value === 'string' ? value : '';
const errorText = (error: unknown): string => error instanceof Error ? error.message : String(error);

/**
 * Reads and edits the Scene overview's metadata from Saga's existing authorities: scene frontmatter through the
 * metadata cache (resolved as Plot and the narrative lens resolve it), Plotline membership from Planning and
 * Binder statuses from `settings.itemStatuses`. Writes go through Planning's guarded scene-property transforms
 * and the Binder's status persistence; nothing here stores metadata of its own.
 */
export class SceneOverviewSource {
	/** Metadata-derived values per scene; invalidated per scene by its metadata change, cleared on lore/structure changes. */
	private readonly cache = new Map<string, CachedValues>();
	private loreFields: SceneOverviewLoreField[] | null = null;
	/** Narrative tab: the last Canvas read (null before one, or without a usable Canvas) and body word counts. */
	private narrativeValues: SceneOverviewNarrative | null = null;
	/** Each scene's plot-point context derived from `narrativeValues`; replaced with it. */
	private sceneContext = new Map<string, readonly SceneOverviewValue[]>();
	private readonly wordCounter = new SceneWordCounter();
	private wordCounts: ReadonlyMap<string, number> = new Map();
	private wordGeneration = 0;
	private narrativeGeneration = 0;
	/** Revision tab: current prose fingerprints of scenes with monitored completions (null: unreadable). */
	private fingerprints: ReadonlyMap<string, string | null> = new Map();
	private fingerprintGeneration = 0;
	private fingerprintsRead = false;

	constructor(private readonly plugin: SagaPlugin) {}

	/** Drops the Narrative tab's Canvas values and word counts (project or manuscript switch). */
	resetNarrative(): void {
		this.narrativeValues = null;
		this.sceneContext = new Map();
		this.wordCounts = new Map();
		this.wordCounter.clear();
		this.narrativeGeneration++;
		this.wordGeneration++;
	}

	get narrativeLoaded(): boolean { return this.narrativeValues !== null; }

	invalidate(path?: string): void {
		if (path === undefined) { this.cache.clear(); this.loreFields = null; }
		else this.cache.delete(path);
	}

	get root(): string { return normalizedPath(get(targetFolderPath)); }
	get projectId(): string | null { return this.plugin.settings.activeProjectId ?? null; }
	get projectName(): string { return this.plugin.getActiveProject()?.name ?? ''; }

	/** Scene paths currently in the Binder (the manuscript's Markdown rows). */
	scenePaths(): Set<string> {
		return new Set(get(folderCache).filter(node => !node.isFolder).map(node => node.path));
	}

	savedWords(path: string): number | null { return this.wordCounts.get(path) ?? null; }

	sceneGoal(path: string): number | null {
		const cached = this.cache.get(path);
		if (cached) return cached.goal ?? null;
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? sceneWordGoal(this.plugin.app.metadataCache.getFileCache(file)?.frontmatter?.[SCENE_FIELDS.wordGoal]) : null;
	}

	/** Direct assignments only: a scene's own, or a folder's Chapter assignment. */
	plotPoints(path: string): readonly SceneOverviewValue[] { return this.narrativeValues?.plotPoints.get(path) ?? NONE; }

	/** Threads attached to a Chapter itself. */
	chapterThreads(folder: string): readonly SceneOverviewValue[] { return this.narrativeValues?.chapterThreads.get(folder) ?? NONE; }
	/** Canonical order of a beat card. */
	plotPointOrder(nodeId: string | null): number { return this.narrativeValues?.pointIndex.get(nodeId ?? '') ?? 0; }

	/**
	 * A scene's plot-point context: its direct assignments plus those inherited from every Chapter connected to a
	 * folder holding it, each beat once in canonical order. An inherited-only value is marked `inherited`, and a
	 * value a Chapter supplies names it in its `title`.
	 */
	scenePlotPoints(path: string): readonly SceneOverviewValue[] {
		const narrative = this.narrativeValues;
		if (!narrative) return NONE;
		const known = this.sceneContext.get(path);
		if (known) return known;
		const direct = narrative.plotPoints.get(path) ?? NONE;
		const inherited = narrative.chapterPlotPoints.filter(entry => configuredPathContains(entry.folder, path));
		let result = direct;
		if (inherited.length) {
			const merged = new Map<string | null, { value: SceneOverviewValue; direct: boolean; chapters: string[] }>(
				direct.map(value => [value.key, { value, direct: true, chapters: [] }]));
			for (const entry of inherited) {
				let item = merged.get(entry.value.key);
				if (!item) merged.set(entry.value.key, item = { value: entry.value, direct: false, chapters: [] });
				if (!item.chapters.includes(entry.chapter)) item.chapters.push(entry.chapter);
			}
			const index = (value: SceneOverviewValue) => narrative.pointIndex.get(value.key ?? '') ?? 0;
			result = [...merged.values()].sort((a, b) => index(a.value) - index(b.value)).map(({ value, direct: own, chapters }) => chapters.length
				? { ...value, ...(own ? {} : { inherited: true }), title: scenePlotPointTitle({ direct: own, chapters: chapters.map(name => ({ id: name, name })) }, value.label) }
				: value);
		}
		this.sceneContext.set(path, result);
		return result;
	}

	values(path: string): SceneOverviewSceneValues {
		let cached = this.cache.get(path);
		if (!cached) this.cache.set(path, cached = this.read(path));
		const { plotlineEntries, ...rest } = cached;
		return { ...rest, plotPoints: this.scenePlotPoints(path), plotlines: this.plotlineValues(path, plotlineEntries), status: this.statusValues(path),
			threads: this.narrativeValues?.threads.get(path) ?? NONE, promises: this.narrativeValues?.promises.get(path) ?? NONE,
			words: this.wordCounts.get(path) ?? null };
	}

	/**
	 * Reads the registered Planning Canvas once (the live view, else the closed file) through
	 * `PlanningService.statisticsPlanning`, the narrative lens's source: each scene's Threads from direct Thread
	 * card edges (as Plot's Threads section), with Plot's resolution label, and the Promises it introduces or whose
	 * Payoff it holds, with the Promise's tracked state. Returns false without a usable Canvas (values stay empty).
	 */
	async loadNarrative(): Promise<boolean> {
		const projectId = this.projectId, generation = ++this.narrativeGeneration;
		if (!projectId) return false;
		let data: Awaited<ReturnType<SagaPlugin['planning']['statisticsPlanning']>>;
		try { data = await this.plugin.planning.statisticsPlanning(projectId); }
		catch (error) { console.error('[Saga] Could not read the Planning Canvas for the Scene overview.', error); data = null; }
		if (generation !== this.narrativeGeneration || this.projectId !== projectId) return false;
		this.sceneContext = new Map();
		if (!data) { this.narrativeValues = { plotPoints: new Map(), chapterPlotPoints: [], pointIndex: new Map(), threads: new Map(), chapterThreads: new Map(), promises: new Map() }; return false; }
		const planning = this.plugin.planning;
		const threadsById = new Map(planning.threads.map(thread => [thread.id, thread] as const));
		const resolutions = planning.threadResolutions(null);
		const { threadEvents } = data;
		const threadValues = (holders: (event: typeof threadEvents[number]) => readonly string[]): Map<string, SceneOverviewValue[]> => {
			const roles = new Map<string, Map<string, string[]>>();
			for (const event of threadEvents) for (const holder of holders(event)) {
				const path = normalizedPath(holder);
				const byThread = roles.get(path) ?? new Map<string, string[]>();
				byThread.set(event.threadId, [...byThread.get(event.threadId) ?? [], threadRoleLabel({ role: event.role })]);
				roles.set(path, byThread);
			}
			return new Map([...roles].map(([path, byThread]) => [path, [...byThread].map(([id, labels]) => {
				const thread = threadsById.get(id);
				const resolution = resolutions.get(id);
				const byCard = data.resolved.has(id) && !(resolution?.here ?? false);
				const state = thread && resolution ? { ...resolution, byCard, resolved: resolution.resolved || data.resolved.has(id) } : null;
				return { key: id, label: thread?.name ?? 'Unknown thread', color: thread?.color ?? PLANNING_COLORS.thread,
					detail: [...new Set(labels)].join(', '),
					...(state ? { state: { tone: state.resolved ? 'resolved' as const : 'open' as const, label: threadResolutionLabel(state) } } : {}) };
			})] as const));
		};
		const threads = threadValues(event => event.scenes), chapterThreads = threadValues(event => event.chapterFolders);
		const promises = new Map<string, SceneOverviewValue[]>();
		const add = (path: string | null, value: SceneOverviewValue) => {
			if (!path) return;
			const key = normalizedPath(path);
			promises.set(key, [...promises.get(key) ?? [], value]);
		};
		for (const row of data.promises) {
			const label = row.title || row.name;
			const state = { tone: row.status === 'resolved' ? 'resolved' as const : row.status === 'unresolved' ? 'open' as const : 'attention' as const,
				label: row.status === 'resolved' ? 'Resolved' : row.status === 'unresolved' ? 'Unresolved' : row.problems.join(' · ') || 'Needs attention' };
			for (const scene of row.introductions) add(scene.path, { key: row.promiseId, label, detail: 'Promise', state });
			for (const scene of row.payoffScenes) add(scene.path, { key: row.promiseId, label, detail: 'Payoff', state });
		}
		const plotPoints = new Map<string, SceneOverviewValue[]>();
		const chapterPlotPoints: SceneOverviewNarrative['chapterPlotPoints'][number][] = [];
		const pointIndex = new Map<string, number>();
		for (const point of data.plotPoints) {
			const value: SceneOverviewValue = { key: point.nodeId, label: point.label, color: plotPointColor(point.index, point.count) };
			pointIndex.set(point.nodeId, point.index);
			const paths = new Set(point.targets.map(target => normalizedPath(target.kind === 'scene' ? target.path : target.folderPath)));
			for (const path of paths) {
				const values = plotPoints.get(path) ?? [];
				values.push(value);
				plotPoints.set(path, values);
			}
			for (const target of point.targets) if (target.kind === 'chapter') {
				const folder = normalizedPath(target.folderPath);
				chapterPlotPoints.push({ folder, index: point.index, value,
					chapter: stripBinderOrderPrefix(target.name.trim() || (folder.split('/').pop() ?? folder)) });
			}
		}
		this.narrativeValues = { threads, chapterThreads, promises, plotPoints, chapterPlotPoints, pointIndex };
		return true;
	}

	/**
	 * Body word counts of the given scenes with the Binder header's rule and cache (`SceneWordCounter`: frontmatter
	 * excluded, read from disk, re-read only when a note's mtime/size changed). Returns false when superseded.
	 */
	async countWords(paths: readonly string[]): Promise<boolean> {
		const generation = ++this.wordGeneration;
		const { vault } = this.plugin.app;
		const sources = paths.flatMap(path => {
			const file = vault.getAbstractFileByPath(path);
			return file instanceof TFile ? [{ path, mtime: file.stat.mtime, size: file.stat.size, read: () => vault.cachedRead(file) }] : [];
		});
		try {
			const counts = await this.wordCounter.counts(sources, () => generation === this.wordGeneration);
			if (!counts || generation !== this.wordGeneration) return false;
			this.wordCounts = counts;
			return true;
		} catch (error) {
			console.error('[Saga] Could not count scene words for the Scene overview.', error);
			return false;
		}
	}

	/** The values a column holds across the given scenes, with how many scenes hold each (the filter panel's choices). */
	columnChoices(column: SceneOverviewColumn, scenes: readonly string[]): (NarrativeLensChoice & { count: number })[] {
		const counts = new Map<string, { label: string; count: number; icon?: NarrativeLensChoice['icon'] }>();
		for (const path of scenes) {
			const seen = new Set<string>();
			for (const entry of sceneOverviewColumnValues(this.values(path), column)) {
				if (!entry.key || seen.has(entry.key)) continue;
				seen.add(entry.key);
				const icon = column === 'status' && entry.icon ? { icon: entry.icon, ...(entry.color ? { color: entry.color } : {}) }
					: column === 'plotPoints' || column === 'plotlines' || column === 'threads' ? (entry.color ? { dot: true as const, color: entry.color } : { dot: true as const }) : undefined;
				counts.set(entry.key, { label: entry.label, count: (counts.get(entry.key)?.count ?? 0) + 1, ...(icon ? { icon } : {}) });
			}
		}
		return [...counts].map(([value, entry]) => ({ value, label: entry.label, count: entry.count, ...(entry.icon ? { icon: entry.icon } : {}) }))
			.sort((left, right) => left.label.localeCompare(right.label));
	}

	/** Own Binder statuses of any Binder item (folders show theirs; a folder's status never propagates in this view). */
	statusValues(path: string): SceneOverviewValue[] {
		const ids = this.plugin.settings.itemStatuses[path] ?? [];
		return this.plugin.settings.statusDefinitions.filter(status => ids.includes(status.id))
			.map(status => ({ key: status.id, label: status.name, icon: status.icon, color: status.color }));
	}

	/** Configured non-Character/Location Lore types (each its own property), then Other lore (`saga-lore`), as in Plot. */
	loreTypeFields(): SceneOverviewLoreField[] {
		return this.loreFields ??= this.readLoreTypeFields();
	}

	private readLoreTypeFields(): SceneOverviewLoreField[] {
		const configured = this.plugin.getActiveLoreTypeProperties();
		const every = new Set([...configured.map(entry => entry.key), OTHER_LORE_KEY]);
		return plotLoreTypeSections(configured, {}, every, []).map(section => ({
			property: section.property, label: section.label, section: section.section,
			ref: section.section === 'other' ? 'lore' : { loreProperty: section.property },
		}));
	}

	characterField(): SceneOverviewLoreField { return CHARACTERS; }
	locationField(): SceneOverviewLoreField { return LOCATIONS; }

	/** Lore notes the Plot picker offers for a field: same Lore classification, same active lore scope. */
	loreChoices(field: SceneOverviewLoreField): NarrativeLensChoice[] {
		return filterPlotLoreCandidates(this.plugin.loreIndex.all(), field.section, this.plugin.getActiveLoreCatalog())
			.map(candidate => ({ value: candidate.path, label: candidate.title }))
			.sort((left, right) => left.label.localeCompare(right.label) || left.value.localeCompare(right.value));
	}

	povChoices(): NarrativeLensChoice[] { return this.plugin.narrativeLens.characterChoices(); }
	plotlineChoices(): NarrativeLensChoice[] { return this.plugin.narrativeLens.plotlineChoices(); }
	statusChoices(): NarrativeLensChoice[] { return this.plugin.narrativeLens.statusChoices(); }
	loreTitle(path: string): string { return this.plugin.narrativeLens.loreTitle(path); }

	/** Values the selected scenes currently hold in one field, with how many scenes hold each (Remove offers these). */
	presentValues(kind: SceneOverviewEdit['kind'], field: SceneOverviewLoreField | null, scenes: readonly string[]): (NarrativeLensChoice & { count: number })[] {
		const counts = new Map<string, { label: string; count: number; icon?: NarrativeLensChoice['icon'] }>();
		for (const path of scenes) {
			const values = this.values(path);
			const entries: readonly SceneOverviewValue[] = kind === 'plotlines' ? values.plotlines : kind === 'status' ? values.status
				: kind === 'pov' ? (values.pov ? [values.pov] : []) : this.fieldValues(path, field);
			const seen = new Set<string>();
			for (const entry of entries) {
				if (!entry.key || seen.has(entry.key)) continue;
				seen.add(entry.key);
				const current = counts.get(entry.key);
				const icon = kind === 'status' && entry.icon ? { icon: entry.icon, ...(entry.color ? { color: entry.color } : {}) }
					: kind === 'plotlines' ? (entry.color ? { dot: true as const, color: entry.color } : { dot: true as const }) : undefined;
				counts.set(entry.key, { label: entry.label, count: (current?.count ?? 0) + 1, ...(icon ? { icon } : {}) });
			}
		}
		return [...counts].map(([value, entry]) => ({ value, label: entry.label, count: entry.count, ...(entry.icon ? { icon: entry.icon } : {}) }))
			.sort((left, right) => left.label.localeCompare(right.label));
	}

	/** Predicts an edit from the metadata cache with the same transforms the write uses; the write re-reads each scene. */
	preview(edit: SceneOverviewEdit, scenes: readonly string[]): SceneOverviewPreview {
		const result: SceneOverviewPreview = { changed: 0, unchanged: 0, refused: [] };
		for (const path of scenes) {
			try {
				if (this.predict(edit, path)) result.changed++;
				else result.unchanged++;
			} catch (error) { result.refused.push({ path, reason: errorText(error) }); }
		}
		return result;
	}

	/**
	 * Applies an edit to each scene in turn. Every scene property write is one guarded snapshot → transform →
	 * write (`PlanningService.transformScene*`), so open manuscript sessions, native views and unsaved buffers keep
	 * their existing protection; a scene that cannot be written is reported and the rest continue. Statuses are one
	 * Binder status batch with one save. The run stops if the project or manuscript changes.
	 */
	async apply(edit: SceneOverviewEdit, scenes: readonly string[], progress?: (done: number, total: number) => void): Promise<SceneOverviewResult> {
		const result: SceneOverviewResult = { changed: [], unchanged: [], failed: [], stopped: false };
		const projectId = this.projectId, root = this.root;
		const current = () => this.projectId === projectId && this.root === root;
		const title = (path: string) => sceneOverviewTitle(path.split('/').pop()?.replace(/\.md$/iu, '') ?? path);
		if (!projectId || !root) throw new Error('Choose an active project with a manuscript folder first.');
		if (edit.kind === 'status') return this.applyStatuses(edit, scenes, result);
		for (const [index, path] of scenes.entries()) {
			if (!current()) { result.stopped = true; break; }
			progress?.(index, scenes.length);
			if (!this.scenePaths().has(path)) { result.failed.push({ path, title: title(path), reason: 'The scene is no longer in the manuscript.' }); continue; }
			try {
				if (await this.write(edit, path)) result.changed.push(path);
				else result.unchanged.push(path);
			} catch (error) { result.failed.push({ path, title: title(path), reason: errorText(error) }); }
		}
		progress?.(scenes.length, scenes.length);
		return result;
	}

	private async applyStatuses(edit: Extract<SceneOverviewEdit, { kind: 'status' }>, scenes: readonly string[], result: SceneOverviewResult): Promise<SceneOverviewResult> {
		const statuses = this.plugin.settings.itemStatuses, known = this.scenePaths();
		const defined = new Set(this.plugin.settings.statusDefinitions.map(status => status.id));
		const ids = edit.targets.filter(id => defined.has(id));
		for (const path of scenes) {
			if (!known.has(path)) { result.failed.push({ path, title: sceneOverviewTitle(path.split('/').pop()?.replace(/\.md$/iu, '') ?? path), reason: 'The scene is no longer in the manuscript.' }); continue; }
			const next = sceneOverviewStatusEdit(edit.mode, statuses[path] ?? [], ids);
			if (!next) { result.unchanged.push(path); continue; }
			if (next.length) statuses[path] = next;
			else delete statuses[path];
			result.changed.push(path);
		}
		if (result.changed.length) {
			this.plugin.notifyStatusesChanged(result.changed.length === 1 ? result.changed[0] : result.changed);
			await this.plugin.saveStatusData();
		}
		return result;
	}

	private write(edit: Exclude<SceneOverviewEdit, { kind: 'status' }>, path: string): Promise<boolean> {
		const planning = this.plugin.planning;
		const resolve = (raw: string) => this.plugin.narrativeLens.resolveLore(raw, path);
		switch (edit.kind) {
			case 'goal': return planning.setSceneWordGoal(path, edit.goal);
			case 'tension': return planning.setSceneTension(path, edit.tension);
			case 'pov': return planning.transformScenePov(path, value =>
				sceneOverviewPovEdit(edit.mode, value, value.trim() ? resolve(value) : null, edit.target, loreLink(edit.target)));
			case 'assignments': return planning.transformSceneAssignments(path, edit.field.ref, entries =>
				sceneOverviewListEdit(edit.mode, entries, resolve, edit.targets, loreLink));
			case 'plotlines': return planning.transformScenePlotlines(path, (entries, membership, linkFor) =>
				sceneOverviewListEdit(edit.mode, entries, (_, index) => { const entry = membership[index]; return entry?.status === 'member' ? entry.plotline.id : null; },
					edit.targets, linkFor));
		}
	}

	/**
	 * Saves one planning text through Plot's guarded field write, against the text it was edited from. `file` is the scene
	 * itself, so a scene the Binder moves meanwhile keeps the text.
	 */
	async saveText(file: TFile, column: SceneOverviewTextColumn, value: string, expected: string): Promise<void> {
		try { await this.plugin.planning.updateSceneField(file.path, SCENE_OVERVIEW_TEXT_FIELDS[column], value, expected); }
		finally { this.invalidate(normalizedPath(file.path)); }
	}

	/** Cached-frontmatter prediction; throws where the write would refuse a malformed property. */
	private predict(edit: SceneOverviewEdit, path: string): boolean {
		if (edit.kind === 'status') return sceneOverviewStatusEdit(edit.mode, this.plugin.settings.itemStatuses[path] ?? [], edit.targets) !== null;
		const frontmatter = this.frontmatter(path);
		const resolve = (raw: string) => this.plugin.narrativeLens.resolveLore(raw, path);
		if (edit.kind === 'goal') {
			const raw = frontmatter[SCENE_FIELDS.wordGoal];
			// A present but invalid value is replaced by Set and removed by Clear.
			return edit.goal === null ? raw !== undefined : sceneWordGoal(raw) !== edit.goal;
		}
		if (edit.kind === 'tension') {
			const raw = frontmatter[SCENE_FIELDS.tension];
			return edit.tension === null ? raw !== undefined : sceneTension(raw) !== edit.tension;
		}
		if (edit.kind === 'pov') {
			const value = frontmatter[SCENE_FIELDS.pov];
			if (value !== undefined && value !== null && typeof value !== 'string') throw new Error(`${SCENE_FIELDS.pov} is not a single link.`);
			const current = typeof value === 'string' ? value : '';
			return sceneOverviewPovEdit(edit.mode, current, current.trim() ? resolve(current) : null, edit.target, loreLink(edit.target)) !== null;
		}
		const property = edit.kind === 'plotlines' ? SCENE_FIELDS.plotlines : edit.field.property;
		const entries = strictList(frontmatter[property], property);
		if (edit.kind === 'assignments') return sceneOverviewListEdit(edit.mode, entries, resolve, edit.targets, loreLink) !== null;
		const membership = this.plugin.planning.sceneMembership(path, entries);
		return sceneOverviewListEdit(edit.mode, entries, (_, index) => { const entry = membership[index]; return entry?.status === 'member' ? entry.plotline.id : null; },
			edit.targets, id => id) !== null;
	}

	// -------------------------------------------------------------------------------------------------------------
	// Revision

	/** Drops the Revision tab's fingerprints and releases its shared metrics (tab left, project switch, close). */
	resetRevision(): void {
		this.fingerprints = new Map();
		this.fingerprintsRead = false;
		this.fingerprintGeneration++;
		this.plugin.planning.releaseSceneMetrics(this);
	}

	/** A scene's `saga-scene-id` as the metadata cache holds it; writes re-inspect the authoritative text. */
	revisionIdentity(path: string): RevisionSceneIdentity {
		const frontmatter = this.frontmatter(path);
		const keys = Object.keys(frontmatter).filter(key => key.toLocaleLowerCase() === SAGA_SCENE_ID_PROPERTY);
		if (!keys.length) return { path, idState: 'missing', id: null };
		const value = frontmatter[keys[0]!];
		return keys.length === 1 && validSceneId(value) ? { path, idState: 'valid', id: value } : { path, idState: 'malformed', id: null };
	}

	/** Verified ownership of the active book's completion records for these scenes (the whole manuscript). */
	revisionScenes(paths: readonly string[]): Map<string, ResolvedScene> {
		const projectId = this.projectId;
		const book = projectId ? this.plugin.revision.book(projectId).record : null;
		return resolveRevisionScenes(paths.map(path => this.revisionIdentity(path)), book, path => this.plugin.app.vault.getAbstractFileByPath(path) !== null);
	}

	/** The current prose fingerprint, null when unreadable, undefined until loaded. */
	fingerprint(path: string): string | null | undefined { return this.fingerprints.get(path); }

	/** Whether fingerprints have been read since the Revision tab was last reset; later reads replace them in place. */
	get fingerprintsLoaded(): boolean { return this.fingerprintsRead; }

	/**
	 * Current prose fingerprints of the given scenes: authoritative live text where a scene is open (a manuscript stack
	 * session's body, else a native view's data, unsaved edits included), otherwise Planning's shared saved metrics
	 * (re-read only when a note's mtime/size changed). Returns false when superseded.
	 */
	async loadFingerprints(paths: readonly string[]): Promise<boolean> {
		const generation = ++this.fingerprintGeneration;
		let metrics: Map<string, { fingerprint?: string }>;
		try { metrics = await this.plugin.planning.sceneMetricsFor(this, paths); }
		catch (error) { console.error('[Saga] Could not read scene prose for the Revision tab.', error); return false; }
		if (generation !== this.fingerprintGeneration) return false;
		const native = new Map<string, string>();
		for (const leaf of this.plugin.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file && !native.has(view.file.path)) native.set(view.file.path, view.getViewData());
		}
		const next = new Map<string, string | null>();
		for (const path of paths) next.set(path, this.liveFingerprint(path, native) ?? metrics.get(path)?.fingerprint ?? null);
		this.fingerprints = next;
		this.fingerprintsRead = true;
		return true;
	}

	private liveFingerprint(path: string, native: ReadonlyMap<string, string>): string | null {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) return null;
		const scene = this.plugin.documents.get(file);
		if (scene) return documentFingerprint(scene.text, { bodyOnly: true });
		const data = native.get(path);
		return data === undefined ? null : documentFingerprint(data);
	}

	/**
	 * Marks passes complete, scene by scene in manuscript order: one fresh guarded snapshot (live text, unsaved edits
	 * included) verifies the scene's ID and ownership and gives the reviewed prose's fingerprint. A scene without an ID
	 * gets one through the guarded scene-ID edit (prose unchanged); a malformed or copied ID is refused and reported.
	 * All marks are saved in one write. The run stops if the project or manuscript changes.
	 */
	async markRevision(entries: readonly { path: string; passIds: readonly string[] }[], progress?: (done: number, total: number) => void): Promise<SceneOverviewResult> {
		const result: SceneOverviewResult = { changed: [], unchanged: [], failed: [], stopped: false };
		const projectId = this.projectId, root = this.root;
		if (!projectId || !root) throw new Error('Choose an active project with a manuscript folder first.');
		const current = () => this.projectId === projectId && this.root === root;
		const documents = this.plugin.loreLinker.documents;
		const identities = new Map([...this.scenePaths()].map(path => [path, this.revisionIdentity(path)]));
		const book = this.plugin.revision.book(projectId);
		if (book.problem) throw new Error(book.problem);
		const exists = (candidate: string) => this.plugin.app.vault.getAbstractFileByPath(candidate) !== null;
		const marks: RevisionMark[] = [];
		for (const [index, entry] of entries.entries()) {
			if (!current()) { result.stopped = true; break; }
			progress?.(index, entries.length);
			const { path } = entry;
			const fail = (reason: string) => result.failed.push({ path, title: sceneOverviewTitle(path.split('/').pop()?.replace(/\.md$/iu, '') ?? path), reason });
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile) || !identities.has(path)) { fail('The scene is no longer in the manuscript.'); continue; }
			try {
				const snapshot = await documents.snapshot(file);
				const inspected = inspectSceneId(snapshot.content);
				if (inspected.kind === 'malformed') { fail(`Its scene ID needs repair in Properties first (${inspected.message ?? 'malformed'}).`); continue; }
				identities.set(path, { path, idState: inspected.kind, id: inspected.id ?? null });
				const resolved = resolveRevisionScenes([...identities.values()], book.record, exists).get(path)!;
				const refusal = revisionMarkRefusal(resolved);
				if (refusal) { fail(refusal); continue; }
				let id = inspected.id ?? null;
				if (!id) {
					id = newSceneId();
					const edit = buildSceneIdEdit(snapshot.content, id);
					if (edit) await documents.applyMetadata(snapshot, edit.content, () => current() && file.path === path);
					identities.set(path, { path, idState: 'valid', id });
				}
				marks.push({ sceneId: id, path, passIds: entry.passIds, fingerprint: documentFingerprint(snapshot.content), fresh: resolved.issue === 'elsewhere' });
				result.changed.push(path);
			} catch (error) { fail(errorText(error)); }
		}
		progress?.(entries.length, entries.length);
		if (!marks.length) return result;
		if (!current()) return { ...result, changed: [], stopped: true };
		await this.plugin.revision.mark(projectId, marks);
		return result;
	}

	/** Marks passes not reviewed for scenes with verified records (no note is read or written). */
	async resetRevisionMarks(entries: readonly { path: string; passIds: readonly string[] }[]): Promise<SceneOverviewResult> {
		const result: SceneOverviewResult = { changed: [], unchanged: [], failed: [], stopped: false };
		const projectId = this.projectId;
		if (!projectId || !this.root) throw new Error('Choose an active project with a manuscript folder first.');
		const resolved = this.revisionScenes([...this.scenePaths()]);
		const resets: { sceneId: string; passIds: string[] }[] = [];
		for (const entry of entries) {
			const scene = resolved.get(entry.path);
			const record = scene?.record;
			const passIds = record ? entry.passIds.filter(pass => pass in record.passes) : [];
			if (!scene?.id || !passIds.length) { result.unchanged.push(entry.path); continue; }
			resets.push({ sceneId: scene.id, passIds });
			result.changed.push(entry.path);
		}
		await this.plugin.revision.reset(projectId, resets);
		return result;
	}

	private fieldValues(path: string, field: SceneOverviewLoreField | null): readonly SceneOverviewValue[] {
		if (!field) return [];
		return this.loreValues(path, this.frontmatter(path)[field.property], undefined);
	}

	private frontmatter(path: string): Record<string, unknown> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		return file instanceof TFile ? this.plugin.app.metadataCache.getFileCache(file)?.frontmatter ?? {} : {};
	}

	private read(path: string): CachedValues {
		const frontmatter = this.frontmatter(path);
		const pov = this.loreValues(path, frontmatter[SCENE_FIELDS.pov], undefined)[0] ?? null;
		const lore = this.loreTypeFields().flatMap(field => this.loreValues(path, frontmatter[field.property], field.label));
		return {
			pov,
			characters: this.loreValues(path, frontmatter[SCENE_FIELDS.characters], undefined),
			locations: this.loreValues(path, frontmatter[SCENE_FIELDS.locations], undefined),
			lore,
			plotlineEntries: narrativeLensListValue(frontmatter[SCENE_FIELDS.plotlines]),
			goal: sceneWordGoal(frontmatter[SCENE_FIELDS.wordGoal]),
			summary: text(frontmatter[SCENE_FIELDS.summary]), aim: text(frontmatter[SCENE_FIELDS.goal]), conflict: text(frontmatter[SCENE_FIELDS.conflict]),
			outcome: text(frontmatter[SCENE_FIELDS.outcome]), tension: sceneTension(frontmatter[SCENE_FIELDS.tension]),
		};
	}

	/** Assignment entries as chips: resolved lore shows its title; an unresolved link shows its own text. Duplicates show once. */
	private loreValues(path: string, raw: unknown, detail: string | undefined): SceneOverviewValue[] {
		const values: SceneOverviewValue[] = [];
		const seen = new Set<string>();
		for (const entry of narrativeLensListValue(raw)) {
			const key = this.plugin.narrativeLens.resolveLore(entry, path);
			const id = key ?? `raw:${entry}`;
			if (seen.has(id)) continue;
			seen.add(id);
			values.push({ key, label: key ? this.loreTitle(key) : linkText(entry), ...(detail ? { detail } : {}) });
		}
		return values;
	}

	private plotlineValues(path: string, entries: readonly string[]): SceneOverviewValue[] {
		const values: SceneOverviewValue[] = [];
		const seen = new Set<string>();
		for (const entry of this.plugin.planning.sceneMembership(path, entries)) {
			const id = entry.status === 'member' ? entry.plotline.id : `raw:${entry.raw}`;
			if (seen.has(id)) continue;
			seen.add(id);
			values.push(entry.status === 'member' ? { key: entry.plotline.id, label: entry.plotline.name, color: entry.plotline.color }
				: { key: null, label: plotlineEntryLabel(entry.raw) });
		}
		return values;
	}
}

/** The link Plot writes for a chosen lore note. */
export function loreLink(path: string): string { return `[[${path}]]`; }

/** Readable text of an unresolved link entry: its alias, else its target's last segment. */
function linkText(raw: string): string {
	const inner = raw.trim().replace(/^!?\[\[/u, '').replace(/\]\]$/u, '');
	const [target = '', alias] = inner.split('|');
	return (alias?.trim() || target.split('#')[0]!.split('/').pop()?.replace(/\.md$/iu, '') || raw).trim();
}

/** The cached form of what `readSceneList` accepts: absent, or a list of strings. */
function strictList(value: unknown, property: string): string[] {
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw new Error(`${property} is not a list of links; edit it in Properties first.`);
	return value as string[];
}
