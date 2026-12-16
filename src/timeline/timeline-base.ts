import type { App } from 'obsidian';
import { baseNameTaken, baseRefused, createBaseIfAbsent, type BaseCreationResult } from '../shared/base-files';
import { configuredPathKey, TIMELINE_FOLDER_NAME, type EffectiveTimelineScope } from '../core/projects';
import { PLOTLINE_BASE_PROJECT_KEY, SERIES_BASE_KEY } from '../planning/storylines/planning-plotline-base';
import { ensureVaultFolder } from '../shared/safe-file-create';
import { CALENDAR_EVENT_PROPERTIES } from './calendar/calendar-model';

/** The project's Timeline Base, at the project folder root next to `Timeline/`, `Plotlines/` and `Threads/`. */
export const PROJECT_TIMELINE_BASE_FILE = 'Timeline.base';
/** The Series-level Base, at the Series Planning root; it combines every member project's Timeline. */
export const SERIES_TIMELINE_BASE_FILE = 'Series timeline.base';
export const TIMELINE_EVENTS_FOLDER = 'Events';
/** Saga's registered project Timeline Bases view type (stable ID; the Base file names it). */
export const TIMELINE_VIEW = 'saga-timeline';
/** Saga's registered Series Timeline Bases view type (stable ID; the Series Base file names it). */
export const SERIES_TIMELINE_VIEW = 'saga-series-timeline';
/** Saga's registered Knowledge Bases view type, for both Timeline Bases (stable ID; the binding key decides the scope). */
export const KNOWLEDGE_TIMELINE_VIEW = 'saga-knowledge-timeline';
/** The Knowledge view entry's default name; an occupied name gets a number. */
export const KNOWLEDGE_TIMELINE_VIEW_NAME = 'Knowledge';
/** View config key binding a Series Base's Timeline view to its Series (by stable ID). */
export const SERIES_TIMELINE_BASE_KEY = SERIES_BASE_KEY;
/** Folder segment every Timeline event lives in: `<project folder>/Timeline/Events`. */
export const TIMELINE_EVENTS_SUFFIX = `${TIMELINE_FOLDER_NAME}/${TIMELINE_EVENTS_FOLDER}`;

const quoted = (value: string) => JSON.stringify(value);

/**
 * The Knowledge view entry, after the native table so the Timeline stays the Base's default view and the table its
 * fallback. Bound like the Timeline view: `sagaProject` in a project Base, `sagaSeries` in the Series Base.
 */
export function knowledgeViewLines(key: string, id: string, name = KNOWLEDGE_TIMELINE_VIEW_NAME, indent = '  '): string[] {
	return [`${indent}- type: ${KNOWLEDGE_TIMELINE_VIEW}`, `${indent}  name: ${quoted(name)}`, `${indent}  ${key}: ${quoted(id)}`];
}

/** The event properties, in dialog order, shown as native table columns. */
const EVENT_COLUMNS = ['file.name', 'Date', 'End date', 'Time', 'Characters', 'Location', 'Scene', 'Chapter', 'Group order'] as const;
/**
 * Raw custom calendar facts, added only to new Bases of an owner with custom calendars: the
 * native table then shows what a custom-dated note states. Obsidian sorts them as text, never chronologically.
 */
const CALENDAR_COLUMNS = [CALENDAR_EVENT_PROPERTIES.calendar, CALENDAR_EVENT_PROPERTIES.revision, CALENDAR_EVENT_PROPERTIES.date, CALENDAR_EVENT_PROPERTIES.endDate] as const;
const columns = (calendar: boolean): readonly string[] => calendar ? [...EVENT_COLUMNS, ...CALENDAR_COLUMNS] : EVENT_COLUMNS;

function sortBy(properties: readonly string[]): string[] {
	return ['    sort:', ...properties.flatMap(property => [`      - property: ${property}`, '        direction: ASC'])];
}

