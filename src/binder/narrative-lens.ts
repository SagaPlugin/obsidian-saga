/**
 * Narrative lenses: a temporary, project-scoped filter over the Binder and the stacked manuscript.
 * Pure rules only: conditions, scene matching, Binder row visibility and path migration. The
 * controller (`narrative-lens-controller.ts`) gathers the facts from existing Saga data; nothing
 * here reads or writes the vault.
 */

export type NarrativeLensMatch = 'all' | 'any';
/** Which lore relationship a Lore note condition accepts: explicit assignment, resolved mention, or either. */
export type NarrativeLensLoreMatch = 'either' | 'assigned' | 'mentioned';

/** Conditions on a Chapter itself, offered only by the Chapter overview's filter. They never match a scene. */
export type NarrativeLensChapterCondition =
	| { kind: 'endingType'; id: string }
	| { kind: 'tone'; id: string }
	/** `id` names the beat, not its card: "<structure>/<beat>", so a preset works in every book of a Series. */
	| { kind: 'plotPoint'; id: string };

/**
 * Conditions on a Timeline event itself, offered only by the Timelines' filter. They never match a scene. `id` is the
 * Timeline's reference key: the resolved note path, or `text:<name>` for a name without a note. A storyline condition
 * names a Plotline or Thread of the event's Scene as the Timeline reads it (no Canvas, unlike the lens's `thread`), or
 * none of them: a project's by its local ID, a Series' by its Series storyline key, which only that Timeline knows. They
 * are kinds of their own, so a preset is offered only where its ID means something. A date range keeps its
 * bounds as date tokens on the calendar they were written in (null: Standard, one `YYYY[-MM[-DD]]` token); an empty bound
 * leaves that side open. `timeline/timeline-date-range.ts` reads it.
 */
export type NarrativeLensEventCondition =
	| { kind: 'character'; id: string }
	| { kind: 'location'; id: string }
	| { kind: 'eventPlotline'; id: string }
	| { kind: 'eventThread'; id: string }
	| { kind: 'seriesPlotline'; id: string }
	| { kind: 'seriesThread'; id: string }
	| { kind: 'worldDate'; calendar: { id: string; revision: number } | null; from: readonly string[]; to: readonly string[] };

export type NarrativeLensCondition =
	| { kind: 'pov'; path: string }
	| { kind: 'lore'; path: string; match: NarrativeLensLoreMatch }
	| { kind: 'plotline'; id: string }
	| { kind: 'thread'; id: string }
	| { kind: 'promise'; id: string }
	| { kind: 'tension'; min: number; max: number }
	| { kind: 'status'; id: string }
	| NarrativeLensChapterCondition
	| NarrativeLensEventCondition;

export type NarrativeLensConditionKind = NarrativeLensCondition['kind'];

export interface NarrativeLensQuery {
	match: NarrativeLensMatch;
	conditions: readonly NarrativeLensCondition[];
}

/** One scene's existing Saga data, as the controller resolved it. */
export interface NarrativeLensSceneFacts {
	/** Resolved `saga-pov` note path. */
	pov: string | null;
	/** Lore paths explicitly assigned through Saga's assignment properties (POV included). */
	assigned: ReadonlySet<string>;
	/** Lore paths the scene links to outside the assignment properties (Plot's "mentioned" set). */
	mentioned: ReadonlySet<string>;
	/** Valid Plotline IDs the scene belongs to. */
	plotlines: readonly string[];
	/** Valid `saga-scene-tension` (1–10) or null when unset/invalid. */
	tension: number | null;
	/** Binder status IDs on the scene or one of its containing folders. */
	statuses: readonly string[];
}

/** Canvas-derived relationships: only explicit edges, nothing inferred. */
export interface NarrativeLensPlanningFacts {
	/** Thread ID → scenes directly connected to one of its Thread cards. */
	threadScenes: ReadonlyMap<string, ReadonlySet<string>>;
	/** Promise card ID → introducing scenes and the scenes its Payoff connects to. */
	promiseScenes: ReadonlyMap<string, ReadonlySet<string>>;
	/** Thread ID → Chapter folders one of its Thread cards is connected to. Chapters only; never a scene match. */
	threadFolders?: ReadonlyMap<string, ReadonlySet<string>>;
}

export const NARRATIVE_LENS_TENSION_MIN = 1;
export const NARRATIVE_LENS_TENSION_MAX = 10;

export const NARRATIVE_LENS_KINDS: readonly { kind: NarrativeLensConditionKind; label: string; icon: string }[] = [
	{ kind: 'pov', label: 'POV character', icon: 'user' },
	{ kind: 'lore', label: 'Lore note', icon: 'book-open' },
	{ kind: 'plotline', label: 'Plotline', icon: 'git-branch' },
	{ kind: 'thread', label: 'Thread', icon: 'route' },
	{ kind: 'promise', label: 'Promise/Payoff', icon: 'sparkles' },
	{ kind: 'tension', label: 'Tension', icon: 'activity' },
	{ kind: 'status', label: 'Binder status', icon: 'tag' },
];

