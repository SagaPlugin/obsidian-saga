import { setIcon } from 'obsidian';
import type { PlotlineRecord } from './planning-plotlines';
import type { SeriesStorylineEntry } from './planning-series-storylines';

/** The one shared Base per project folder (at the folder's root, next to `Plotlines/`). */
export const PLOTLINE_BASE_FILE = 'Plotlines.base';
/** Saga's registered Bases view type; with Saga disabled, the file's native table view still works. */
export const PLOTLINE_TIMELINE_VIEW = 'saga-plotline-timeline';
/** View-config key holding the owning project's stable ID (the view shows that project's Plotlines). */
export const PLOTLINE_BASE_PROJECT_KEY = 'sagaProject';
/** View-config key binding a Series-level Base's Saga view to its Series (by stable ID). */
export const SERIES_BASE_KEY = 'sagaSeries';
/** The Series-level Plotline Base, at the Series Planning root next to `Series timeline.base`. */
export const SERIES_PLOTLINE_BASE_FILE = 'Series plotlines.base';
/** Saga's registered Series Plotline timeline Bases view type (stable ID; the Series Base file names it). */
export const SERIES_PLOTLINE_TIMELINE_VIEW = 'saga-series-plotline-timeline';

const quoted = (value: string) => JSON.stringify(value);

/**
 * The Base is derived only: scenes that carry `saga-scene-plotlines`. Saga's timeline view resolves
 * membership itself; the native "Scenes" table is the fallback when Saga is disabled.
 */
export function buildPlotlineBase(projectId: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.hasProperty("saga-scene-plotlines")')}`,
		'views:',
		`  - type: ${PLOTLINE_TIMELINE_VIEW}`,
		'    name: Plotline timeline',
		`    ${PLOTLINE_BASE_PROJECT_KEY}: ${quoted(projectId)}`,
		'  - type: table',
		'    name: Scenes',
		'    order:',
		'      - file.name',
		'      - saga-scene-plotlines',
		'      - saga-summary',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

/**
 * The Series Base is derived only, like the project one: every scene with `saga-scene-plotlines` (scenes live in
 * each member's manuscript, not under the Planning root, so there is no folder filter). Saga's Series Plotline
 * timeline view comes first, bound by `sagaSeries`; it groups scenes by member manuscript itself. The native
 * table, with each scene's folder to tell books apart, is the fallback when Saga is disabled.
 */
export function buildSeriesPlotlineBase(seriesId: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.hasProperty("saga-scene-plotlines")')}`,
		'views:',
		`  - type: ${SERIES_PLOTLINE_TIMELINE_VIEW}`,
		'    name: Series plotline timeline',
		`    ${SERIES_BASE_KEY}: ${quoted(seriesId)}`,
		'  - type: table',
		'    name: Scenes',
		'    order:',
		'      - file.folder',
		'      - file.name',
		'      - saga-scene-plotlines',
		'      - saga-summary',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

/** Whether a direct child of the folder already occupies the Base's name (case-insensitive, any kind). */
export function plotlineBaseTaken(childNames: readonly string[], fileName = PLOTLINE_BASE_FILE): boolean {
	const key = fileName.toLocaleLowerCase();
	return childNames.some(name => name.toLocaleLowerCase() === key);
}

export interface PlotlineTimeline {
	/** The shared scene axis: every shown member scene once, in manuscript order. */
	scenes: readonly string[];
	/** One row per Plotline in Storylines order; `columns` are indexes into `scenes`, ascending. */
	rows: readonly { plotline: PlotlineRecord; columns: readonly number[] }[];
}

const manuscriptOrder = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });

/**
 * Rows follow `plotlines` (already in Storylines order); a Plotline without shown scenes keeps an empty
 * row. `shown`, when given, is the Base query's result: scenes it filters out get no column.
 */
export function plotlineTimeline(plotlines: readonly PlotlineRecord[], memberScenes: ReadonlyMap<string, readonly string[]>,
	shown: ReadonlySet<string> | null = null): PlotlineTimeline {
	const visible = (path: string) => !shown || shown.has(path);
	const scenes = [...new Set(plotlines.flatMap(plotline => (memberScenes.get(plotline.id) ?? []).filter(visible)))].sort(manuscriptOrder);
	const column = new Map(scenes.map((path, index) => [path, index]));
	return {
		scenes,
		rows: plotlines.map(plotline => ({
			plotline,
			columns: [...new Set((memberScenes.get(plotline.id) ?? []).flatMap(path => column.get(path) ?? []))].sort((a, b) => a - b),
		})),
	};
}