/** The project Base's folder clauses: `Timeline/Events` inside the Base's own folder (the project folder). */
const PROJECT_EVENTS_FILTERS = [
	`    - ${quoted('file.inFolder(this.file.folder)')}`,
	`    - ${quoted(`file.folder.endsWith(${quoted(`/${TIMELINE_EVENTS_SUFFIX}`)})`)}`,
] as const;

/**
 * Derived only: `Timeline/Events` below the Base's own folder, the project folder. Relative to the Base (not a
 * path or a name), so the filter stays valid when the project folder is renamed or moves between Planning roots.
 * With `customView`, Saga's Timeline view comes first (bound to the project by `sagaProject`, the key the
 * Planning Bases use); the native table stays as the fallback when Saga is disabled.
 */
export function buildProjectTimelineBase(projectId: string, customView = false, calendarColumns = false, knowledgeView = false): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.ext == "md"')}`,
		...PROJECT_EVENTS_FILTERS,
		'views:',
		...customView ? [`  - type: ${TIMELINE_VIEW}`, '    name: Timeline', `    ${PLOTLINE_BASE_PROJECT_KEY}: ${quoted(projectId)}`] : [],
		'  - type: table',
		'    name: Timeline',
		'    order:',
		...columns(calendarColumns).map(column => `      - ${column}`),
		...sortBy(['Date', 'Time', 'Group order', 'file.name']),
		...knowledgeView ? knowledgeViewLines(PLOTLINE_BASE_PROJECT_KEY, projectId) : [],
		'',
	].join('\n');
}

/**
 * Derived only: every `<project folder>/Timeline/Events` directly below the Base's own folder (the Series Planning
 * root), so members appear or disappear as their project folders move in or out. `file.folder` identifies the
 * project. At the vault root the folder clause is omitted because every path is inside the root. With `seriesId`,
 * Saga's Series Timeline view comes first (bound by `sagaSeries`); the native table stays as the fallback.
 */
export function buildSeriesTimelineBase(atVaultRoot: boolean, seriesId?: string, calendarColumns = false, knowledgeView = false): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.ext == "md"')}`,
		`    - ${quoted(`file.folder.endsWith(${quoted(`/${TIMELINE_EVENTS_SUFFIX}`)})`)}`,
		...atVaultRoot ? [] : [`    - ${quoted('file.inFolder(this.file.folder)')}`],
		'views:',
		...seriesId ? [`  - type: ${SERIES_TIMELINE_VIEW}`, '    name: Series timeline', `    ${SERIES_TIMELINE_BASE_KEY}: ${quoted(seriesId)}`] : [],
		'  - type: table',
		'    name: Series timeline',
		'    order:',
		'      - file.folder',
		...columns(calendarColumns).map(column => `      - ${column}`),
		...sortBy(['Date', 'Time', 'file.folder', 'Group order', 'file.name']),
		...knowledgeView && seriesId ? knowledgeViewLines(SERIES_TIMELINE_BASE_KEY, seriesId) : [],
		'',
	].join('\n');
}

/**
 * The retired project Base filtered on the `<id>/Timeline/Events` folder-name suffix, which no longer matches once
 * the folder is migrated to a clean name. Rewrites exactly that one generated clause (any other content, user edits
 * included, is kept); null when the Base has no such clause.
 */
export function migrateProjectTimelineBase(content: string, projectId: string): string | null {
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(eol);
	const legacy = `    - ${quoted(`file.folder.endsWith(${quoted(`${projectId}/${TIMELINE_EVENTS_SUFFIX}`)})`)}`;
	const index = lines.indexOf(legacy);
	if (index < 0 || lines.indexOf(legacy, index + 1) >= 0) return null;
	lines.splice(index, 1, ...PROJECT_EVENTS_FILTERS);
	return lines.join(eol);
}

/** Whether a direct child already occupies the Base's name (case-insensitive, any kind). */
export function timelineBaseTaken(childNames: readonly string[], fileName: string): boolean {
	return baseNameTaken(childNames, fileName);
}

