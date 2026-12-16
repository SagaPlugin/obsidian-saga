/**
 * Chapter overview: pure rules for the on-demand table of the active manuscript's Chapters. Rows come from the Binder
 * cache through Scene overview's tree (Binder order and display titles); a Chapter's own planning fields and Ideas come
 * from the Planning Canvas. Nothing here reads or writes the vault.
 */
import { narrativeLensConditionComplete, type NarrativeLensCondition, type NarrativeLensQuery } from '../binder/narrative-lens';
import { normalizedPath } from '../core/store';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../planning/canvas/planning-canvas-adapter';
import { chapterEndingLabel, readChapterFields, sameChapterTone, type ChapterFields } from '../planning/chapters/chapter-fields';
import { chapterFolder } from '../planning/planning-model';
import { ideaSummary, isOrdinaryIdea } from '../planning/structure/beat-inventory';
import type { SceneOverviewNode, SceneOverviewValue } from '../scene-overview/scene-overview';

export type ChapterOverviewTab = 'planning' | 'narrative' | 'progress';
export type ChapterOverviewColumn = 'summary' | 'purpose' | 'hook' | 'ending' | 'change' | 'tone' | 'ideas'
	| 'plotPoints' | 'plotlines' | 'threads' | 'promises' | 'pov' | 'status' | 'scenes' | 'words' | 'goal';

export const CHAPTER_OVERVIEW_TABS: readonly { key: ChapterOverviewTab; label: string; icon: string }[] = [
	{ key: 'planning', label: 'Planning', icon: 'layers' },
	{ key: 'narrative', label: 'Narrative', icon: 'waypoints' },
	{ key: 'progress', label: 'Progress', icon: 'target' },
];
/** Ideas is a choice of the Planning tab like its columns, but its values are rows under their Chapter (`chapterOverviewLines`). */
export const CHAPTER_OVERVIEW_COLUMNS: Readonly<Record<ChapterOverviewTab, readonly { key: ChapterOverviewColumn; label: string; icon: string }[]>> = {
	planning: [
		{ key: 'summary', label: 'Summary', icon: 'align-left' }, { key: 'purpose', label: 'Purpose', icon: 'compass' },
		{ key: 'hook', label: 'Hook', icon: 'magnet' }, { key: 'ending', label: 'Ending', icon: 'flag' },
		{ key: 'change', label: 'Change', icon: 'arrow-right-left' }, { key: 'tone', label: 'Emotional tone', icon: 'heart' },
		{ key: 'ideas', label: 'Ideas', icon: 'lightbulb' },
	],
	narrative: [
		{ key: 'plotPoints', label: 'Plot points', icon: 'circle-dot' }, { key: 'plotlines', label: 'Plotlines', icon: 'git-branch' },
		{ key: 'threads', label: 'Threads', icon: 'route' }, { key: 'promises', label: 'Promises/Payoffs', icon: 'sparkles' },
		{ key: 'pov', label: 'POV', icon: 'user' },
	],
	progress: [
		{ key: 'status', label: 'Status', icon: 'tag' }, { key: 'scenes', label: 'Scenes', icon: 'files' },
		{ key: 'words', label: 'Word count', icon: 'file-text' }, { key: 'goal', label: 'Word goal', icon: 'target' },
	],
};

export function isChapterOverviewTab(value: unknown): value is ChapterOverviewTab { return CHAPTER_OVERVIEW_TABS.some(tab => tab.key === value); }

/** Leaf state: the hidden columns of every tab, so a column added later shows by default. */
export function normalizeHiddenChapterColumns(value: unknown): ChapterOverviewColumn[] {
	const known = Object.values(CHAPTER_OVERVIEW_COLUMNS).flat().map(column => column.key);
	return Array.isArray(value) ? known.filter(key => value.includes(key)) : [];
}

export interface ChapterIdea { readonly nodeId: string; readonly title: string; /** What follows the title, on one line. */ readonly preview: string; readonly text: string }

/** One Chapter group on the Planning Canvas with what the overview edits. */
export interface ChapterGroup {
	readonly nodeId: string;
	readonly chapterId: string;
	/** The connected manuscript folder, or null. */
	readonly folder: string | null;
	readonly label: string;
	readonly fields: ChapterFields;
	readonly ideas: readonly ChapterIdea[];
}