export interface SeriesPlotlineTimelineScene {
	path: string;
	/** Keys of the Series plotline entries the scene belongs to (`SeriesStorylineView.sceneStorylines`). */
	keys: readonly string[];
}

export interface SeriesPlotlineTimeline {
	/** Column → scene path; null is the one placeholder column of a book with no shown member scene. */
	columns: readonly (string | null)[];
	/** One block per member in Series order: its first column and column count (at least one). */
	projects: readonly { id: string; name: string; first: number; count: number }[];
	/** One lane per entry, in entry order. */
	rows: readonly {
		entry: SeriesStorylineEntry;
		/** One block per book the lane has shown scenes in, in Series order; a skipped book has none. */
		blocks: readonly { projectId: string; color: string | null; columns: readonly number[] }[];
		/** Shown member scenes across every book. */
		scenes: number;
	}[];
}

/**
 * The Series Plotline timeline: a lane per Series plotline entry (connected chain or unconnected local Plotline),
 * over one scene axis made of each member's own block — its shown member scenes in that book's manuscript order,
 * books in Series order — so books never read as one continuous manuscript. A lane has a block only in books
 * where it has scenes; the block's color is that book's segment color (colors stay editable locally), else the
 * lane's. `scenes` must already be in manuscript order per member; nothing is persisted.
 */
export function seriesPlotlineTimeline(entries: readonly SeriesStorylineEntry[], members: readonly { id: string; name: string }[],
	scenes: ReadonlyMap<string, readonly SeriesPlotlineTimelineScene[]>): SeriesPlotlineTimeline {
	const wanted = new Set(entries.map(entry => entry.key));
	const columns: (string | null)[] = [];
	const projects: { id: string; name: string; first: number; count: number }[] = [];
	const seen = new Set<string>();
	const byKey = new Map<string, Map<string, number[]>>();
	for (const member of members) {
		const first = columns.length;
		for (const scene of scenes.get(member.id) ?? []) {
			const keys = scene.keys.filter(key => wanted.has(key));
			if (!keys.length || seen.has(scene.path)) continue;
			seen.add(scene.path);
			for (const key of keys) {
				const perProject = byKey.get(key) ?? new Map<string, number[]>();
				perProject.set(member.id, [...perProject.get(member.id) ?? [], columns.length]);
				byKey.set(key, perProject);
			}
			columns.push(scene.path);
		}
		if (columns.length === first) columns.push(null);
		projects.push({ id: member.id, name: member.name, first, count: columns.length - first });
	}
	return {
		columns,
		projects,
		rows: entries.map(entry => {
			const perProject = byKey.get(entry.key);
			const blocks = members.flatMap(member => {
				const own = perProject?.get(member.id);
				if (!own?.length) return [];
				const color = entry.segments.find(segment => segment.projectId === member.id && segment.record.color)?.record.color ?? entry.color;
				return [{ projectId: member.id, color, columns: own }];
			});
			return { entry, blocks, scenes: blocks.reduce((total, block) => total + block.columns.length, 0) };
		}),
	};
}

const sceneName = (path: string) => (path.split('/').pop() ?? path).replace(/\.md$/iu, '');
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

export interface TimelineRenderOptions {
	openScene: (path: string) => void;
	openPlotline: (path: string) => void;
}

/** Saga's Plotline icon: two chevron segments with pinned events, registered with the timeline view. */
export const PLOTLINE_ICON = 'saga-plotline';
/** `addIcon` content for a 100×100 view box. The stroke width sits on the group so Obsidian's icon stroke CSS can't thin it. */
export const PLOTLINE_ICON_SVG = '<g fill="none" stroke="currentColor" stroke-width="5.5" stroke-linecap="round" stroke-linejoin="round">'
	+ '<path d="M8 38H42L52 55L42 72H8L18 55Z"/><path d="M50 38H82L92 55L82 72H50L60 55Z"/>'
	+ '<circle cx="26" cy="15" r="7"/><path d="M26 22V46"/><circle cx="70" cy="15" r="7"/><path d="M70 22V46"/>'
	+ '<path d="M51 64V80"/><circle cx="51" cy="87" r="7"/></g>';