/** The Chapter overview's conditions: the Chapter's own first, then those its scenes answer. */
export const CHAPTER_FILTER_KINDS: typeof NARRATIVE_LENS_KINDS = [
	{ kind: 'endingType', label: 'Ending type', icon: 'flag' },
	{ kind: 'tone', label: 'Emotional tone', icon: 'heart' },
	{ kind: 'plotPoint', label: 'Plot point', icon: 'circle-dot' },
	...NARRATIVE_LENS_KINDS,
];

const timelineKinds = (plotline: NarrativeLensConditionKind, thread: NarrativeLensConditionKind): typeof NARRATIVE_LENS_KINDS => [
	{ kind: 'character', label: 'Character', icon: 'user' },
	{ kind: 'location', label: 'Location', icon: 'map-pin' },
	{ kind: plotline, label: 'Plotline', icon: 'git-branch' },
	{ kind: thread, label: 'Thread', icon: 'route' },
	{ kind: 'worldDate', label: 'Date range', icon: 'calendar-days' },
];
/** The Timelines' conditions, on the events themselves; a Series Timeline's storylines are the Series'. */
export const TIMELINE_FILTER_KINDS = timelineKinds('eventPlotline', 'eventThread');
export const SERIES_TIMELINE_FILTER_KINDS = timelineKinds('seriesPlotline', 'seriesThread');

export const NARRATIVE_LENS_LORE_MATCHES: readonly { value: NarrativeLensLoreMatch; label: string }[] = [
	{ value: 'either', label: 'Assigned or mentioned' },
	{ value: 'assigned', label: 'Assigned' },
	{ value: 'mentioned', label: 'Mentioned' },
];

export function narrativeLensKind(kind: NarrativeLensConditionKind): { kind: NarrativeLensConditionKind; label: string; icon: string } {
	return [...CHAPTER_FILTER_KINDS, ...TIMELINE_FILTER_KINDS, ...SERIES_TIMELINE_FILTER_KINDS].find(entry => entry.kind === kind) ?? NARRATIVE_LENS_KINDS[0]!;
}

/** A new, still-empty condition of a kind (Tension starts on the full range). */
export function emptyNarrativeLensCondition(kind: NarrativeLensConditionKind): NarrativeLensCondition {
	switch (kind) {
		case 'pov': return { kind, path: '' };
		case 'lore': return { kind, path: '', match: 'either' };
		case 'tension': return { kind, min: NARRATIVE_LENS_TENSION_MIN, max: NARRATIVE_LENS_TENSION_MAX };
		case 'worldDate': return { kind, calendar: null, from: [], to: [] };
		default: return { kind, id: '' };
	}
}

/** Which of an event's storylines a condition names, or null for any other condition. */
export function narrativeLensEventStoryline(kind: NarrativeLensConditionKind): 'plotline' | 'thread' | null {
	return kind === 'eventPlotline' || kind === 'seriesPlotline' ? 'plotline' : kind === 'eventThread' || kind === 'seriesThread' ? 'thread' : null;
}

