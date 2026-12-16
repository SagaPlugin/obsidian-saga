/**
 * Scene overview: pure rules for the on-demand table of the active manuscript. Hierarchy rows come from the
 * Binder cache (`folderCache`, already in numeric-aware full-path order); selection, filtering and the bulk
 * edit transforms are computed here without touching the vault. The data source
 * (`scene-overview-source.ts`) gathers each scene's values from existing Saga data and performs the writes
 * through the existing guarded scene-metadata and Binder-status paths.
 */

/** Columns of the Metadata, Planning and Narrative tabs. `goal` is the word goal; `aim` the scene's narrative Goal. The Manuscript (hierarchy) column is always shown; Revision shows one column per pass. */
export type SceneOverviewColumn = 'pov' | 'characters' | 'locations' | 'lore' | 'plotlines' | 'status'
	| 'summary' | 'aim' | 'conflict' | 'outcome' | 'tension'
	| 'plotPoints' | 'threads' | 'promises' | 'words' | 'goal';
/** Planning columns holding text, with the scene field each one edits. */
export const SCENE_OVERVIEW_TEXT_FIELDS = { summary: 'summary', aim: 'goal', conflict: 'conflict', outcome: 'outcome' } as const;
export type SceneOverviewTextColumn = keyof typeof SCENE_OVERVIEW_TEXT_FIELDS;
export function isSceneOverviewTextColumn(column: SceneOverviewColumn): column is SceneOverviewTextColumn { return column in SCENE_OVERVIEW_TEXT_FIELDS; }

/**
 * The overview's four tabs over one hierarchy, selection, search and filter state (Metadata, Planning, Narrative,
 * Revision; the owner kept the Metadata label rather than D13's rename).
 */
export type SceneOverviewTab = 'metadata' | 'planning' | 'narrative' | 'revision';

/** Metadata tab columns. */
export const SCENE_OVERVIEW_COLUMNS: readonly { key: SceneOverviewColumn; label: string; icon: string }[] = [
	{ key: 'pov', label: 'POV', icon: 'user' },
	{ key: 'characters', label: 'Characters', icon: 'users' },
	{ key: 'locations', label: 'Locations', icon: 'map-pin' },
	{ key: 'lore', label: 'Lore', icon: 'book-open' },
	{ key: 'plotlines', label: 'Plotlines', icon: 'git-branch' },
	{ key: 'status', label: 'Status', icon: 'tag' },
];

/** Planning tab columns: each scene's own planning fields, edited in place (Plot's Summary, Narrative fields and Tension). */
export const SCENE_OVERVIEW_PLANNING_COLUMNS: readonly { key: SceneOverviewColumn; label: string; icon: string }[] = [
	{ key: 'summary', label: 'Summary', icon: 'align-left' },
	{ key: 'aim', label: 'Goal', icon: 'crosshair' },
	{ key: 'conflict', label: 'Conflict', icon: 'swords' },
	{ key: 'outcome', label: 'Outcome', icon: 'flag' },
	{ key: 'tension', label: 'Tension', icon: 'activity' },
];

/** Narrative tab columns: read-only storyline values plus word counts and goals. */
export const SCENE_OVERVIEW_NARRATIVE_COLUMNS: readonly { key: SceneOverviewColumn; label: string; icon: string }[] = [
	{ key: 'plotPoints', label: 'Plot points', icon: 'circle-dot' },
	{ key: 'plotlines', label: 'Plotlines', icon: 'git-branch' },
	{ key: 'threads', label: 'Threads', icon: 'route' },
	{ key: 'promises', label: 'Promises/Payoffs', icon: 'sparkles' },
	{ key: 'words', label: 'Word count', icon: 'file-text' },
	{ key: 'goal', label: 'Word goal', icon: 'target' },
];

export const SCENE_OVERVIEW_TABS: readonly { key: SceneOverviewTab; label: string; icon: string }[] = [
	{ key: 'metadata', label: 'Metadata', icon: 'table-2' },
	{ key: 'planning', label: 'Planning', icon: 'layers' },
	{ key: 'narrative', label: 'Narrative', icon: 'waypoints' },
	{ key: 'revision', label: 'Revision', icon: 'list-checks' },
];

