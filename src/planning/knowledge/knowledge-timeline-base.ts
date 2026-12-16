import { parseYaml, TFile, type App } from 'obsidian';
import { configuredPathKey, normalizeConfiguredRoot, projectAtPlanningFolder, type ProjectSettingsState } from '../../core/projects';
import { PLOTLINE_BASE_PROJECT_KEY } from '../storylines/planning-plotline-base';
import {
	KNOWLEDGE_TIMELINE_VIEW, KNOWLEDGE_TIMELINE_VIEW_NAME, PROJECT_TIMELINE_BASE_FILE, SERIES_TIMELINE_BASE_FILE, SERIES_TIMELINE_BASE_KEY, SERIES_TIMELINE_VIEW,
	TIMELINE_VIEW, knowledgeViewLines,
} from '../../timeline/timeline-base';
import { requireKnowledge } from './knowledge-model';

/** A Knowledge view's owner: the project or Series its entry names, or its Base file's own verified location. */
export interface KnowledgeTimelineBinding { kind: 'project' | 'series'; id: string; source: 'entry' | 'location' }
export type KnowledgeTimelineBindingResult =
	| { status: 'bound'; binding: KnowledgeTimelineBinding }
	| { status: 'missing'; kind: 'project' | 'series'; id: string }
	| { status: 'unbound'; reason: string };

export const knowledgeBindingKey = (kind: 'project' | 'series') => kind === 'series' ? SERIES_TIMELINE_BASE_KEY : PLOTLINE_BASE_PROJECT_KEY;

const folderOf = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '/';
const nameOf = (path: string) => path.slice(path.lastIndexOf('/') + 1).toLocaleLowerCase();
const sameFolder = (left: string, right: string) => configuredPathKey(left).toLocaleLowerCase() === configuredPathKey(right).toLocaleLowerCase();

/**
 * The binding of one Knowledge view entry. A stored `sagaProject` / `sagaSeries` wins; a manually added entry without
 * one is bound by its Base file only where that file is a project's `Timeline.base` or a Series' `Series timeline.base`
 * at its Planning root. Query rows and the active project never choose an owner.
 */
export function knowledgeTimelineBinding(stored: { project: unknown; series: unknown }, basePath: string | null,
	state: Pick<ProjectSettingsState, 'projects' | 'series'>): KnowledgeTimelineBindingResult {
	const project = typeof stored.project === 'string' && stored.project ? stored.project : null;
	const series = typeof stored.series === 'string' && stored.series ? stored.series : null;
	if (project && series) return { status: 'unbound', reason: 'This Knowledge view names both a project and a Series. Keep one of sagaProject or sagaSeries.' };
	if (series) return state.series.some(record => record.id === series) ? { status: 'bound', binding: { kind: 'series', id: series, source: 'entry' } }
		: { status: 'missing', kind: 'series', id: series };
	if (project) return state.projects.some(record => record.id === project) ? { status: 'bound', binding: { kind: 'project', id: project, source: 'entry' } }
		: { status: 'missing', kind: 'project', id: project };
	if (basePath) {
		const folder = folderOf(basePath), name = nameOf(basePath);
		if (name === PROJECT_TIMELINE_BASE_FILE.toLocaleLowerCase()) {
			const id = folder === '/' ? null : projectAtPlanningFolder(state, folder);
			if (id) return { status: 'bound', binding: { kind: 'project', id, source: 'location' } };
		}
		if (name === SERIES_TIMELINE_BASE_FILE.toLocaleLowerCase()) {
			const matches = state.series.filter(record => { const root = normalizeConfiguredRoot(record.planningRoot); return !!root && sameFolder(root, folder); });
			if (matches.length === 1) return { status: 'bound', binding: { kind: 'series', id: matches[0]!.id, source: 'location' } };
		}
	}
	return { status: 'unbound', reason: 'This Knowledge view is not bound to a Saga project or Series.' };
}

export type KnowledgeEntryPlan =
	| { status: 'exists'; name: string }
	| { status: 'insert'; name: string; content: string }
	| { status: 'refused'; reason: string };

type ViewRecord = Record<string, unknown>;
function views(content: string): { document: Record<string, unknown>; list: ViewRecord[] } | null {
	let document: unknown;
	try { document = parseYaml(content); } catch { return null; }
	if (!document || typeof document !== 'object' || Array.isArray(document)) return null;
	const list = (document as Record<string, unknown>).views;
	if (!Array.isArray(list) || !list.every(view => view && typeof view === 'object' && !Array.isArray(view))) return null;
	return { document: document as Record<string, unknown>, list: list as ViewRecord[] };
}