/** What the shared lane renderer draws; the project and Series timelines each build one. */
interface LaneTimeline {
	columns: readonly (string | null)[];
	/** Series only: book blocks, named in the header row and separated by boundaries through every lane. */
	projects?: readonly { name: string; first: number; count: number }[];
	lanes: readonly LaneTimelineLane[];
}

interface LaneTimelineLane {
	name: string;
	color: string | null;
	count: string;
	title: string;
	/** An unconnected local Plotline in the Series view. */
	local?: boolean;
	open: (event: MouseEvent) => void;
	blocks: readonly { color: string | null; columns: readonly number[] }[];
}

/**
 * One outer grid holds, per Plotline, a lane card spanning the full width and its label (Plotline icon,
 * name, scene count) at the left; the label column is as wide as the longest name. A horizontally scrolling
 * pane spans every row to the right of the labels and holds the scene grid: a header row numbering the
 * columns, dashed guides, and per lane a line from its first to its last scene with a card per scene. Lane
 * cards and labels never scroll; once the pane is scrolled, its content fades out at the left edge.
 */
export function renderPlotlineTimeline(container: HTMLElement, timeline: PlotlineTimeline, options: TimelineRenderOptions): void {
	renderLaneTimeline(container, {
		columns: timeline.scenes,
		lanes: timeline.rows.map(row => ({
			name: row.plotline.name, color: row.plotline.color, count: plural(row.columns.length, 'scene'), title: `Open ${row.plotline.name}`,
			open: () => options.openPlotline(row.plotline.path),
			blocks: row.columns.length ? [{ color: row.plotline.color, columns: row.columns }] : [],
		})),
	}, options.openScene);
}

export interface SeriesTimelineRenderOptions {
	openScene: (path: string) => void;
	/** Opens a lane's note: its only segment's note, or a choice of segments for a chain across books. */
	openEntry: (entry: SeriesStorylineEntry, event: MouseEvent) => void;
	/** Tooltip detail of an entry (`seriesStorylineDetail`). */
	detail: (entry: SeriesStorylineEntry) => string;
}

/**
 * The Series Plotline timeline: the project timeline's lane layout, with the header naming each book over its
 * block, a boundary line between books through every lane, and a lane line per book block (never across a
 * boundary). Chains count scenes and books; an unconnected local Plotline names its book and has a dashed lane.
 */
export function renderSeriesPlotlineTimeline(container: HTMLElement, timeline: SeriesPlotlineTimeline, options: SeriesTimelineRenderOptions): void {
	renderLaneTimeline(container, {
		columns: timeline.columns,
		projects: timeline.projects,
		lanes: timeline.rows.map(row => {
			const local = !row.entry.chain, books = row.entry.projects.length, only = row.entry.projects[0]?.name ?? '';
			return {
				name: row.entry.name, color: row.entry.color, local,
				count: local ? `${only} · ${plural(row.scenes, 'scene')}` : `${plural(row.scenes, 'scene')} · ${books > 1 ? plural(books, 'book') : only}`,
				title: options.detail(row.entry),
				open: event => options.openEntry(row.entry, event),
				blocks: row.blocks,
			};
		}),
	}, options.openScene);
}