/** Every Chapter group with its Ideas: ordinary Idea cards joined to it by a direct edge in either direction, once each. */
export function chapterGroups(snapshot: PlanningCanvasSnapshot, manuscriptRoot: string): ChapterGroup[] {
	const byId = new Map(snapshot.nodes.map(node => [node.id, node] as const));
	const chapters = snapshot.nodes.flatMap(node => {
		const marker = node.type === 'group' ? readSagaCanvasMetadata(node.data) : null;
		return marker?.kind === 'chapter-group' ? [{ node, marker, ideas: new Map<string, ChapterIdea>() }] : [];
	});
	const ideasOf = new Map(chapters.map(chapter => [chapter.node.id, chapter.ideas] as const));
	const add = (chapterId: unknown, other: unknown) => {
		const ideas = typeof chapterId === 'string' ? ideasOf.get(chapterId) : undefined;
		const card: PlanningCanvasObject | undefined = ideas && typeof other === 'string' ? byId.get(other) : undefined;
		if (!ideas || !card || ideas.has(card.id) || !isOrdinaryIdea(card)) return;
		const { title, preview } = ideaSummary(card);
		ideas.set(card.id, { nodeId: card.id, title, preview, text: typeof card.data.text === 'string' ? card.data.text : '' });
	};
	for (const edge of snapshot.edges) { add(edge.data.fromNode, edge.data.toNode); add(edge.data.toNode, edge.data.fromNode); }
	return chapters.map(({ node, marker, ideas }) => {
		const folder = chapterFolder(node, manuscriptRoot);
		return { nodeId: node.id, chapterId: marker.chapterId, folder: folder ? normalizedPath(folder) : null,
			label: typeof node.data.label === 'string' && node.data.label.trim() ? node.data.label.trim() : 'Untitled chapter',
			fields: readChapterFields(marker), ideas: [...ideas.values()] };
	});
}

export interface ChapterOverviewRow {
	/** The folder's identity as the caller names it, so a row can outlive a Binder move; a group without a folder uses its own. */
	readonly key: string;
	/** `act` is a folder of Chapters; `unconnected` a Chapter group without an available folder. */
	readonly kind: 'act' | 'chapter' | 'unconnected' | 'heading';
	readonly path: string | null;
	readonly title: string;
	readonly depth: number;
	readonly parent: string;
	/** Timeline's Chapter number: only folders directly holding an active scene have one. */
	readonly number: number | null;
	readonly group: ChapterGroup | null;
	/** Several groups are connected to this folder, so none can be edited safely. */
	readonly conflict: boolean;
	/** Descendant scenes, in manuscript order. */
	readonly scenes: readonly string[];
}

/**
 * Chapters are the lowest-level manuscript folders, empty ones included (the Binder header's rule), and any folder
 * connected to a Chapter group. Other folders are Act headings. Groups without an available folder come last.
 * `keyOf` names a folder by more than its path, so its row stays the same row through a rename or move.
 */
export function chapterOverviewRows(tree: readonly SceneOverviewNode[], groups: readonly ChapterGroup[], numbered: readonly string[],
	keyOf: (path: string) => string = path => path): ChapterOverviewRow[] {
	const folders = tree.filter(node => node.isFolder), parents = new Set(folders.map(node => node.parent));
	const numbers = new Map(numbered.map((path, index) => [normalizedPath(path), index + 1] as const));
	const byFolder = new Map<string, ChapterGroup[]>();
	for (const group of groups) if (group.folder) byFolder.set(group.folder, [...byFolder.get(group.folder) ?? [], group]);
	const scenes = new Map(folders.map(folder => [folder.path, [] as string[]] as const));
	for (const node of tree) if (!node.isFolder)
		for (let path = node.parent; path; path = path.slice(0, Math.max(0, path.lastIndexOf('/')))) scenes.get(path)?.push(node.path);
	const rows = folders.map((folder): ChapterOverviewRow => {
		const connected = byFolder.get(folder.path) ?? [], group = connected.length === 1 ? connected[0]! : null;
		return { key: keyOf(folder.path), kind: connected.length || !parents.has(folder.path) ? 'chapter' : 'act',
			path: folder.path, title: folder.title, depth: folder.depth, parent: folder.parent, number: numbers.get(folder.path) ?? null,
			group, conflict: connected.length > 1, scenes: scenes.get(folder.path)! };
	});
	const known = new Set(folders.map(folder => folder.path));
	const loose = groups.filter(group => !group.folder || !known.has(group.folder));
	if (!loose.length) return rows;
	const heading = 'unconnected';
	return [...rows, { key: heading, kind: 'heading', path: null, title: 'Not connected to a folder', depth: 0, parent: '', number: null, group: null, conflict: false, scenes: [] },
		...loose.map((group): ChapterOverviewRow => ({ key: `chapter:${group.chapterId}:${group.nodeId}`, kind: 'unconnected', path: null, title: group.label, depth: 1,
			parent: heading, number: null, group, conflict: false, scenes: [] }))];
}

const folded = (value: string) => value.normalize('NFKC').toLocaleLowerCase();

/**
 * Rows a search and the filters show: a match on title, number, any planning text or the tab's other shown text
 * (`textOf`), among the Chapters the filters `allowed`, with the Acts above it. An Act's own title shows everything in
 * it. Null without either.
 */