export function seriesTimelineBasePath(planningRoot: string): string {
	return planningRoot === '/' ? SERIES_TIMELINE_BASE_FILE : `${configuredPathKey(planningRoot)}/${SERIES_TIMELINE_BASE_FILE}`;
}

/** Creates one Base unless its folder is gone or the name is taken; returns an error message or null. Never overwrites. */
async function ensureBase(app: App, folderPath: string, fileName: string, content: () => string): Promise<string | null> {
	const result = await createBaseIfAbsent(app, folderPath, fileName, content);
	return result.status === 'failed' ? result.message : null;
}

/**
 * The explicit "Create (Series) Timeline Base" commands: one Base now, without any event. A proposed project folder
 * is claimed and created like the first event does; the Series Planning root must already exist. Never overwrites.
 */
export async function createTimelineBaseOnRequest(app: App, scope: EffectiveTimelineScope, series: boolean,
	options: { customView: boolean; calendarColumns?: boolean; knowledgeView?: boolean; claimProjectFolder: () => Promise<string> }): Promise<BaseCreationResult> {
	const fileName = series ? SERIES_TIMELINE_BASE_FILE : PROJECT_TIMELINE_BASE_FILE;
	if (!scope.projectId) return baseRefused(fileName, 'select an active project first.');
	if (scope.status !== 'ready') return baseRefused(fileName, scope.message ?? 'the project has no usable Planning root.');
	if (series) {
		const root = scope.planningRoot;
		if (scope.source !== 'series' || !scope.seriesId || !root) return baseRefused(fileName, 'the active project is not in a Series.');
		const seriesId = options.customView ? scope.seriesId : undefined;
		return createBaseIfAbsent(app, root, fileName, () => buildSeriesTimelineBase(root === '/', seriesId, options.calendarColumns === true, options.knowledgeView === true));
	}
	const projectFolder = scope.projectFolder ? configuredPathKey(scope.projectFolder) : '';
	if (!projectFolder) return baseRefused(fileName, 'the project folder is unavailable.');
	try {
		if (scope.associated === false && configuredPathKey(await options.claimProjectFolder()).toLocaleLowerCase() !== projectFolder.toLocaleLowerCase())
			return baseRefused(fileName, 'the project folder changed during creation.');
		await ensureVaultFolder(app, projectFolder, 'the Timeline Base');
	} catch (error) {
		return { status: 'failed', message: `Could not create ${fileName}: ${error instanceof Error ? error.message : String(error)}` };
	}
	const projectId = scope.projectId;
	return createBaseIfAbsent(app, projectFolder, fileName, () => buildProjectTimelineBase(projectId, options.customView, options.calendarColumns === true,
		options.customView && options.knowledgeView === true));
}

/**
 * Lazily provisions `<project folder>/Timeline.base` and, for a Series member, `<Series Planning root>/Series
 * timeline.base`. Runs after an event was created; a failure is reported, never thrown, so it never undoes the event.
 */
export async function ensureTimelineBases(app: App, scope: EffectiveTimelineScope, customView = false, calendarColumns = false, knowledgeView = false): Promise<string[]> {
	const errors: string[] = [];
	if (scope.status !== 'ready' || !scope.projectId) return errors;
	if (scope.projectFolder) {
		const projectId = scope.projectId;
		const error = await ensureBase(app, scope.projectFolder, PROJECT_TIMELINE_BASE_FILE, () => buildProjectTimelineBase(projectId, customView, calendarColumns, customView && knowledgeView));
		if (error) errors.push(error);
	}
	if (scope.source === 'series' && scope.planningRoot) {
		const root = scope.planningRoot;
		const seriesId = customView && scope.seriesId ? scope.seriesId : undefined;
		const error = await ensureBase(app, root, SERIES_TIMELINE_BASE_FILE, () => buildSeriesTimelineBase(root === '/', seriesId, calendarColumns, knowledgeView));
		if (error) errors.push(error);
	}
	return errors;
}