/** Value columns of a tab; Revision has none (its pass columns come from the pass definitions). */
export function sceneOverviewTabColumns(tab: SceneOverviewTab): readonly { key: SceneOverviewColumn; label: string; icon: string }[] {
	return tab === 'narrative' ? SCENE_OVERVIEW_NARRATIVE_COLUMNS : tab === 'planning' ? SCENE_OVERVIEW_PLANNING_COLUMNS : tab === 'revision' ? [] : SCENE_OVERVIEW_COLUMNS;
}

export function isSceneOverviewTab(value: unknown): value is SceneOverviewTab {
	return SCENE_OVERVIEW_TABS.some(tab => tab.key === value);
}

/** Revision tab leaf state: the pass columns hidden through Columns (new passes show by default). */
export function normalizeRevisionColumns(value: unknown): string[] {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return [];
	const hidden = (value as { hidden?: unknown }).hidden;
	return Array.isArray(hidden) ? [...new Set(hidden.filter((entry): entry is string => typeof entry === 'string' && entry.length > 0))] : [];
}

export function sceneOverviewColumn(key: SceneOverviewColumn): { key: SceneOverviewColumn; label: string; icon: string } {
	return [...SCENE_OVERVIEW_COLUMNS, ...SCENE_OVERVIEW_PLANNING_COLUMNS, ...SCENE_OVERVIEW_NARRATIVE_COLUMNS].find(column => column.key === key)
		?? SCENE_OVERVIEW_COLUMNS[0]!;
}

/** Columns the filter panel offers: Word count has no Missing/Includes meaning; Word goal offers Missing only. */
export function sceneOverviewFilterable(column: SceneOverviewColumn): boolean { return column !== 'words'; }

/**
 * Valid, de-duplicated column keys of a tab in display order; unknown entries are dropped. Null/invalid input
 * shows every column of the tab.
 */
export function normalizeSceneOverviewColumns(value: unknown, tab: SceneOverviewTab = 'metadata'): SceneOverviewColumn[] {
	const columns = sceneOverviewTabColumns(tab);
	if (!Array.isArray(value)) return columns.map(column => column.key);
	const wanted = new Set(value.filter((entry): entry is string => typeof entry === 'string'));
	return columns.filter(column => wanted.has(column.key)).map(column => column.key);
}

/** One displayed value: `key` is the resolved lore path / Plotline ID / status ID, or null when it doesn't resolve. */
export interface SceneOverviewValue {
	key: string | null;
	label: string;
	/** Plotline colour (dot) or status colour (icon). */
	color?: string | null;
	/** Status icon. */
	icon?: string;
	/** Lore type of an entry of the Lore column; Thread roles; Promise or Payoff. */
	detail?: string;
	/** Resolution indicator (Threads, Promises/Payoffs), as Plot shows it. */
	state?: { tone: 'resolved' | 'open' | 'attention'; label: string };
	/** Plot points: a scene's context supplied only by a connected Chapter, never a direct assignment. */
	inherited?: boolean;
	/** An explicit tooltip (a plot point a Chapter supplies names it). */
	title?: string;
}

export interface SceneOverviewSceneValues {
	pov: SceneOverviewValue | null;
	characters: readonly SceneOverviewValue[];
	locations: readonly SceneOverviewValue[];
	lore: readonly SceneOverviewValue[];
	plotlines: readonly SceneOverviewValue[];
	status: readonly SceneOverviewValue[];
	/** Planning texts; empty when unset. */
	summary?: string;
	aim?: string;
	conflict?: string;
	outcome?: string;
	/** Valid `saga-scene-tension` (1–10), else null. */
	tension?: number | null;
	/** Canvas-derived; empty until the Planning Canvas has been read. */
	plotPoints?: readonly SceneOverviewValue[];
	threads?: readonly SceneOverviewValue[];
	promises?: readonly SceneOverviewValue[];
	/** Valid `saga-scene-word-goal`, else null. */
	goal?: number | null;
	/** Body words, null until counted. */
	words?: number | null;
}