export function chapterOverviewShown(rows: readonly ChapterOverviewRow[], search: string, textOf: (row: ChapterOverviewRow) => readonly string[] = () => [],
	allowed: ReadonlySet<string> | null = null): ReadonlySet<string> | null {
	const query = folded(search.trim());
	if (!query && !allowed) return null;
	const shown = new Set<string>(), byPath = new Map(rows.map(row => [row.path ?? row.key, row] as const));
	const matches = (row: ChapterOverviewRow) => folded([row.title, row.number === null ? '' : `chapter ${row.number}`,
		...(row.group ? [...Object.entries(row.group.fields).map(([key, value]) => key === 'endingType' ? chapterEndingLabel(value) : value), ...row.group.ideas.map(idea => `${idea.title}\n${idea.text}`)] : []), ...textOf(row)].join('\n')).includes(query);
	const inside = (row: ChapterOverviewRow): boolean => {
		const parent = byPath.get(row.parent);
		return !!parent && (parent.kind === 'act' && folded(parent.title).includes(query) || inside(parent));
	};
	for (const row of rows) {
		if (row.kind === 'heading' || allowed && !allowed.has(row.key) || query && !matches(row) && !inside(row)) continue;
		for (let current: ChapterOverviewRow | undefined = row; current && !shown.has(current.key); current = byPath.get(current.parent)) shown.add(current.key);
	}
	return shown;
}

/** Rows on screen: not under a collapsed folder and, with a search, only the shown ones. */
export function chapterOverviewVisible(rows: readonly ChapterOverviewRow[], collapsed: ReadonlySet<string>, shown: ReadonlySet<string> | null): ChapterOverviewRow[] {
	const byPath = new Map(rows.map(row => [row.path ?? row.key, row] as const));
	const hidden = (row: ChapterOverviewRow): boolean => {
		const parent = byPath.get(row.parent);
		return !!parent && (collapsed.has(parent.path ?? parent.key) || hidden(parent));
	};
	// A search opens what it finds, so a match is never left inside a collapsed Act.
	return rows.filter(row => shown ? shown.has(row.key) : !hidden(row));
}

/** One table line: a folder, Chapter or heading, or an item nested under its Chapter. */
export interface ChapterOverviewLine {
	readonly key: string;
	readonly row: ChapterOverviewRow;
	/** An Idea of `row`, or `new` for the line that adds one. */
	readonly idea?: ChapterIdea | 'new';
}

/** Whether a row can hold Ideas: a Chapter, not an Act, and not one whose group is ambiguous. */
export function takesIdeas(row: ChapterOverviewRow): boolean { return isChapterRow(row) && !row.conflict; }

/**
 * Collapsed rows, by path or key. The author's own choice wins. Otherwise only a Chapter with nothing beneath it yet
 * starts collapsed, so an empty Chapter doesn't spend a line on adding its first Idea until it is opened.
 */
export function chapterOverviewCollapsed(rows: readonly ChapterOverviewRow[], chosen: ReadonlyMap<string, boolean>): Set<string> {
	const parents = new Set(rows.map(row => row.parent));
	return new Set(rows.map(row => ({ key: row.path ?? row.key, row }))
		.filter(({ key, row }) => chosen.get(key) ?? (takesIdeas(row) && !row.group?.ideas.length && !parents.has(key))).map(({ key }) => key));
}

/**
 * The visible rows with each open Chapter's Ideas beneath it and the line that adds one last, ahead of any folders inside
 * it. A refused new Idea (`unsaved`) keeps its line even in a collapsed Chapter.
 */
export function chapterOverviewLines(visible: readonly ChapterOverviewRow[], options: { ideas: boolean; collapsed: ReadonlySet<string>; unsaved: (row: ChapterOverviewRow) => boolean }): ChapterOverviewLine[] {
	return visible.flatMap((row): ChapterOverviewLine[] => {
		const lines: ChapterOverviewLine[] = [{ key: row.key, row }];
		if (!options.ideas || !takesIdeas(row)) return lines;
		const open = !options.collapsed.has(row.path ?? row.key);
		if (open) lines.push(...(row.group?.ideas ?? []).map(idea => ({ key: `${row.key}/idea:${idea.nodeId}`, row, idea })));
		if (open || options.unsaved(row)) lines.push({ key: `${row.key}/new`, row, idea: 'new' });
		return lines;
	});
}

/** Where a Chapter's value comes from: a scene's title, or the Chapter itself. */
export interface ChapterValueSource { readonly name: string; readonly values: readonly SceneOverviewValue[] }

