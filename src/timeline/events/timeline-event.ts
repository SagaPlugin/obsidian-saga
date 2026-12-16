import { normalizePath, TFile, TFolder, type App } from 'obsidian';
import {
	configuredPathContains,
	configuredPathKey,
	configuredRootParent,
	type EffectiveTimelineScope,
	type SagaProject,
} from '../../core/projects';
import { createFileViaTemporaryRename, ensureVaultFolder, validMarkdownTitle } from '../../shared/safe-file-create';
import { orderBinderPaths } from '../../binder/binder-selection';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { containsPath, operationalFolderPaths } from '../../snapshots/snapshot-paths';
import { ensureTimelineBases, TIMELINE_EVENTS_FOLDER } from '../timeline-base';
import { TIMELINE_CATEGORY_PROPERTY, validTimelineCategoryId, type TimelineCategory } from '../timeline-categories';
import type { WritingSelectionTarget } from '../../manuscript/editor/writing-selection';
import type { CalendarRef, CompiledCalendar } from '../calendar/calendar-model';
import { parseCalendarDateTokens } from '../calendar/calendar-arithmetic';
import { calendarFactBlock, calendarIdentity, calendarRangeIssue, normalizeCalendarTime } from '../calendar/calendar-event-facts';
import { parseTimelineDate, TIMELINE_END_DATE_PROPERTY } from '../timeline-view-model';

/** Add timeline event from a manuscript selection: the invoking note is the Event's Scene. */
export interface TimelineEventInvocation {
	readonly kind?: 'manuscript';
	readonly sourcePath: string;
	readonly sourceFile: TFile;
	readonly selection: string;
	readonly projectId: string;
	readonly timelineFolder: string;
	readonly selectionTarget: WritingSelectionTarget;
}

/**
 * **New event** from a Project or Series Timeline: always the active project's, with no invoking note or
 * selection. Scene is optional and chosen in the dialog; Chapter follows from it.
 */
export interface TimelineEntryInvocation {
	readonly kind: 'timeline';
	readonly projectId: string;
	readonly timelineFolder: string;
}

export type TimelineEventSource = TimelineEventInvocation | TimelineEntryInvocation;

export function isManuscriptInvocation(invocation: TimelineEventSource): invocation is TimelineEventInvocation {
	return invocation.kind !== 'timeline';
}

export interface TimelineEventValues {
	/** What happened; also the event-note filename. */
	title: string;
	date: string;
	/** A duration's End date (`YYYY-MM-DD`), or ''/absent for a moment; written as `End date`, always present and empty when unset. */
	endDate?: string;
	time: string;
	/** Same-Date/Time tie-breaker, persisted as `Group order` (labelled Event order in the dialog). */
	groupOrder: number | null;
	/** Timeline category ID, or ''; stored in `saga-timeline-category`. */
	category: string;
	/** Scene note path (the invoking note, or one chosen from a Timeline), or ''; written as a wikilink. Assembly writes it verbatim. */
	scene: string;
	chapter: number | null;
	/** Selected Character Lore note paths; written as wikilinks. Assembly writes the entries verbatim. */
	characters: string[];
	/** Selected Location Lore note path, or ''; written as a wikilink. Assembly writes it verbatim. */
	location: string;
	body: string;
	/**
	 * A custom calendar date instead of the native Date. Absent
	 * or null: the unchanged Standard path. `identity` pins the definition's arithmetic for publication checks.
	 */
	calendar?: { ref: CalendarRef; identity: string; tokens: string[]; endTokens?: string[] } | null;
}