export function sceneOverviewColumnValues(values: SceneOverviewSceneValues, column: SceneOverviewColumn): readonly SceneOverviewValue[] {
	switch (column) {
		case 'pov': return values.pov ? [values.pov] : [];
		case 'goal': return values.goal ? [{ key: String(values.goal), label: values.goal.toLocaleString() }] : [];
		case 'words': return [];
		case 'summary': case 'aim': case 'conflict': case 'outcome': {
			const text = values[column]?.trim();
			return text ? [{ key: text, label: text }] : [];
		}
		case 'tension': return values.tension ? [{ key: String(values.tension), label: String(values.tension) }] : [];
		case 'plotPoints': return values.plotPoints ?? [];
		case 'threads': return values.threads ?? [];
		case 'promises': return values.promises ?? [];
		default: return values[column];
	}
}

export interface SceneOverviewNode {
	path: string;
	/** Display title (Binder order prefix and `.md` removed, as the Binder shows it). */
	title: string;
	isFolder: boolean;
	/** 0 for the root's direct children. */
	depth: number;
	/** Containing folder path; the manuscript root for top-level rows. */
	parent: string;
}

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));

/** Binder display title: the order prefix (`01_`) is dropped, as in the Binder rows. */
export function sceneOverviewTitle(name: string): string {
	return name.replace(/^\d+_+/u, '');
}

/**
 * The manuscript hierarchy as table rows, in the Binder cache's order (full-path, numeric-aware). Only rows
 * inside `root` are kept; depth and parent are derived from the path.
 */
export function sceneOverviewTree(nodes: readonly { path: string; title: string; isFolder: boolean }[], root: string): SceneOverviewNode[] {
	const prefix = root ? `${root}/` : '';
	const rows: SceneOverviewNode[] = [];
	for (const node of nodes) {
		if (prefix && !node.path.startsWith(prefix)) continue;
		const relative = node.path.slice(prefix.length);
		if (!relative) continue;
		rows.push({ path: node.path, title: sceneOverviewTitle(node.title), isFolder: node.isFolder,
			depth: relative.split('/').length - 1, parent: parentOf(node.path) });
	}
	return rows;
}

/** Scene paths under a folder (any depth), in table order; `shown` restricts them to the current search/filter result. */
export function sceneOverviewDescendants(tree: readonly SceneOverviewNode[], folder: string, shown: ReadonlySet<string> | null = null): string[] {
	const prefix = `${folder}/`;
	return tree.filter(row => !row.isFolder && row.path.startsWith(prefix) && (!shown || shown.has(row.path))).map(row => row.path);
}

/**
 * Rows on screen: a row is hidden when an ancestor folder is collapsed or (with a search/filter) when it is not
 * in `shown`. Collapsing never changes what is selected.
 */
export function sceneOverviewVisibleRows(tree: readonly SceneOverviewNode[], collapsed: ReadonlySet<string>,
	shown: ReadonlySet<string> | null): SceneOverviewNode[] {
	const visible: SceneOverviewNode[] = [];
	let hiddenUnder: string | null = null;
	for (const row of tree) {
		if (hiddenUnder !== null && row.path.startsWith(`${hiddenUnder}/`)) continue;
		hiddenUnder = null;
		if (shown && !shown.has(row.path)) continue;
		visible.push(row);
		if (row.isFolder && collapsed.has(row.path)) hiddenUnder = row.path;
	}
	return visible;
}

// ---------------------------------------------------------------------------------------------------------------
// Search and filters

export type SceneOverviewFilterMode = 'missing' | 'includes';

/** One column filter. `includes` needs a value key (lore path, Plotline ID or status ID). */
export interface SceneOverviewFilter { column: SceneOverviewColumn; mode: SceneOverviewFilterMode; value: string }

export function sceneOverviewFilterComplete(filter: SceneOverviewFilter): boolean {
	return filter.mode === 'missing' || filter.value.length > 0;
}

/** A scene matches when every complete filter does (AND). `missing` means no value at all in that column. */
export function sceneOverviewFiltersMatch(values: SceneOverviewSceneValues, filters: readonly SceneOverviewFilter[]): boolean {
	return filters.every(filter => {
		if (!sceneOverviewFilterComplete(filter)) return true;
		const entries = sceneOverviewColumnValues(values, filter.column);
		return filter.mode === 'missing' ? entries.length === 0 : entries.some(entry => entry.key === filter.value);
	});
}