/**
 * A Chapter's values in one narrative column, derived from its scenes: each value once, in order of first appearance, its
 * tooltip naming where it occurs. A Promise and its Payoff stay two values; a Thread's roles are combined into one. These
 * are shown and never assigned: what a scene holds says nothing about its siblings.
 */
export function chapterSceneValues(sources: readonly ChapterValueSource[], kind: 'plotPoints' | 'plotlines' | 'threads' | 'promises' | 'pov'): SceneOverviewValue[] {
	const merged = new Map<string, { value: SceneOverviewValue; details: Set<string>; names: string[] }>();
	for (const { name, values } of sources) for (const value of values) {
		const id = JSON.stringify([value.key, value.key === null ? value.label : null, kind === 'promises' ? value.detail : null]);
		let entry = merged.get(id);
		if (!entry) merged.set(id, entry = { value, details: new Set(), names: [] });
		for (const detail of kind === 'threads' ? value.detail?.split(', ') ?? [] : []) entry.details.add(detail);
		if (!entry.names.includes(name)) entry.names.push(name);
	}
	return [...merged.values()].map(({ value, details, names }) => {
		const shown = details.size ? { ...value, detail: [...details].join(', ') } : value;
		const what = value.key === null ? `Unresolved link: ${value.label}` : kind === 'promises' ? `${value.detail ?? ''}: ${value.label}` : kind === 'threads' ? `${value.label} · ${shown.detail ?? ''}` : value.label;
		return { ...shown, title: `${[what, value.state?.label].filter(Boolean).join(' — ')}\n${names.join(', ')}` };
	});
}

// ---------------------------------------------------------------------------------------------------------------
// Filters

export function isChapterRow(row: ChapterOverviewRow): boolean { return row.kind === 'chapter' || row.kind === 'unconnected'; }

/** What Chapter conditions are tested against, gathered from existing Saga data. */
export interface ChapterFilterFacts {
	/** The scenes meeting one scene condition, by the narrative lens's own rule. */
	scenes(condition: NarrativeLensCondition): ReadonlySet<string>;
	/** Binder statuses on a Chapter or a folder around it, not those of its scenes. */
	statuses(path: string): readonly string[];
	/** Whether a Thread is connected to the Chapter itself. */
	holdsThread(threadId: string, folder: string): boolean;
	/** Canvas objects (scene paths and Chapter groups) a beat is assigned to. */
	plotPoint(id: string): { scenes: ReadonlySet<string>; groups: ReadonlySet<string> };
}

/**
 * The Chapters a filter shows. Each condition is met by the Chapter itself or by any of its scenes, and different scenes
 * may meet different conditions: the question is what the Chapter holds. A Binder status is the Chapter's own.
 */
export function chapterFilterMatches(rows: readonly ChapterOverviewRow[], query: NarrativeLensQuery, facts: ChapterFilterFacts): ChapterOverviewRow[] {
	const tests = query.conditions.filter(narrativeLensConditionComplete).map((condition): (row: ChapterOverviewRow) => boolean => {
		switch (condition.kind) {
			case 'endingType': return row => row.group?.fields.endingType === condition.id;
			case 'tone': return row => !!row.group?.fields.tone && sameChapterTone(row.group.fields.tone, condition.id);
			case 'status': return row => row.path !== null && facts.statuses(row.path).includes(condition.id);
			case 'plotPoint': {
				const { scenes, groups } = facts.plotPoint(condition.id);
				return row => !!row.group && groups.has(row.group.nodeId) || row.scenes.some(scene => scenes.has(scene));
			}
			default: {
				const scenes = facts.scenes(condition);
				return row => row.scenes.some(scene => scenes.has(scene)) || condition.kind === 'thread' && row.path !== null && facts.holdsThread(condition.id, row.path);
			}
		}
	});
	if (!tests.length) return [];
	return rows.filter(row => isChapterRow(row) && (query.match === 'any' ? tests.some(test => test(row)) : tests.every(test => test(row))));
}

export type ChapterMissingKey = Exclude<ChapterOverviewColumn, 'scenes' | 'words'> | 'endingType';
/** Values the Missing panel offers, every tab's: Scenes and Word count are never missing. */
export const CHAPTER_MISSING: readonly { key: ChapterMissingKey; label: string; icon: string }[] = Object.values(CHAPTER_OVERVIEW_COLUMNS).flat()
	.filter((column): column is { key: Exclude<ChapterOverviewColumn, 'scenes' | 'words'>; label: string; icon: string } => column.key !== 'scenes' && column.key !== 'words')
	.flatMap((column): { key: ChapterMissingKey; label: string; icon: string }[] => [{ ...column, label: column.key === 'status' ? 'Binder status' : column.key === 'pov' ? 'POV character' : column.label },
		...(column.key === 'ending' ? [{ key: 'endingType' as const, label: 'Ending type', icon: 'flag' }] : [])]);