export interface TimelineEventDialogState {
	title: string;
	date: string;
	time: string;
	groupOrder: string;
	/** Timeline category ID, or ''. */
	category: string;
	/** Scene note path (invoking or chosen), or ''. */
	scene: string;
	chapter: string;
	/** Lore note paths, in selection order. */
	characters: string[];
	/** Lore note path, or ''. */
	location: string;
	body: string;
	/** Which calendar the date is in (from the project's Settings): absent or 'standard' = native Date; '' = the project's custom calendar is unavailable; else `id@revision`. */
	calendarChoice?: string;
	/** The custom date as stored tokens (a prefix of the calendar's divisions; empty = undated). */
	calendarTokens?: string[];
	/** Optional End date: Standard `YYYY-MM-DD` text, or custom tokens on the same calendar. Empty = a moment. */
	endDate?: string;
	calendarEndTokens?: string[];
	/**
	 * The dialog's Duration checkbox: false ignores any End date entered (its row is hidden); true needs one. Absent
	 * (callers without the checkbox), an End date alone makes a duration. A duration has no Time.
	 */
	duration?: boolean;
}

export type TimelineWritingSurface = 'markdown' | 'manuscript-stack-view';

export function timelineEventDialogDefaults(selection: string,
	prefill: { scene?: string; chapter?: number | null } = {}): TimelineEventDialogState {
	return {
		title: '', date: '', time: '', groupOrder: '', category: '', scene: prefill.scene ?? '',
		chapter: prefill.chapter == null ? '' : String(prefill.chapter), characters: [], location: '', body: selection,
	};
}