const searchKey = (text: string): string => text.toLocaleLowerCase().normalize('NFKC');

/** Search text matches the scene title or any shown value label. */
export function sceneOverviewSearchMatches(title: string, values: SceneOverviewSceneValues, query: string,
	columns: readonly SceneOverviewColumn[]): boolean {
	const needle = searchKey(query.trim());
	if (!needle) return true;
	if (searchKey(title).includes(needle)) return true;
	return columns.some(column => sceneOverviewColumnValues(values, column).some(entry => searchKey(entry.label).includes(needle)));
}

/**
 * Rows a search/filter leaves visible, or null when none is active (everything shows). A matching scene shows
 * with its folders; a folder whose title matches the search shows with every descendant scene that passes the
 * filters. Folders without a shown scene disappear, keeping the hierarchy of what remains. `allowed` is the
 * condition filter's result (the narrative lens's rules), combined with the rest by AND; null means no conditions.
 */
export function sceneOverviewShownRows(tree: readonly SceneOverviewNode[], valuesFor: (path: string) => SceneOverviewSceneValues,
	query: string, filters: readonly SceneOverviewFilter[], columns: readonly SceneOverviewColumn[],
	allowed: ReadonlySet<string> | null = null): Set<string> | null {
	const active = filters.filter(sceneOverviewFilterComplete);
	const needle = query.trim();
	if (!needle && !active.length && !allowed) return null;
	const matchedFolders = needle ? tree.filter(row => row.isFolder && searchKey(row.title).includes(searchKey(needle))).map(row => `${row.path}/`) : [];
	const folders = new Set(tree.filter(row => row.isFolder).map(row => row.path));
	const shown = new Set<string>();
	for (const row of tree) {
		if (row.isFolder || (allowed && !allowed.has(row.path))) continue;
		const values = valuesFor(row.path);
		if (!sceneOverviewFiltersMatch(values, active)) continue;
		const inMatchedFolder = matchedFolders.some(prefix => row.path.startsWith(prefix));
		if (!inMatchedFolder && !sceneOverviewSearchMatches(row.title, values, needle, columns)) continue;
		shown.add(row.path);
		// Every ancestor folder that is a table row (the manuscript root itself is not one).
		for (let folder = row.parent; folders.has(folder) && !shown.has(folder); folder = parentOf(folder)) shown.add(folder);
	}
	return shown;
}

// ---------------------------------------------------------------------------------------------------------------
// Selection

export type SceneOverviewSelectMode = 'replace' | 'toggle' | 'range' | 'toggle-range';

export interface SceneOverviewSelection { selected: ReadonlySet<string>; anchor: string | null }

/** Scenes a row stands for: itself, or a folder's descendant scenes (collapsed or not) that the search/filter shows. */
export function sceneOverviewRowScenes(tree: readonly SceneOverviewNode[], row: SceneOverviewNode, shown: ReadonlySet<string> | null): string[] {
	return row.isFolder ? sceneOverviewDescendants(tree, row.path, shown) : [row.path];
}

/**
 * Standard multiselection over scene paths: click replaces, Ctrl/Cmd toggles, Shift selects the visible rows from
 * the anchor (Ctrl/Cmd+Shift adds them). A folder row stands for all its shown descendant scenes, including those
 * in collapsed folders; toggling a folder removes them when all are selected, otherwise adds them.
 */