function renderLaneTimeline(container: HTMLElement, timeline: LaneTimeline, openScene: (path: string) => void): void {
	const body = container.createDiv({ cls: 'saga-plotline-timeline-body' });
	body.setCssProps({ '--saga-timeline-rows': String(timeline.lanes.length) });
	const colored = (element: HTMLElement, color: string | null, props: Record<string, string>) =>
		element.setCssProps({ ...props, ...(color ? { '--saga-lane-color': color } : {}) });
	const uncolored = (color: string | null) => color ? '' : ' is-uncolored';
	const local = (lane: LaneTimelineLane) => lane.local ? ' is-local' : '';
	// Lane cards paint first; labels and the transparent scrolling pane sit on top of them.
	timeline.lanes.forEach((lane, index) => {
		const card = body.createDiv({ cls: `saga-plotline-timeline-lane${uncolored(lane.color)}${local(lane)}`, attr: { 'aria-hidden': 'true' } });
		colored(card, lane.color, { '--saga-timeline-row': String(index + 2) });
	});
	timeline.lanes.forEach((lane, index) => {
		const label = body.createEl('button', { cls: `saga-plotline-timeline-label${uncolored(lane.color)}${local(lane)}`,
			attr: { type: 'button', title: lane.title } });
		colored(label, lane.color, { '--saga-timeline-row': String(index + 2) });
		setIcon(label.createSpan({ cls: 'saga-plotline-timeline-icon', attr: { 'aria-hidden': 'true' } }), PLOTLINE_ICON);
		const text = label.createSpan({ cls: 'saga-plotline-timeline-text' });
		text.createSpan({ cls: 'saga-plotline-timeline-name', text: lane.name });
		text.createSpan({ cls: 'saga-plotline-timeline-count', text: lane.count });
		label.addEventListener('click', (event: MouseEvent) => lane.open(event));
	});
	const pane = body.createDiv({ cls: 'saga-plotline-timeline-scroll' });
	// The fade only applies once scrolled, so the first column is never dimmed at rest.
	pane.addEventListener('scroll', () => pane.classList.toggle('is-scrolled', pane.scrollLeft > 0), { passive: true });
	const grid = pane.createDiv({ cls: 'saga-plotline-timeline-grid' });
	grid.setCssProps({ '--saga-timeline-columns': String(Math.max(1, timeline.columns.length)) });
	if (timeline.projects) {
		// Books: the header names each block; a boundary precedes every block but the first, through every lane.
		timeline.projects.forEach((project, index) => {
			const header = grid.createDiv({ cls: 'saga-plotline-timeline-project', text: project.name, attr: { title: project.name } });
			header.setCssProps({ '--saga-timeline-column': `${project.first + 1} / ${project.first + project.count + 1}` });
			if (!index) return;
			const boundary = grid.createDiv({ cls: 'saga-plotline-timeline-boundary', attr: { 'aria-hidden': 'true' } });
			boundary.setCssProps({ '--saga-timeline-column': String(project.first + 1), '--saga-timeline-row': `1 / ${timeline.lanes.length + 2}` });
		});
	} else {
		for (let column = 0; column < timeline.columns.length; column++) {
			const guide = grid.createDiv({ cls: 'saga-plotline-timeline-guide', attr: { 'aria-hidden': 'true' } });
			guide.setCssProps({ '--saga-timeline-column': String(column + 1) });
			const number = grid.createDiv({ cls: 'saga-plotline-timeline-number', text: String(column + 1),
				attr: { title: sceneName(timeline.columns[column] ?? '') } });
			number.setCssProps({ '--saga-timeline-column': String(column + 1) });
		}
	}
	timeline.lanes.forEach((lane, index) => {
		const line = String(index + 2);
		if (!lane.blocks.length) {
			const empty = grid.createDiv({ cls: 'saga-plotline-timeline-empty' });
			empty.setCssProps({ '--saga-timeline-row': line });
			setIcon(empty.createSpan({ cls: 'saga-plotline-timeline-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
			empty.createSpan({ text: 'No scenes yet' });
			return;
		}
		for (const block of lane.blocks) {
			const first = block.columns[0], last = block.columns[block.columns.length - 1];
			if (first === undefined || last === undefined) continue;
			const track = grid.createDiv({ cls: 'saga-plotline-timeline-track', attr: { 'aria-hidden': 'true' } });
			colored(track, block.color, { '--saga-timeline-row': line, '--saga-timeline-column': `${first + 1} / ${last + 2}` });
			for (const column of block.columns) {
				const path = timeline.columns[column];
				if (path === undefined || path === null) continue;
				const chip = grid.createEl('button', { cls: `saga-plotline-timeline-scene${uncolored(block.color)}`,
					attr: { type: 'button', title: `${sceneName(path)} · ${lane.name}` } });
				colored(chip, block.color, { '--saga-timeline-row': line, '--saga-timeline-column': String(column + 1) });
				setIcon(chip.createSpan({ cls: 'saga-plotline-timeline-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
				chip.createSpan({ cls: 'saga-plotline-timeline-scene-name', text: sceneName(path) });
				chip.addEventListener('click', () => openScene(path));
			}
		}
	});
}