/**
 * Enabling Knowledge in an existing Timeline Base. An entry of the Knowledge type is reused: the one bound to this owner,
 * else a single unbound one. Otherwise one entry is appended to the `views` list, after every existing view, written
 * with that list's own indentation and line endings; nothing else in the file changes. A file whose structure cannot
 * be read safely (no single block `views:` list, flow style, an unparsable result) is refused rather than guessed.
 */
export function planKnowledgeViewEntry(content: string, kind: 'project' | 'series', id: string): KnowledgeEntryPlan {
	const key = knowledgeBindingKey(kind), parsed = views(content);
	if (!parsed) return { status: 'refused', reason: 'Its views list could not be read. Add the Knowledge view from the Base’s view menu instead.' };
	const ours = parsed.list.filter(view => view.type === KNOWLEDGE_TIMELINE_VIEW);
	const bound = ours.find(view => view[key] === id && typeof view.name === 'string');
	if (bound) return { status: 'exists', name: bound.name as string };
	const unbound = ours.filter(view => view[PLOTLINE_BASE_PROJECT_KEY] === undefined && view[SERIES_TIMELINE_BASE_KEY] === undefined && typeof view.name === 'string');
	if (unbound.length === 1) return { status: 'exists', name: unbound[0]!.name as string };
	if (ours.length) return { status: 'refused', reason: 'It already has Knowledge views for another owner or several unbound ones. Choose one from the Base’s view menu.' };
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const lines = content.split(eol);
	const heads = lines.flatMap((line, index) => /^views:\s*(?:#.*)?$/u.test(line) ? [index] : []);
	if (heads.length !== 1) return { status: 'refused', reason: 'Its views list is not a single block list.' };
	const head = heads[0]!;
	let end = lines.length;
	for (let index = head + 1; index < lines.length; index++) if (/^[^\s#-]/u.test(lines[index]!)) { end = index; break; }
	const entry = lines.slice(head + 1, end).find(line => /^\s*- /u.test(line));
	if (!entry) return { status: 'refused', reason: 'Its views list has no entries to follow.' };
	const indent = /^(\s*)- /u.exec(entry)![1]!;
	let last = end - 1;
	while (last > head && (!lines[last]!.trim() || /^#/u.test(lines[last]!))) last--;
	const names = new Set(parsed.list.flatMap(view => typeof view.name === 'string' ? [view.name.toLocaleLowerCase()] : []));
	let name = KNOWLEDGE_TIMELINE_VIEW_NAME;
	for (let n = 2; names.has(name.toLocaleLowerCase()); n++) name = `${KNOWLEDGE_TIMELINE_VIEW_NAME} ${n}`;
	const next = [...lines.slice(0, last + 1), ...knowledgeViewLines(key, id, name, indent), ...lines.slice(last + 1)].join(eol);
	const check = views(next);
	const added = check?.list[check.list.length - 1];
	const unchanged = (left: unknown, right: unknown) => JSON.stringify(left) === JSON.stringify(right);
	if (!check || check.list.length !== parsed.list.length + 1 || added?.type !== KNOWLEDGE_TIMELINE_VIEW || added.name !== name || added[key] !== id
		|| !unchanged(check.list.slice(0, -1), parsed.list) || !unchanged({ ...check.document, views: null }, { ...parsed.document, views: null }))
		return { status: 'refused', reason: 'The Knowledge view could not be added without changing other content.' };
	return { status: 'insert', name, content: next };
}

/** The name of a Base's own Timeline view entry (project or Series), for switching back from Knowledge; null without one. */
export function timelineViewName(content: string): string | null {
	const view = views(content)?.list.find(entry => (entry.type === TIMELINE_VIEW || entry.type === SERIES_TIMELINE_VIEW) && typeof entry.name === 'string');
	return view ? view.name as string : null;
}

/**
 * The explicit enablement edit: reads the Base, plans the entry and writes it only if the file still holds exactly the
 * reviewed bytes. Returns the entry's view name; an existing entry is reused without writing.
 */
export async function enableKnowledgeTimelineView(app: App, file: TFile, kind: 'project' | 'series', id: string, current: () => boolean): Promise<string> {
	const before = await app.vault.read(file);
	const plan = planKnowledgeViewEntry(before, kind, id);
	if (plan.status === 'refused') throw new Error(`Could not add a Knowledge view to ${file.path}: ${plan.reason}`);
	if (plan.status === 'exists') return plan.name;
	requireKnowledge(current(), 'The active project changed. Show the item on the Timeline again.');
	await app.vault.process(file, data => {
		requireKnowledge(data === before && current(), `${file.path} changed before the Knowledge view was added. Try again.`);
		return plan.content;
	});
	return plan.name;
}

/** Whether a vault entry is a Base file (the enablement and handoff never touch anything else). */
export function isBaseFile(entry: unknown): entry is TFile {
	return entry instanceof TFile && entry.extension.toLocaleLowerCase() === 'base';
}