export function sceneOverviewSelect(tree: readonly SceneOverviewNode[], visible: readonly SceneOverviewNode[], shown: ReadonlySet<string> | null,
	state: SceneOverviewSelection, target: string, mode: SceneOverviewSelectMode): SceneOverviewSelection {
	const row = tree.find(candidate => candidate.path === target);
	if (!row) return state;
	const scenes = sceneOverviewRowScenes(tree, row, shown);
	if (mode === 'replace') return { selected: new Set(scenes), anchor: target };
	if (mode === 'toggle') {
		const next = new Set(state.selected);
		const all = scenes.length > 0 && scenes.every(path => next.has(path));
		for (const path of scenes) { if (all) next.delete(path); else next.add(path); }
		return { selected: next, anchor: target };
	}
	const from = state.anchor ? visible.findIndex(candidate => candidate.path === state.anchor) : -1;
	const to = visible.findIndex(candidate => candidate.path === target);
	if (from < 0 || to < 0) return sceneOverviewSelect(tree, visible, shown, state, target, mode === 'range' ? 'replace' : 'toggle');
	const range = visible.slice(Math.min(from, to), Math.max(from, to) + 1).flatMap(entry => sceneOverviewRowScenes(tree, entry, shown));
	const next = mode === 'toggle-range' ? new Set(state.selected) : new Set<string>();
	for (const path of range) next.add(path);
	// The anchor stays put, so consecutive Shift-clicks resize the same range.
	return { selected: next, anchor: state.anchor };
}

/** Checkbox state of a row: a folder is mixed when only some of its (shown) descendant scenes are selected. */
export function sceneOverviewCheckState(tree: readonly SceneOverviewNode[], row: SceneOverviewNode, shown: ReadonlySet<string> | null,
	selected: ReadonlySet<string>): 'none' | 'some' | 'all' {
	const scenes = sceneOverviewRowScenes(tree, row, shown);
	if (!scenes.length) return 'none';
	let count = 0;
	for (const path of scenes) if (selected.has(path)) count++;
	return count === 0 ? 'none' : count === scenes.length ? 'all' : 'some';
}

/** Selection after a rename: the path itself and everything under it move. Returns the input when nothing moved. */
export function migrateSceneOverviewPaths(paths: ReadonlySet<string>, oldPath: string, newPath: string): ReadonlySet<string> {
	let changed = false;
	const next = new Set<string>();
	for (const path of paths) {
		if (path === oldPath || path.startsWith(`${oldPath}/`)) { next.add(`${newPath}${path.slice(oldPath.length)}`); changed = true; }
		else next.add(path);
	}
	return changed ? next : paths;
}

/** Keeps only paths that still are scene rows. Returns the input when nothing was dropped. */
export function retainSceneOverviewPaths(paths: ReadonlySet<string>, scenes: ReadonlySet<string>): ReadonlySet<string> {
	for (const path of paths) if (!scenes.has(path)) return new Set([...paths].filter(entry => scenes.has(entry)));
	return paths;
}

/**
 * The selection a search or filter leaves (D-06): only the checked scenes it shows, collapsed or scrolled away
 * included. Nothing remembers the dropped checks, so widening or clearing the filter later never restores them. A null
 * `shown` (no search or filter) keeps everything. Returns the input when nothing was dropped.
 */
export function sceneOverviewShownSelection(selection: SceneOverviewSelection, shown: ReadonlySet<string> | null): SceneOverviewSelection {
	if (!shown) return selection;
	const selected = retainSceneOverviewPaths(selection.selected, shown);
	const anchor = selection.anchor && shown.has(selection.anchor) ? selection.anchor : null;
	return selected === selection.selected && anchor === selection.anchor ? selection : { selected, anchor };
}

// ---------------------------------------------------------------------------------------------------------------
// Bulk edit transforms. Each returns the new value, or null when the scene would not change.

export type SceneOverviewListMode = 'add' | 'remove' | 'replace';
export type SceneOverviewPovMode = 'fill' | 'set' | 'clear';
export type SceneOverviewStatusMode = 'apply' | 'remove';

/**
 * Edits one list property (assignments or Plotlines). `keyOf` resolves an entry to its identity (lore path or
 * Plotline ID), or null when it does not resolve. Add appends a link for each target not already present;
 * Remove drops every entry resolving to a target; Replace keeps exactly the targets among the resolved entries
 * (existing entries keep their text) and appends the rest. Unresolved entries are never removed: they are
 * not assignments this edit can identify, and Plot offers them for repair.
 */