/** The name of an event condition's target once nothing offers it any more: its note's, the name as written, or only what it was. */
export function narrativeLensReferenceName(id: string, kind?: NarrativeLensConditionKind): string {
	const storyline = kind && narrativeLensEventStoryline(kind);
	if (storyline) return `Unavailable ${storyline}`;
	return id.startsWith('text:') ? id.slice(5) : id.slice(id.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
}

/** A condition is complete once it names its target; an incomplete one cannot be applied. */
export function narrativeLensConditionComplete(condition: NarrativeLensCondition): boolean {
	switch (condition.kind) {
		case 'pov': case 'lore': return condition.path.length > 0;
		case 'tension': return Number.isInteger(condition.min) && Number.isInteger(condition.max)
			&& condition.min >= NARRATIVE_LENS_TENSION_MIN && condition.max <= NARRATIVE_LENS_TENSION_MAX && condition.min <= condition.max;
		case 'worldDate': return condition.from.length + condition.to.length > 0;
		default: return condition.id.length > 0;
	}
}

/** Applicable: at least one condition, all of them complete. */
export function narrativeLensApplicable(query: NarrativeLensQuery): boolean {
	return query.conditions.length > 0 && query.conditions.every(narrativeLensConditionComplete);
}

/** Whether the Canvas must be read for this query (Thread or Promise/Payoff conditions). */
export function narrativeLensNeedsPlanning(query: NarrativeLensQuery): boolean {
	return query.conditions.some(condition => condition.kind === 'thread' || condition.kind === 'promise');
}

export function narrativeLensConditionMatches(condition: NarrativeLensCondition, path: string,
	facts: NarrativeLensSceneFacts, planning: NarrativeLensPlanningFacts | null): boolean {
	switch (condition.kind) {
		case 'pov': return facts.pov === condition.path;
		case 'lore': {
			const assigned = condition.match !== 'mentioned' && facts.assigned.has(condition.path);
			const mentioned = condition.match !== 'assigned' && facts.mentioned.has(condition.path);
			return assigned || mentioned;
		}
		case 'plotline': return facts.plotlines.includes(condition.id);
		case 'thread': return planning?.threadScenes.get(condition.id)?.has(path) ?? false;
		case 'promise': return planning?.promiseScenes.get(condition.id)?.has(path) ?? false;
		case 'tension': return facts.tension !== null && facts.tension >= condition.min && facts.tension <= condition.max;
		case 'status': return facts.statuses.includes(condition.id);
		default: return false;
	}
}

/** Match all (AND) or Match any (OR) over the complete conditions; no nesting. */
export function narrativeLensSceneMatches(query: NarrativeLensQuery, path: string,
	facts: NarrativeLensSceneFacts, planning: NarrativeLensPlanningFacts | null): boolean {
	const conditions = query.conditions.filter(narrativeLensConditionComplete);
	if (!conditions.length) return false;
	const test = (condition: NarrativeLensCondition) => narrativeLensConditionMatches(condition, path, facts, planning);
	return query.match === 'any' ? conditions.some(test) : conditions.every(test);
}

/** The matching scenes among `scenes`, keeping their order. */
export function narrativeLensMatches(query: NarrativeLensQuery, scenes: readonly string[],
	factsFor: (path: string) => NarrativeLensSceneFacts, planning: NarrativeLensPlanningFacts | null): string[] {
	if (!query.conditions.some(narrativeLensConditionComplete)) return [];
	return scenes.filter(path => narrativeLensSceneMatches(query, path, factsFor(path), planning));
}

const parentPath = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/**
 * Binder rows a lens leaves visible: every shown path that is a Binder row, plus each of its folders up to
 * the root. A folder without a shown path inside it is hidden, so empty folders disappear; the Act/Chapter
 * hierarchy of what remains is preserved. Paths outside the root are ignored.
 */
export function narrativeLensVisibleRows(rows: readonly { path: string }[], root: string, shown: Iterable<string>): Set<string> {
	const known = new Set(rows.map(row => row.path));
	const visible = new Set<string>();
	const inRoot = (path: string) => !root || path.startsWith(`${root}/`);
	for (const path of shown) {
		if (!path || !known.has(path) || !inRoot(path)) continue;
		let current = path;
		while (current && current !== root && !visible.has(current)) {
			visible.add(current);
			current = parentPath(current);
		}
	}
	return visible;
}

/** Number of scene rows among `paths` (the "N of M scenes" count reads only real Binder scenes). */
export function narrativeLensSceneCount(rows: readonly { path: string; isFolder: boolean }[], paths: ReadonlySet<string>): number {
	let count = 0;
	for (const row of rows) if (!row.isFolder && paths.has(row.path)) count++;
	return count;
}

/** Follows a vault rename: the path itself and everything under it move; returns the input when nothing moved. */
export function migrateNarrativeLensPaths(paths: ReadonlySet<string>, oldPath: string, newPath: string): ReadonlySet<string> {
	let changed = false;
	const next = new Set<string>();
	for (const path of paths) {
		if (path === oldPath || path.startsWith(`${oldPath}/`)) { next.add(`${newPath}${path.slice(oldPath.length)}`); changed = true; }
		else next.add(path);
	}
	return changed ? next : paths;
}

/** Drops a deleted path and everything under it; returns the input when nothing was removed. */
export function removeNarrativeLensPaths(paths: ReadonlySet<string>, removed: string): ReadonlySet<string> {
	const next = new Set([...paths].filter(path => path !== removed && !path.startsWith(`${removed}/`)));
	return next.size === paths.size ? paths : next;
}

/** Display text of a Tension range. */
export function narrativeLensTensionLabel(min: number, max: number): string {
	return min === max ? String(min) : `${min}–${max}`;
}

/** `[[target|alias]]` or `target#heading` → `target`, for frontmatter assignment values. */
export function narrativeLensLinkTarget(raw: string): string {
	const inner = raw.trim().replace(/^!?\[\[/u, '').replace(/\]\]$/u, '');
	return (inner.split('|')[0] ?? '').split('#')[0]!.trim();
}

/** A frontmatter value as a list of strings (a single string, a list, or nothing). */
export function narrativeLensListValue(value: unknown): string[] {
	if (typeof value === 'string') return value.trim() ? [value] : [];
	if (Array.isArray(value)) return value.filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
	return [];
}