export function validTimelineDate(value: string): boolean {
	if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
	const [year, month, day] = value.split('-').map(Number);
	const date = new Date(Date.UTC(year!, month! - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}

export function optionalTimelineNumber(value: string, label: string): number | null {
	if (!value.trim()) return null;
	const parsed = Number(value);
	if (!Number.isFinite(parsed)) throw new Error(`${label} must be a valid number.`);
	return parsed;
}

/**
 * Why a Standard Date and End date can't form a duration, or null when they can (or there is no End date). The end
 * may not begin before the start begins; an End date needs a Date.
 */
export function timelineDateRangeIssue(date: string, endDate: string): string | null {
	if (!endDate.trim()) return null;
	const start = parseTimelineDate(date.trim()), end = parseTimelineDate(endDate.trim());
	if (!start) return 'A duration needs a Date as well as an End date.';
	return end && end.start < start.start ? 'The End date begins before the Date.' : null;
}

/** A custom End date's tokens against the same calendar: readable, and not beginning before the date. */
function customRangeIssue(calendar: CompiledCalendar, tokens: readonly string[], endTokens: readonly string[]): string | null {
	if (!endTokens.length) return null;
	const end = parseCalendarDateTokens(calendar, endTokens);
	if (!end.ok) return `End date: ${end.issue.message}`;
	const start = parseCalendarDateTokens(calendar, tokens);
	return calendarRangeIssue(start.ok ? start.interval : null, end.interval);
}

const NEEDS_END = 'A duration needs an End date. Choose one, or clear Duration.';

export function timelineEventValues(state: TimelineEventDialogState, resolveCalendar?: (key: string) => CompiledCalendar | null): TimelineEventValues {
	if (!validMarkdownTitle(state.title)) throw new Error('Choose a valid title without path separators, reserved characters, or trailing dots.');
	const choice = state.calendarChoice;
	if (choice !== undefined && choice !== 'standard') {
		if (!choice) throw new Error('This project\'s calendar for new events is unavailable. Repair it in Settings before adding events.');
		const calendar = resolveCalendar?.(choice);
		if (!calendar) throw new Error('That calendar is no longer available. Reopen Add timeline event.');
		const tokens = [...state.calendarTokens ?? []], date = parseCalendarDateTokens(calendar, tokens);
		if (!date.ok) throw new Error(date.issue.message);
		const endTokens = state.duration === false ? [] : [...state.calendarEndTokens ?? []];
		if (state.duration && !endTokens.length) throw new Error(NEEDS_END);
		const range = customRangeIssue(calendar, tokens, endTokens);
		if (range) throw new Error(range);
		const standard = timelineEventValues({ ...state, calendarChoice: undefined, date: '', endDate: '', duration: undefined });
		return { ...standard, time: endTokens.length ? '' : normalizeCalendarTime(calendar, state.time),
			calendar: { ref: { ...calendar.ref }, identity: calendarIdentity(calendar), tokens, ...endTokens.length ? { endTokens } : {} } };
	}
	if (state.date.trim() && !validTimelineDate(state.date.trim())) {
		throw new Error('Date must be a valid date.');
	}
	const endDate = state.duration === false ? '' : state.endDate?.trim() ?? '';
	if (state.duration && !endDate) throw new Error(NEEDS_END);
	if (endDate && !validTimelineDate(endDate)) throw new Error('End date must be a valid date.');
	const range = timelineDateRangeIssue(state.date, endDate);
	if (range) throw new Error(range);
	if (state.category && !validTimelineCategoryId(state.category)) throw new Error('Choose a Timeline category from the list.');
	return {
		title: state.title,
		date: state.date.trim(),
		...endDate ? { endDate } : {},
		// A duration spans whole periods, so it has no Time.
		time: endDate ? '' : state.time,
		groupOrder: optionalTimelineNumber(state.groupOrder, 'Event order'),
		category: state.category,
		scene: state.scene,
		chapter: optionalTimelineNumber(state.chapter, 'Chapter'),
		characters: [...new Set(state.characters.filter(Boolean))],
		location: state.location,
		body: state.body,
	};
}

function yamlList(name: string, values: readonly string[]): string[] {
	return values.length ? [`${name}:`, ...values.map(value => `  - ${JSON.stringify(value)}`)] : [`${name}: []`];
}

/**
 * Date, End date, Time, Group order, category ID, Scene, Chapter, Characters, Location, then the body. Every
 * property is always written (empty when unset) so each event note carries the same schema; an empty End date is
 * a moment.
 */
export function assembleTimelineEvent(values: TimelineEventValues): string {
	if (!validMarkdownTitle(values.title)) throw new Error('Choose a valid event title.');
	if (values.date && !validTimelineDate(values.date)) throw new Error('Date must be a valid date.');
	const endDate = values.endDate ?? '';
	if (endDate && !validTimelineDate(endDate)) throw new Error('End date must be a valid date.');
	const range = timelineDateRangeIssue(values.date, endDate);
	if (range) throw new Error(range);
	if (values.category && !validTimelineCategoryId(values.category)) throw new Error('Choose a Timeline category from the list.');
	for (const [label, value] of [['Chapter', values.chapter], ['Event order', values.groupOrder]] as const) {
		if (value !== null && !Number.isFinite(value)) throw new Error(`${label} must be a valid number.`);
	}
	// A custom date never enters the native Date: the note holds one date authority.
	if (values.calendar && (values.date || endDate)) throw new Error('An event cannot have both a Date and a custom calendar date.');
	const yaml = [
		values.date ? `Date: ${values.date}` : 'Date:',
		endDate ? `${TIMELINE_END_DATE_PROPERTY}: ${endDate}` : `${TIMELINE_END_DATE_PROPERTY}:`,
		`Time: ${JSON.stringify(values.time)}`,
		values.groupOrder === null ? 'Group order:' : `Group order: ${values.groupOrder}`,
		...values.calendar ? calendarFactBlock(values.calendar) : [],
		`${TIMELINE_CATEGORY_PROPERTY}: ${JSON.stringify(values.category)}`,
		`Scene: ${JSON.stringify(values.scene)}`,
		values.chapter === null ? 'Chapter:' : `Chapter: ${values.chapter}`,
		...yamlList('Characters', values.characters),
		`Location: ${JSON.stringify(values.location)}`,
	];
	return `---\n${yaml.join('\n')}\n---\n${values.body}`;
}

/**
 * The manuscript's Markdown notes in manuscript (Binder) order, skipping the operational Snapshots/Trash
 * folders like the Binder. Bounded to the manuscript root; never a vault scan.
 */
export function manuscriptScenePaths(app: App, manuscriptRoot: string): string[] {
	const root = configuredPathKey(manuscriptRoot);
	const folder = root ? app.vault.getAbstractFileByPath(root) : app.vault.getRoot();
	if (!(folder instanceof TFolder)) return [];
	const operational = operationalFolderPaths(root);
	const paths: string[] = [];
	const visit = (current: TFolder) => {
		for (const child of current.children) {
			if (operational.some(path => containsPath(path, child.path))) continue;
			if (child instanceof TFile && child.extension === 'md') paths.push(child.path);
			else if (child instanceof TFolder) visit(child);
		}
	};
	visit(folder);
	return orderBinderPaths(paths);
}

/**
 * A manuscript Scene's Chapter number: its folder's 1-based position among the manuscript's active Chapter folders
 * (folders directly holding scenes, Planning's Folder ↔ Chapter rule, without cut ones) in manuscript order. A scene
 * directly in the manuscript root, outside it, or in a cut Chapter has no Chapter number.
 */
export function timelineChapterNumber(manuscriptRoot: string, scenePath: string, scenePaths: readonly string[]): number | null {
	const chapter = timelineChapterFolder(manuscriptRoot, scenePath);
	if (chapter === null) return null;
	const index = timelineChapterFolders(manuscriptRoot, scenePaths).indexOf(chapter);
	return index < 0 ? null : index + 1;
}

/** A scene's Chapter folder: its parent inside the manuscript root, or null directly in (or outside) the root. */
export function timelineChapterFolder(manuscriptRoot: string, scenePath: string): string | null {
	const root = configuredPathKey(manuscriptRoot);
	const parent = scenePath.includes('/') ? scenePath.slice(0, scenePath.lastIndexOf('/')) : '';
	return configuredPathContains(root, scenePath) && parent.toLocaleLowerCase() !== root.toLocaleLowerCase() ? parent : null;
}

/**
 * Scenes cut from the manuscript (manuscript content exclusion) do not make a folder a Chapter: a Chapter is
 * numbered only while it directly holds an active scene, so a cut Chapter has no number and the rest renumber.
 * The plugin installs its live predicate for its lifetime; without one nothing is cut.
 */
let chapterNumberingExcludes: (path: string) => boolean = () => false;
export function setChapterNumberingExclusion(predicate: ((path: string) => boolean) | null): void {
	chapterNumberingExcludes = predicate ?? (() => false);
}

/**
 * The manuscript's active Chapter folders in manuscript order; Chapter N is entry N − 1. `cut` overrides the
 * installed predicate: a plan numbers its result with the marks it will write, and `() => false` lists every folder
 * that directly holds a scene, for structure rather than numbering.
 */
export function timelineChapterFolders(manuscriptRoot: string, scenePaths: readonly string[], cut: (path: string) => boolean = chapterNumberingExcludes): string[] {
	return orderBinderPaths(scenePaths.flatMap(path => cut(path) ? [] : timelineChapterFolder(manuscriptRoot, path) ?? []));
}

function propertyKey(value: string): string {
	return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
}

/**
 * The vault-wide date properties Timeline events rely on: Date and a duration's End date. A function, not a module
 * constant: this module and the Timeline model import each other, so nothing imported may be read at load time.
 */
const timelineDateProperties = (): readonly string[] => ['Date', TIMELINE_END_DATE_PROPERTY];

function timelineDateType(content: string | null): { content: string | null; registered: boolean } {
	let document: Record<string, unknown>;
	if (content === null) document = {};
	else {
		try {
			const parsed: unknown = JSON.parse(content);
			if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error();
			document = parsed as Record<string, unknown>;
		} catch {
			throw new Error('Obsidian’s property-type registry is malformed. Set Date to the Date type in Properties before creating this event.');
		}
	}
	const storedTypes = document.types;
	if (storedTypes !== undefined && (!storedTypes || typeof storedTypes !== 'object' || Array.isArray(storedTypes))) {
		throw new Error('Obsidian’s property-type registry is malformed. Set Date to the Date type in Properties before creating this event.');
	}
	const types = { ...((storedTypes ?? {}) as Record<string, unknown>) };
	let missing = false;
	for (const property of timelineDateProperties()) {
		const existing = Object.entries(types).find(([name]) => propertyKey(name) === propertyKey(property));
		if (existing) {
			if (existing[1] !== 'date') throw new Error(`The ${property} property already uses another type. Change it to Date in Obsidian Properties before creating this event.`);
			continue;
		}
		types[property] = 'date';
		missing = true;
	}
	if (!missing) return { content: null, registered: true };
	return { content: `${JSON.stringify({ ...document, types }, null, 2)}\n`, registered: false };
}

/** Ensures empty Date and End date values retain Obsidian's vault-wide Date property type (one guarded write for both). */
export async function ensureTimelineDatePropertyType(app: App): Promise<void> {
	const configDir = app.vault.configDir;
	if (!configDir) throw new Error('Obsidian’s configuration folder is unavailable, so the Date property type cannot be retained safely.');
	const path = normalizePath(`${configDir}/types.json`);
	const read = async (): Promise<string | null> => await app.vault.adapter.exists(path) ? app.vault.adapter.read(path) : null;
	let current = await read();
	let update = timelineDateType(current);
	if (update.registered) return;
	const latest = await read();
	if (latest !== current) {
		current = latest;
		update = timelineDateType(current);
	}
	if (update.registered) return;
	await app.vault.adapter.write(path, update.content!);
	if (!timelineDateType(await read()).registered) throw new Error('Obsidian did not retain the Date and End date property types. Event creation was cancelled.');
}

export function eligibleTimelineEventSelection(selection: string, sourcePath: string, project: SagaProject | null,
	manuscriptRoot: string | null, scope: EffectiveTimelineScope): boolean {
	return !!selection.trim() && !!project && !!manuscriptRoot && configuredPathContains(manuscriptRoot, sourcePath)
		&& scope.status === 'ready' && !!scope.folder && scope.projectId === project.id;
}

/** A Timeline's New event can create for the active project only when its Timeline scope is ready. */
export function timelineEntryInvocation(project: SagaProject | null, scope: EffectiveTimelineScope): TimelineEntryInvocation | null {
	return project && scope.status === 'ready' && scope.folder && scope.projectId === project.id
		? { kind: 'timeline', projectId: project.id, timelineFolder: scope.folder } : null;
}

export function timelineWritingSurfaceAvailable(viewType: TimelineWritingSurface, file: TFile,
	activeNativeFile: TFile | null, hasActiveStack: boolean): boolean {
	return viewType === 'markdown' ? activeNativeFile === file : hasActiveStack;
}

export function timelineInvocationStillValid(invocation: TimelineEventSource, project: SagaProject | null,
	scope: EffectiveTimelineScope, manuscriptRoot: string | null, app: App): boolean {
	return project?.id === invocation.projectId && scope.status === 'ready' && scope.folder === invocation.timelineFolder
		&& scope.projectId === invocation.projectId && (!isManuscriptInvocation(invocation)
			|| !!manuscriptRoot && configuredPathContains(manuscriptRoot, invocation.sourcePath)
			&& app.vault.getAbstractFileByPath(invocation.sourcePath) === invocation.sourceFile);
}

/**
 * The Event's Scene and Chapter still agree with the manuscript: the invoking note (manuscript entry) or the chosen
 * active-manuscript Scene (Timeline entry, which may have none), with Chapter derived from it now.
 */
export function timelineEventSceneCurrent(app: App, invocation: TimelineEventSource, values: Pick<TimelineEventValues, 'scene' | 'chapter'>,
	manuscriptRoot: string | null): boolean {
	const invoked = isManuscriptInvocation(invocation);
	if (invoked && values.scene !== invocation.sourcePath) return false;
	if (!values.scene) return values.chapter === null;
	if (!manuscriptRoot) return false;
	const scenes = manuscriptScenePaths(app, manuscriptRoot);
	return (invoked || scenes.includes(values.scene)) && values.chapter === timelineChapterNumber(manuscriptRoot, values.scene, scenes);
}

/** A manuscript folder as the Binder shows it: relative to the root, order prefixes hidden, or 'Manuscript root'. */
export function manuscriptFolderLabel(manuscriptRoot: string, folderPath: string): string {
	const root = configuredPathKey(manuscriptRoot), folder = configuredPathKey(folderPath);
	const relative = folder.toLocaleLowerCase() === root.toLocaleLowerCase() ? '' : root ? folder.slice(root.length + 1) : folder;
	return relative ? relative.split('/').map(part => stripBinderOrderPrefix(part) || part).join(' / ') : 'Manuscript root';
}

/** A scene's place in the manuscript, for a picker's detail line: its folder as the Binder shows it. */
export function manuscriptSceneDetail(manuscriptRoot: string, scenePath: string): string {
	return manuscriptFolderLabel(manuscriptRoot, scenePath.includes('/') ? scenePath.slice(0, scenePath.lastIndexOf('/')) : '');
}

/** The active manuscript's folders (root first) in Binder order, skipping Snapshots/Trash like the Binder. */
export function manuscriptFolderPaths(app: App, manuscriptRoot: string): string[] {
	const root = configuredPathKey(manuscriptRoot);
	const folder = root ? app.vault.getAbstractFileByPath(root) : app.vault.getRoot();
	if (!(folder instanceof TFolder)) return [];
	const operational = operationalFolderPaths(root);
	const paths: string[] = [];
	const visit = (current: TFolder) => {
		for (const child of current.children) {
			if (!(child instanceof TFolder) || operational.some(path => containsPath(path, child.path))) continue;
			paths.push(child.path);
			visit(child);
		}
	};
	visit(folder);
	return [folder.path, ...orderBinderPaths(paths)];
}

function titleKey(value: string): string { return value.normalize('NFKC').toLocaleLowerCase(); }

/** Also used by exact journal recovery, which cannot invent another destination. */
export function validateTimelineEventPublication(app: App, path: string): void {
	const parent = app.vault.getAbstractFileByPath(path.slice(0, path.lastIndexOf('/')));
	const name = path.slice(path.lastIndexOf('/') + 1);
	if (!(parent instanceof TFolder) || !name.endsWith('.md') || !validMarkdownTitle(name.slice(0, -3))) throw new Error('The Event destination needs repair.');
	if (app.vault.getAbstractFileByPath(path) || parent.children.some(child => titleKey(child.name) === titleKey(name))) throw new Error('A timeline event with this filename appeared during creation.');
}

const ensureFolder = (app: App, path: string): Promise<TFolder> => ensureVaultFolder(app, path, 'Timeline events');

/**
 * `<project folder>/Timeline/Events`, provisioning the project folder and `Timeline` first when they do not
 * exist yet (the same lazy project folder Plotlines and Threads use). The Planning root itself must exist. A
 * project folder name that is only proposed is claimed (associated and created) first, never just created.
 */
async function eventsFolder(app: App, timelineFolder: string, scope: EffectiveTimelineScope, claim?: () => Promise<string>): Promise<TFolder> {
	const timeline = configuredPathKey(timelineFolder);
	const projectFolder = configuredRootParent(timeline);
	if (scope.associated === false) {
		if (!claim) throw new Error('The project folder is not associated yet. Reopen Add timeline event.');
		if (configuredPathKey(await claim()).toLocaleLowerCase() !== projectFolder.toLocaleLowerCase())
			throw new Error('The project folder changed during creation. Reopen Add timeline event.');
	}
	if (projectFolder) await ensureFolder(app, projectFolder);
	await ensureFolder(app, timeline);
	return ensureFolder(app, `${timeline}/${TIMELINE_EVENTS_FOLDER}`);
}

/**
 * A proper wikilink to a selected Lore note (or the event's Scene), relative to the event note; path-qualified
 * targets keep the note name visible.
 */
export function timelineLoreLink(app: App, notePath: string, eventPath: string, kind = 'Lore note'): string {
	const file = app.vault.getAbstractFileByPath(notePath);
	if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'md') throw new Error(`The selected ${kind} ${notePath} no longer exists.`);
	const target = app.metadataCache.fileToLinktext(file, eventPath, true);
	return target === file.basename ? `[[${target}]]` : `[[${target}|${file.basename}]]`;
}

export interface TimelineEventCreateOptions {
	/** Whether Obsidian can open Bases (1.9+); without it no Timeline Base is created. */
	bases?: boolean;
	/** Whether Saga's Timeline Bases view is registered; a new `Timeline.base` then opens in it. */
	timelineView?: boolean;
	/** Whether Saga's Knowledge Bases view registered; new Timeline Bases then add its entry after the table. */
	knowledgeView?: boolean;
	/** Whether a new Base adds the raw custom calendar columns (an owner with custom calendars). */
	calendarColumns?: boolean;
	/** Receives Base-creation failures; the event itself is already created and stays. */
	onBaseError?: (message: string) => void;
}

export type TimelineEventCurrent = () => { project: SagaProject | null; scope: EffectiveTimelineScope; manuscriptRoot: string | null; categories?: readonly TimelineCategory[];
	/** Associates and creates a proposed project folder (`scope.associated === false`); returns its path. */
	claimProjectFolder?: () => Promise<string>;
	eventAvailable?: (path: string, operationId?: string) => void;
	/** Resolves a calendar revision from current settings; required for a custom-dated Event. */
	resolveCalendar?: (ref: CalendarRef) => CompiledCalendar | null };
export interface PreparedTimelineEvent {
	path: string; content: string;
	validate(): void;
	publish(content?: string, temporaryPath?: string, guard?: () => boolean): Promise<TFile>;
}

/** One assembly/publication authority for ordinary and journaled Event creation. */
export async function prepareTimelineEvent(app: App, invocation: TimelineEventSource, values: TimelineEventValues,
	current: TimelineEventCurrent, operationId?: string): Promise<PreparedTimelineEvent> {
	const before = current();
	if (!timelineInvocationStillValid(invocation, before.project, before.scope, before.manuscriptRoot, app)) {
		throw new Error('The project, Timeline folder, or source note changed. Reopen Add timeline event.');
	}
	// A chosen Scene must be in the active manuscript, with its Chapter derived now (the manuscript entry keeps
	// its established invoking-note checks).
	const chosenScene = !isManuscriptInvocation(invocation);
	if (chosenScene && !timelineEventSceneCurrent(app, invocation, values, before.manuscriptRoot)) {
		throw new Error('The selected scene moved or is no longer in this manuscript. Choose it again.');
	}
	if (values.category && before.categories && !before.categories.some(category => category.id === values.category)) {
		throw new Error('The selected Timeline category no longer exists. Choose another.');
	}
	// The chosen calendar revision must still exist with the same arithmetic, now and right before publication.
	const calendarStillValid = (resolve: ReturnType<TimelineEventCurrent>) => {
		if (!values.calendar) return;
		const calendar = resolve.resolveCalendar?.(values.calendar.ref);
		if (!calendar || calendarIdentity(calendar) !== values.calendar.identity) throw new Error('The event\'s calendar changed. Reopen Add timeline event.');
		const date = parseCalendarDateTokens(calendar, values.calendar.tokens);
		if (!date.ok) throw new Error(date.issue.message);
		// The End date is checked exactly like the date, now and right before publication.
		const range = customRangeIssue(calendar, values.calendar.tokens, values.calendar.endTokens ?? []);
		if (range) throw new Error(range);
	};
	calendarStillValid(before);
	const plannedPath = `${configuredPathKey(invocation.timelineFolder)}/${TIMELINE_EVENTS_FOLDER}/${values.title}.md`;
	before.eventAvailable?.(plannedPath, operationId);
	const linkFor = (path: string) => timelineLoreLink(app, path, plannedPath);
	// Resolve every selected note before touching the vault, so a vanished note creates nothing.
	const content = assembleTimelineEvent({ ...values, scene: values.scene ? timelineLoreLink(app, values.scene, plannedPath, 'scene') : '',
		characters: values.characters.map(linkFor), location: values.location ? linkFor(values.location) : '' });
	const selected = [values.scene, ...values.characters, values.location].filter(Boolean).map(path => ({ path, file: app.vault.getAbstractFileByPath(path) }));
	const folder = await eventsFolder(app, invocation.timelineFolder, before.scope, before.claimProjectFolder);
	const destination = folder.path || '/';
	const finalPath = `${configuredPathKey(destination) ? `${configuredPathKey(destination)}/` : ''}${values.title}.md`;
	const filenameUsed = (): boolean => !!app.vault.getAbstractFileByPath(finalPath)
		|| folder.children.some(child => child instanceof TFile && child.extension.toLocaleLowerCase() === 'md'
			&& titleKey(child.basename) === titleKey(values.title));
	if (filenameUsed()) throw new Error('A timeline event with this filename already exists.');
	// A custom-dated Event leaves Date and End date empty, so it needs no native date type registration.
	if (!values.calendar) await ensureTimelineDatePropertyType(app);
	const validate = () => {
		const after = current();
		after.eventAvailable?.(finalPath, operationId);
		if (!timelineInvocationStillValid(invocation, after.project, after.scope, after.manuscriptRoot, app)
			|| app.vault.getAbstractFileByPath(destination) !== folder || selected.some(entry => app.vault.getAbstractFileByPath(entry.path) !== entry.file)) {
			throw new Error('The project, Timeline folder, source note, selected Lore, or Events folder changed during creation.');
		}
		if (chosenScene && !timelineEventSceneCurrent(app, invocation, values, after.manuscriptRoot)) throw new Error('The selected scene or its Chapter changed during creation.');
		if (values.category && after.categories && !after.categories.some(category => category.id === values.category)) throw new Error('The selected Timeline category no longer exists.');
		calendarStillValid(after);
		if (filenameUsed()) throw new Error('A timeline event with this filename appeared during creation.');
		validateTimelineEventPublication(app, finalPath);
	};
	validate();
	return { path: finalPath, content, validate, publish: (bytes = content, temporaryPath, guard) => createFileViaTemporaryRename(app, {
		destinationPath: destination,
		finalPath,
		content: bytes,
		pendingPrefix: 'saga_timeline_event_pending',
		journalPendingPath: temporaryPath, publicationGuard: guard,
		unavailableMessage: 'Obsidian did not expose the temporary timeline-event file. Creation was cancelled.',
		validateBeforeRename: validate,
	}) };
}

export async function provisionTimelineEventBases(app: App, current: TimelineEventCurrent, options: TimelineEventCreateOptions): Promise<void> {
	if (options.bases !== false) {
		// Base provisioning follows a successful event and never rolls it back.
		let errors: string[];
		try { errors = await ensureTimelineBases(app, current().scope, options.timelineView === true, options.calendarColumns === true,
			options.knowledgeView === true); }
		catch (error) { errors = [error instanceof Error ? error.message : String(error)]; }
		for (const error of errors) options.onBaseError?.(error);
	}
}

export async function createTimelineEvent(app: App, invocation: TimelineEventSource, values: TimelineEventValues,
	current: TimelineEventCurrent, options: TimelineEventCreateOptions = {}): Promise<TFile> {
	const prepared = await prepareTimelineEvent(app, invocation, values, current);
	const file = await prepared.publish();
	await provisionTimelineEventBases(app, current, options);
	return file;
}