export function sceneOverviewListEdit(mode: SceneOverviewListMode, entries: readonly string[], keyOf: (entry: string, index: number) => string | null,
	targets: readonly string[], linkFor: (target: string) => string): string[] | null {
	const wanted = [...new Set(targets.filter(Boolean))];
	const keys = entries.map((entry, index) => keyOf(entry, index));
	let next: string[];
	if (mode === 'remove') {
		const removed = new Set(wanted);
		next = entries.filter((_, index) => { const key = keys[index]; return key === null || key === undefined || !removed.has(key); });
	} else if (mode === 'add') {
		const present = new Set(keys.filter((key): key is string => key !== null));
		next = [...entries, ...wanted.filter(target => !present.has(target)).map(linkFor)];
	} else {
		const keep = new Set(wanted), kept = new Set<string>();
		next = entries.filter((_, index) => {
			const key = keys[index];
			if (key === null || key === undefined) return true;
			if (!keep.has(key) || kept.has(key)) return false;
			kept.add(key);
			return true;
		});
		next.push(...wanted.filter(target => !kept.has(target)).map(linkFor));
	}
	return next.length === entries.length && next.every((entry, index) => entry === entries[index]) ? null : next;
}

/**
 * POV is a single link. Fill sets it only where it is empty (an unresolved value is not empty and is kept);
 * Set replaces any other value; Clear empties it, as Plot's clear does.
 */
export function sceneOverviewPovEdit(mode: SceneOverviewPovMode, current: string, currentKey: string | null,
	target: string, link: string): string | null {
	const empty = current.trim() === '';
	if (mode === 'clear') return empty ? null : '';
	if (!target) return null;
	if (mode === 'fill') return empty ? link : null;
	return currentKey === target && !empty ? null : link;
}

/** Applies or removes Binder statuses on one item, keeping other statuses and their order. */
export function sceneOverviewStatusEdit(mode: SceneOverviewStatusMode, current: readonly string[], ids: readonly string[]): string[] | null {
	const wanted = [...new Set(ids.filter(Boolean))];
	const next = mode === 'apply' ? [...current, ...wanted.filter(id => !current.includes(id))] : current.filter(id => !wanted.includes(id));
	return next.length === current.length && next.every((id, index) => id === current[index]) ? null : next;
}

// ---------------------------------------------------------------------------------------------------------------
// Word counts and goals

export interface SceneOverviewWordSummary {
	/** Body words of every scene, or null while any of them is uncounted. */
	words: number | null;
	/** Sum of the goals that exist; null when no scene has one (no target is invented). */
	goal: number | null;
	/** Words of the scenes that have a goal (what a folder's progress compares), null while uncounted. */
	goalWords: number | null;
	/** Scenes with a goal, and all scenes. */
	goaled: number;
	scenes: number;
}

/**
 * A scene's or a folder's word summary. A folder adds its descendant scenes' counts and the goals that exist;
 * its progress compares only the scenes that have goals with those goals, so scenes without one never get a target.
 */
export function sceneOverviewWordSummary(scenes: readonly string[], wordsFor: (path: string) => number | null | undefined,
	goalFor: (path: string) => number | null | undefined): SceneOverviewWordSummary {
	let words: number | null = 0, goal = 0, goalWords: number | null = 0, goaled = 0;
	for (const path of scenes) {
		const count = wordsFor(path), target = goalFor(path);
		if (count === null || count === undefined) words = null;
		else if (words !== null) words += count;
		if (!target) continue;
		goaled++;
		goal += target;
		if (count === null || count === undefined) goalWords = null;
		else if (goalWords !== null) goalWords += count;
	}
	return { words, goal: goaled ? goal : null, goalWords: goaled ? goalWords : null, goaled, scenes: scenes.length };
}

/** Progress toward a goal: the bar fills up to 100%, `over` marks a count past the target, the percentage is not capped. */
export function sceneOverviewProgress(words: number | null, goal: number | null): { percent: number; fill: number; over: boolean } | null {
	if (words === null || !goal) return null;
	return { percent: Math.round(words / goal * 100), fill: Math.min(100, words / goal * 100), over: words > goal };
}

/** Display text for a count of scenes ("1 scene", "3 scenes"). */
export function sceneCount(count: number): string {
	return `${count} ${count === 1 ? 'scene' : 'scenes'}`;
}
