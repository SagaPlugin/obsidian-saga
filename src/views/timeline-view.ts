import { BasesView, Menu, requireApiVersion, setIcon, setTooltip, TFile, type App, type Plugin, type QueryController } from 'obsidian';
import { splitFrontmatter } from '../analysis/analysis-cache';
import { PLOTLINE_BASE_PROJECT_KEY } from '../planning/storylines/planning-plotline-base';
import {
	configuredPathContains,
	configuredPathKey,
	effectiveTimelineCategories,
	projectAtPlanningFolder,
	normalizeConfiguredRoot,
	normalizeCoverImagePath,
	orderedSeriesProjects,
	type ProjectSettingsState,
	type SagaProject,
} from '../core/projects';
import { projectCoverFile } from '../core/project-cover';
import { SERIES_TIMELINE_BASE_KEY, SERIES_TIMELINE_VIEW, TIMELINE_EVENTS_SUFFIX, TIMELINE_VIEW } from '../timeline/timeline-base';
import { DEFAULT_TIMELINE_CATEGORY_ICON, type TimelineCategory } from '../timeline/timeline-categories';
import { manuscriptScenePaths } from '../timeline/events/timeline-event';
import {
	EMPTY_TIMELINE_FILTERS,
	timelineStorylineOptions,
	formatTimelineDate,
	layoutTimeline,
	matchesTimelineSearch,
	sortTimelineEvents,
	TIMELINE_AXIS_DOT,
	TIMELINE_FILTER_NONE,
	TIMELINE_LEVEL_SIZE,
	timelineAxisMarks,
	timelineAxisSegments,
	timelineCategoryId,
	timelineCategoryLabel,
	timelineEventItems,
	timelineEventMatches,
	timelineEventPassesFilters,
	timelineFilterOptions,
	timelineManuscript,
	timelineManuscriptTicks,
	timelineTickLabelRoom,
	timelinePosition,
	timelineReadingCues,
	timelineSearchText,
	timelineSeriesEventItems,
	timelineLaneViewport,
	timelineSearchTokens,
	timelineWorldTicks,
	layoutTimelineDurations,
	timelineDurationRows,
	timelineDurationBox,
	timelineIsDuration,
	timelineTypeOptions,
	TIMELINE_DURATION_BAR,
	TIMELINE_DURATION_CARD,
	TIMELINE_DURATION_GAP,
	type TimelineDurationLayout,
	type TimelineAxisMarkInput,
	type TimelineCluster,
	type TimelineEventInput,
	type TimelineEventItem,
	type TimelineFilterOption,
	type TimelineFilters,
	type TimelineLayout,
	type TimelineLevel,
	type TimelineManuscript,
	type TimelineMode,
	type TimelineCutContext,
	type TimelineSceneStorylines,
	type TimelineScope,
	type TimelineStoryline,
} from '../timeline/timeline-view-model';
import { calendarTicks } from '../timeline/calendar/calendar-arithmetic';
import { migrateNarrativeLensPaths, narrativeLensEventStoryline, narrativeLensKind, narrativeLensReferenceName, SERIES_TIMELINE_FILTER_KINDS, TIMELINE_FILTER_KINDS, type NarrativeLensCondition, type NarrativeLensQuery } from '../binder/narrative-lens';
import { STANDARD_TIMELINE_DATES, timelineDateRange, type TimelineDateRangeReading, type TimelineDateSource } from '../timeline/timeline-date-range';
import { TimelineAxis, timelineBreakLabel, timelineBreaks, type TimelineBreak } from '../timeline/timeline-axis';
import { TimelineChoiceField } from './timeline-choice-field';
import type { TimelineFilterTarget } from './timeline-filter-dialog';
import { TimelineToolbarFit } from './timeline-toolbar-fit';
import { STANDARD_GREGORIAN_SCALE, type CalendarScale } from '../timeline/calendar/calendar-conversion';
import { calendarRefKey, type CalendarRef } from '../timeline/calendar/calendar-model';
import { timelineCalendarsRelevant, timelineCalendarView, type TimelineCalendarChoices, type TimelineCalendarOption, type TimelineCalendarOwner } from '../timeline/calendar/calendar-chronology';

/** What the view needs from the plugin: current project settings and a signal when they change. */
export interface TimelineViewHost {
	settings: () => Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'> & { calendarArchive?: unknown };
	/** Each owner's session display-calendar choice (custom calendars). */
	calendarChoices?: TimelineCalendarChoices;
	subscribe: (listener: () => void) => () => void;
	/** The project's Plotlines, Threads and scene membership, from Planning; null unless it is the active project. */
	storylines: (projectId: string) => (TimelineSceneStorylines & { plotlines: readonly TimelineStoryline[]; threads: readonly TimelineStoryline[] }) | null;
	/**
	 * The Series' storyline entries (connected chains, then unconnected local Plotlines/Threads qualified by
	 * book) and each member scene's entry keys, from Planning's Series derivation; null unless it is the active
	 * project's Series. Absent: the Series Timeline has no storyline filters.
	 */
	seriesStorylines?: (seriesId: string) => {
		plotlines: readonly TimelineStoryline[];
		threads: readonly TimelineStoryline[];
		sceneStorylines: (projectId: string, scenePath: string) => { plotlines: readonly string[]; threads: readonly string[] };
	} | null;
	/** Planning changes (Plotline/Thread notes, scene membership, Series storylines). */
	subscribeStorylines: (listener: () => void) => () => void;
	/** Marks Events in cut scenes and cut Chapters (manuscript content exclusion); absent or null = no markers. */
	cut?: () => TimelineCutContext | null;
	/**
	 * Selecting an event shows it in the Timeline Event Details panel (opening the panel if needed); selecting the
	 * shown event again closes the panel. `scope` is the selecting Timeline's, so the panel steps through its events.
	 */
	selectEvent: (path: string, scope: TimelineScope) => void;
	/** The event the details panel shows, if any; the panel is the only record of the selection. */
	selectedEvent: () => string | null;
	/** Fires when the details panel shows another event, or closes. */
	subscribeSelection: (listener: () => void) => () => void;
	/**
	 * **New event**: opens Add timeline event for the active project, whichever project or Series this view shows.
	 * Absent: the toolbar has no New event button.
	 */
	newEvent?: () => void;
	/**
	 * Opens the filter dialog inside `host` below `anchor`, with `owner`'s presets; returns its close. Absent: the
	 * toolbar has no Filter button.
	 */
	openFilter?: (host: HTMLElement, anchor: HTMLElement, owner: TimelineCalendarOwner, target: TimelineFilterTarget, onclose: (focus: boolean) => void) => () => void;
	/** Whether the Base can also show its Knowledge view; then the toolbar starts with the Events / Knowledge switch. */
	knowledgeAvailable?: () => boolean;
	/** Switches this Base's leaf to its Knowledge view (adding the entry only after the author confirms). */
	showKnowledge?: (container: HTMLElement, stored: { project: unknown; series: unknown }) => void;
}

/** A Series member as the Series Timeline shows it: its lane header and Project filter choice. */
export interface TimelineSeriesProject {
	id: string;
	name: string;
	/** Resource URL of the project's cover image, or null (no cover, or the file is missing/unsupported). */
	cover: string | null;
}

export interface TimelineModel {
	events: TimelineEventItem[];
	categories: TimelineCategory[];
	manuscript: TimelineManuscript;
	/**
	 * The filter's Plotlines/Threads: the project's own, or in Series scope the Series storyline entries. Null when
	 * Planning has no data for it (another project, or a Series that isn't the active project's).
	 */
	storylines: { plotlines: readonly TimelineStoryline[]; threads: readonly TimelineStoryline[] } | null;
	/** Series scope: the Series and its members in Series order (one lane each). Absent for a project Timeline. */
	series?: { id: string; name: string; projects: TimelineSeriesProject[] };
	/**
	 * Custom calendars: the display calendar World time is drawn on and the dropdown's choices
	 * (empty when hidden). Absent: Standard dates and ticks, exactly as before.
	 */
	calendar?: { scale: CalendarScale; options: readonly TimelineCalendarOption[]; dates?: TimelineDateSource };
}

interface LaneFrame {
	root: HTMLElement;
	track: HTMLElement | null;
	count: HTMLElement;
}

/** A viewport: the unit (day or scene) at the left edge and px per unit. */
interface TimelineViewport { start: number; scale: number; axis: TimelineAxis }

const NO_BREAKS: readonly TimelineBreak[] = [];

type FilterKey = keyof TimelineFilters;
type FacetKey = 'category' | 'type' | 'plotline' | 'thread';

interface TimelineLayoutState {
	key: string;
	/** Moments only in World time (durations have their own rows); every positioned event in Manuscript order. */
	layout: TimelineLayout;
	entries: Map<string, { event: TimelineEventItem; value: number }>;
	/** Timeline position (day or scene) at layout x = 0. */
	origin: number;
	/** World time: the duration rows (null in Manuscript order, where a duration is an ordinary card at its Scene). */
	durations: TimelineDurationLayout | null;
}

// Stage geometry (px). The tick header sits at the top; cluster chips take the outermost lane on each side.
const HEADER = 46;
// Series project lanes: their own axis; events above and below it on short stems, below the lane's tick labels.
const LANE_HEIGHT = 222;
const LANE_STEM = 8;
const LANE_ROW_GAP = 4;
const LANE_LABELS = 14;
/** Representations a lane's height can hold (full cards can't): compact cards, icon + title, icons. */
const LANE_LEVELS: readonly TimelineLevel[] = ['compact', 'short', 'icon'];
const LANE_CLUSTER = 22;
/** The lane's cover section (px, border included); the track takes the rest of the lane's width. */
const LANE_COVER = 159;
/** More members than this start with their lanes collapsed, so a long Series stays scannable. */
const LANES_EXPANDED_BY_DEFAULT = 6;
const CLUSTER_LANE = 42;
const CLUSTER_CHIP = 36;
const STEM = 18;
const ROW_GAP = 8;
const MAX_WORLD_SCALE = 3200; // px per day: a day's parts get room for full cards
/** Margin at Fit between the first/last event and the timeline's ends. */
const EDGE_MARGIN = 36;
const MAX_MANUSCRIPT_SCALE = 900; // px per scene
const NONE_ICON = 'circle-dashed';
const MISSING_ICON = 'circle-help';

export function categoryVisual(event: TimelineEventItem): { icon: string; color?: string; name: string } {
	if (event.category.status === 'resolved') {
		const { icon, color, name } = event.category.category;
		return { icon: icon || DEFAULT_TIMELINE_CATEGORY_ICON, name, ...(color ? { color } : {}) };
	}
	return event.category.status === 'unresolved' ? { icon: MISSING_ICON, name: timelineCategoryLabel(event) } : { icon: NONE_ICON, name: 'No category' };
}

export function iconSpan(parent: HTMLElement, icon: string, cls: string): HTMLElement {
	const span = parent.createSpan({ cls, attr: { 'aria-hidden': 'true' } });
	setIcon(span, icon);
	return span;
}

/**
 * The Events / Knowledge switch of the Timeline Bases: two icon segments in the order switch's shell, the current view
 * pressed. The other segment switches the Base's own leaf to that view.
 */
export function timelineViewSwitch(parent: HTMLElement, active: 'events' | 'knowledge', show: () => void): HTMLElement {
	const group = parent.createDiv({ cls: 'saga-et-views', attr: { role: 'group', 'aria-label': 'Timeline view' } });
	for (const [view, icon, label] of [['events', 'calendar-range', 'Events timeline'], ['knowledge', 'book-key', 'Knowledge timeline']] as const) {
		const button = group.createEl('button', { cls: `saga-et-view-button${view === active ? ' is-active' : ''}`,
			attr: { type: 'button', 'aria-label': label, 'aria-pressed': String(view === active) } });
		setIcon(button, icon);
		setTooltip(button, label);
		if (view !== active) button.addEventListener('click', () => show());
	}
	return group;
}

/**
 * Whether the layout pulled a card left to keep it inside the Timeline's end. Such a card is drawn at its full layout width,
 * so an icon + title card shorter than that still reaches its stem.
 */
export function timelineCardClamped(item: { x: number; left: number; level: TimelineLevel }): boolean {
	return item.left < item.x - TIMELINE_LEVEL_SIZE[item.level].anchor - 0.5;
}

/** The zoom group's switch between shortened long gaps and true scale; shown only while there is a long gap. */
export function timelineGapButton(zoom: HTMLElement, toggle: () => void): HTMLButtonElement {
	const button = zoom.createEl('button', { cls: 'clickable-icon saga-et-icon-button saga-et-gap-toggle', attr: { type: 'button', 'aria-label': 'Shorten long gaps', 'aria-pressed': 'true' } });
	setIcon(button, 'fold-horizontal');
	button.hidden = true;
	button.addEventListener('click', () => toggle());
	return button;
}

/** Returns whether the switch appeared or went, so the toolbar is measured again. */
export function syncTimelineGapButton(button: HTMLButtonElement, long: boolean, shortened: boolean): boolean {
	button.toggleClass('is-active', shortened);
	button.setAttribute('aria-pressed', String(shortened));
	setTooltip(button, shortened ? 'Long gaps are shortened. Show true scale' : 'Shorten long gaps');
	if (button.hidden === !long) return false;
	button.hidden = !long;
	return true;
}

/** Each break's band; with `label` also its name on the axis, the time skipped, which shows true scale when clicked. */
export function drawTimelineBreaks(grid: HTMLElement, axis: TimelineAxis, start: number, scale: number, width: number,
	label?: { layer: HTMLElement; calendar: CalendarScale | undefined; expand: () => void }): void {
	for (const gap of axis.breaks) {
		const x = axis.distance(start, gap.from, scale);
		if (x > width || x + axis.gap < 0) continue;
		grid.createDiv({ cls: 'saga-et-break', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-width': `${axis.gap}px` });
		if (!label) continue;
		const skipped = timelineBreakLabel(gap.to - gap.from, label.calendar);
		const button = label.layer.createEl('button', { cls: 'saga-et-break-label', text: skipped, attr: { type: 'button' } });
		button.setCssProps({ '--saga-et-x': `${x + axis.gap / 2}px`, '--saga-et-width': `${axis.gap}px` });
		setTooltip(button, `${skipped} skipped. Click to show long gaps at true scale`);
		button.addEventListener('click', () => label.expand());
	}
}

export function withColor(element: HTMLElement, color: string | undefined): void {
	if (color) { element.addClass('has-color'); element.setCssProps({ '--saga-et-color': color }); }
}

const eventDate = (event: TimelineEventItem) => event.date ? formatTimelineDate(event.date) : event.dateText || 'Undated';
const eventWhen = (event: TimelineEventItem) => [eventDate(event), event.timeText].filter(Boolean).join(' · ');
/** A date shown on another calendar than its own also names the date its note states. */
const eventStated = (event: TimelineEventItem) => event.date?.calendar && event.date.calendar.original !== event.date.calendar.label
	? `As written: ${event.date.calendar.original}` : '';
export const eventMeta = (event: TimelineEventItem) => [eventWhen(event), event.chapter === null ? '' : `Ch. ${event.chapter}`].filter(Boolean).join(' · ');
/** Manuscript content exclusion: what the cut marker says ("In a cut scene", "In a cut Chapter: Title"), or ''. */
export const eventCut = (event: TimelineEventItem) => !event.cut ? ''
	: event.cut.kind === 'scene' ? 'In a cut scene' : `In a cut Chapter${event.cut.chapter ? `: ${event.cut.chapter}` : ''}`;
/** The small scissors marker in an event card's meta line, before its date; the card's label already names it. */
export function cutMarker(meta: HTMLElement, event: TimelineEventItem): void {
	const label = eventCut(event);
	if (label) iconSpan(meta, 'scissors', 'saga-et-cut').setAttr('title', label);
}

/** What the event's own note says about where it goes: Date, Time, Event order, Scene, Chapter (and its project). */
const timelinePlacement = (event: TimelineEventItem) => JSON.stringify([event.date?.start ?? null, event.date?.precision ?? null,
	event.dayPart, event.groupOrder, event.scene?.key ?? null, event.chapter, event.project?.id ?? null,
	// A duration's End date is part of its placement too (moments keep exactly their earlier signature).
	...event.date?.precision === 'period' ? [event.date.end] : []]);

function characterSummary(event: TimelineEventItem): string {
	const names = event.characters.map(ref => ref.name);
	return names.length > 2 ? `${names.slice(0, 2).join(', ')} +${names.length - 2}` : names.join(', ');
}

/** The project a Base's events belong to: the project associated with their `<project folder>/Timeline/Events`. */
export function timelineProjectFromPaths(paths: readonly string[], state: Pick<ProjectSettingsState, 'projects' | 'series'>): string | null {
	for (const path of paths) {
		const index = path.lastIndexOf(`/${TIMELINE_EVENTS_SUFFIX}/`);
		if (index < 0) continue;
		const id = projectAtPlanningFolder(state, path.slice(0, index));
		if (id) return id;
	}
	return null;
}

/**
 * The project Timeline: a read-only, derived chronology of the Base's event notes. World time spaces events by
 * Date + Time; Manuscript order places them by Scene/Chapter position. Representations change with zoom (cards →
 * compact → icon + title → icon → clusters); a minimap shows the whole range. Writes nothing: selecting an event
 * hands it to the Timeline Event Details panel, which edits the note; the view re-derives from the note's change.
 */
export class TimelineRenderer {
	readonly root: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly matchCount: HTMLElement;
	private readonly prevButton: HTMLButtonElement;
	private readonly nextButton: HTMLButtonElement;
	private readonly matchesOnlyButton: HTMLButtonElement;
	private readonly selects = new Map<FilterKey, HTMLSelectElement>();
	private readonly toolbarFit: TimelineToolbarFit;
	private readonly modeGroup: HTMLElement;
	/**
	 * The display-calendar arrow attached to World time, created the first time a model offers choices (custom
	 * calendars only), so a Standard Timeline's toolbar stays exactly as before; hidden while there are no choices.
	 */
	private calendarButton: HTMLButtonElement | null = null;
	/** Each filter's visible box and label: the box is as wide as the shown choice, the native select lies over it. */
	private readonly filterBoxes = new Map<FilterKey, { box: HTMLElement; label: HTMLElement }>();
	private readonly zoomLabel: HTMLElement;
	private readonly modeButtons = new Map<TimelineMode, HTMLButtonElement>();
	private readonly facets: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly message: HTMLElement;
	private readonly body: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly layer: HTMLElement;
	private readonly minimap: HTMLElement;
	private readonly minimapTrack: HTMLElement;
	private readonly minimapDots: HTMLElement;
	private readonly minimapWindow: HTMLElement;
	private readonly minimapTicks: HTMLElement;
	private readonly lanes: HTMLElement;
	private readonly tray: HTMLElement;
	/** Series lanes by project ID (rebuilt with the shown events; tracks redrawn with every stage frame). */
	private laneFrames = new Map<string, LaneFrame>();
	/** Events each lane shows: the shown events before the Project filter, by project. */
	private laneEvents = new Map<string, TimelineEventItem[]>();
	private laneLayouts = new Map<string, { key: string; layout: TimelineLayout; entries: Map<string, { event: TimelineEventItem; value: number }> }>();
	/** Collapsed lanes: view state only, kept per view while it lives. */
	private readonly collapsedLanes = new Set<string>();
	private lanesSeries: string | null = null;

	private model: TimelineModel | null = null;
	private mode: TimelineMode = 'world';
	private filters: TimelineFilters = { ...EMPTY_TIMELINE_FILTERS };
	/** The filter dialog's applied conditions (Character, Location), joined to the other filters by AND. Kept while the view lives. */
	private conditions: NarrativeLensQuery | null = null;
	/** The Characters and Locations the events name: the dialog's choices. */
	private chapters: TimelineFilterOption[] = [];
	private references: Record<'character' | 'location', TimelineFilterOption[]> = { character: [], location: [] };
	/** Each applied date condition as this Timeline's display calendar reads it. */
	private ranges = new Map<NarrativeLensCondition, TimelineDateRangeReading>();
	/** World time, Match all with a date range: durations count and draw only inside it. Null: their whole span, as always. */
	private clip: { from: number; to: number } | null = null;
	private readonly chapterField: TimelineChoiceField;
	private ticksCache: { model: TimelineModel | null; spans: readonly (readonly [number, number])[] } | null = null;
	private filterButton: HTMLButtonElement | null = null;
	private closeFilterDialog: (() => void) | null = null;
	private query = '';
	private matchesOnly = false;
	private activeMatch: string | null = null;
	private readonly bodies = new Map<string, { mtime: number; body: string }>();
	private searchGeneration = 0;
	/** Viewport: px per unit (day or scene) and the unit at the left edge. */
	private scale = 0;
	private start = 0;
	private needsFit = true;
	/** World time's long empty stretches (`timelineBreaks`), and every position they were found between. */
	private breaks: readonly TimelineBreak[] = NO_BREAKS;
	private points: readonly number[] = [];
	/** Whether long gaps are drawn shortened (the default) or at true scale. Kept while the view lives. */
	private shorten = true;
	private axisCache: { axis: TimelineAxis; width: number } | null = null;
	private readonly gapButton: HTMLButtonElement;
	private frame: number | null = null;
	private cues = new Map<string, { rank: number; earlier: boolean }>();
	/** Recomputed per model/filter/search change. */
	private shown: TimelineEventItem[] = [];
	private matches = new Set<string>();
	/** Search matches across every project, so lanes highlight matches while the Project filter narrows the combined Timeline. */
	private laneMatches = new Set<string>();
	/** Bumped whenever the shown events change, invalidating the cached layout. */
	private version = 0;
	private layoutCache: TimelineLayoutState | null = null;
	private facetOptions: Record<FacetKey, TimelineFilterOption[]> = { category: [], type: [], plotline: [], thread: [] };
	/** Durations the stage height has no row for (World time), listed in the tray; a signature of the last listing. */
	private durationOverflow: string[] = [];
	/** Expanded chip groups; categories start open, Type, Plotlines and Threads collapsed. */
	private readonly expanded = new Set<FacetKey>(['category']);
	/** The event the details panel shows (mirrored from the host for highlighting only). */
	private selected: string | null = null;

	constructor(parent: HTMLElement, private readonly app: App, private readonly select: (path: string) => void,
		private readonly chooseCalendar: (scaleKey: string) => void = () => {}, newEvent?: () => void, showKnowledge?: () => void,
		private readonly openFilter?: (host: HTMLElement, anchor: HTMLElement, target: TimelineFilterTarget, onclose: (focus: boolean) => void) => (() => void) | null) {
		this.root = parent.createDiv({ cls: 'saga-event-timeline' });
		const toolbar = this.root.createDiv({ cls: 'saga-et-toolbar' });
		const top = toolbar.createDiv({ cls: 'saga-et-toolbar-row' });
		if (showKnowledge) timelineViewSwitch(top, 'events', showKnowledge);
		const search = top.createDiv({ cls: 'saga-et-search' });
		iconSpan(search, 'search', 'saga-et-search-icon');
		this.searchInput = search.createEl('input', { type: 'search', attr: { placeholder: 'Search events…', 'aria-label': 'Search events' } });
		this.matchCount = search.createSpan({ cls: 'saga-et-match-count', attr: { 'aria-live': 'polite' } });
		const iconButton = (host: HTMLElement, icon: string, label: string, cls = '') => {
			const button = host.createEl('button', { cls: `clickable-icon saga-et-icon-button ${cls}`.trim(), attr: { type: 'button', 'aria-label': label } });
			setIcon(button, icon);
			return button;
		};
		this.prevButton = iconButton(search, 'chevron-up', 'Previous match');
		this.nextButton = iconButton(search, 'chevron-down', 'Next match');
		this.matchesOnlyButton = iconButton(search, 'filter', 'Show matches only');
		this.matchesOnlyButton.setAttribute('aria-pressed', 'false');
		this.searchInput.addEventListener('input', () => { this.query = this.searchInput.value; this.activeMatch = null; this.searchChanged(); });
		this.searchInput.addEventListener('keydown', event => {
			if (event.key === 'Enter') { event.preventDefault(); this.stepMatch(event.shiftKey ? -1 : 1); }
			else if (event.key === 'Escape' && this.searchInput.value) { event.preventDefault(); event.stopPropagation(); this.searchInput.value = ''; this.query = ''; this.searchChanged(); }
		});
		this.prevButton.addEventListener('click', () => this.stepMatch(-1));
		this.nextButton.addEventListener('click', () => this.stepMatch(1));
		this.matchesOnlyButton.addEventListener('click', () => {
			this.matchesOnly = !this.matchesOnly;
			this.matchesOnlyButton.setAttribute('aria-pressed', String(this.matchesOnly));
			this.matchesOnlyButton.toggleClass('is-active', this.matchesOnly);
			this.refresh();
		});

		const filters = top.createDiv({ cls: 'saga-et-filters' });
		this.toolbarFit = new TimelineToolbarFit(this.root, [top, filters]);
		// Categories are filtered by the chip row below, so the top row has no Category select.
		for (const [key, label] of [['project', 'Project']] as const) {
			// The Project filter shows only in Series scope. A native select is as wide as its longest option, so it
			// lies invisibly over a box that shows only the current choice (and sizes to it); it still takes the
			// clicks, the keyboard and opens the native list.
			const box = filters.createDiv({ cls: 'saga-et-filter is-project' });
			const shown = box.createSpan({ cls: 'saga-et-filter-label', attr: { 'aria-hidden': 'true' } });
			iconSpan(box, 'chevrons-up-down', 'saga-et-filter-chevron');
			const select = box.createEl('select', { cls: 'saga-et-filter-select saga-et-project-filter',
				attr: { 'aria-label': `Filter by ${label.toLocaleLowerCase()}` } });
			select.addEventListener('change', () => this.setFilter(key, select.value));
			this.selects.set(key, select);
			this.filterBoxes.set(key, { box, label: shown });
		}
		this.chapterField = new TimelineChoiceField(filters, { key: 'chapter', name: 'Chapter', all: 'All chapters', change: value => this.setFilter('chapter', value) });
		if (this.openFilter) {
			// The dialog treats its toggle as its own control, so a second click closes it instead of reopening it.
			const button = filters.createEl('button', { cls: 'saga-et-filter-button', attr: { type: 'button', 'aria-haspopup': 'dialog', 'aria-expanded': 'false', 'data-narrative-lens-toggle': '' } });
			iconSpan(button, 'filter', 'saga-et-filter-button-icon');
			button.createSpan({ cls: 'saga-et-filter-button-label', text: 'Filter' });
			button.createSpan({ cls: 'saga-et-filter-button-count' });
			button.addEventListener('click', () => this.toggleFilterDialog());
			this.filterButton = button;
			this.syncFilterButton();
		}

		const zoom = top.createDiv({ cls: 'saga-et-zoom' });
		iconButton(zoom, 'minus', 'Zoom out').addEventListener('click', () => this.zoomBy(1 / 1.6));
		this.zoomLabel = zoom.createSpan({ cls: 'saga-et-zoom-label', attr: { 'aria-live': 'polite' } });
		iconButton(zoom, 'plus', 'Zoom in').addEventListener('click', () => this.zoomBy(1.6));
		iconButton(zoom, 'maximize-2', 'Fit all events').addEventListener('click', () => { this.fit(); this.requestStage(); });
		this.gapButton = timelineGapButton(zoom, () => this.setShorten(!this.shorten));

		if (newEvent) {
			// Just left of the order switch, an icon button keeping its size like zoom and the switch; always the active project's Event.
			const add = top.createEl('button', { cls: 'saga-et-new-event', attr: { type: 'button', 'aria-label': 'New event in the active project' } });
			iconSpan(add, 'calendar-plus', 'saga-et-new-event-icon');
			setTooltip(add, 'New event');
			add.addEventListener('click', () => newEvent());
		}
		const modes = top.createDiv({ cls: 'saga-et-mode', attr: { role: 'group', 'aria-label': 'Timeline order' } });
		this.modeGroup = modes;
		for (const [mode, label] of [['world', 'World time'], ['manuscript', 'Manuscript order']] as const) {
			const button = modes.createEl('button', { cls: 'saga-et-mode-button', text: label, attr: { type: 'button', 'aria-pressed': 'false' } });
			button.addEventListener('click', () => this.setMode(mode));
			this.modeButtons.set(mode, button);
		}

		const second = toolbar.createDiv({ cls: 'saga-et-toolbar-row' });
		this.facets = second.createDiv({ cls: 'saga-et-facets' });
		this.summary = second.createDiv({ cls: 'saga-et-summary' });

		this.message = this.root.createDiv({ cls: 'saga-et-message' });
		this.body = this.root.createDiv({ cls: 'saga-et-body' });
		this.stage = this.body.createDiv({ cls: 'saga-et-stage', attr: { tabindex: '0', role: 'region', 'aria-label': 'Timeline. Drag or use arrow keys to pan, plus and minus to zoom, 0 to fit.' } });
		this.grid = this.stage.createDiv({ cls: 'saga-et-grid', attr: { 'aria-hidden': 'true' } });
		this.stage.createDiv({ cls: 'saga-et-axis', attr: { 'aria-hidden': 'true' } });
		this.layer = this.stage.createDiv({ cls: 'saga-et-layer' });
		this.minimap = this.body.createDiv({ cls: 'saga-et-minimap', attr: { 'aria-label': 'Timeline overview. Click or drag to move the visible range.' } });
		this.minimapTrack = this.minimap.createDiv({ cls: 'saga-et-minimap-track' });
		this.minimapDots = this.minimapTrack.createDiv({ cls: 'saga-et-minimap-dots', attr: { 'aria-hidden': 'true' } });
		this.minimapWindow = this.minimapTrack.createDiv({ cls: 'saga-et-minimap-window', attr: { 'aria-hidden': 'true' } });
		this.minimapTicks = this.minimap.createDiv({ cls: 'saga-et-minimap-ticks', attr: { 'aria-hidden': 'true' } });
		this.lanes = this.body.createDiv({ cls: 'saga-et-lanes', attr: { role: 'list', 'aria-label': 'Projects' } });
		this.tray = this.body.createDiv({ cls: 'saga-et-tray' });
		this.bindStage();
		this.bindMinimap();
		this.syncModeButtons();
	}

	dispose(): void {
		this.closeFilter(false);
		this.chapterField.dispose();
		if (this.frame !== null) window.cancelAnimationFrame(this.frame);
		this.frame = null;
		this.searchGeneration++;
		this.root.remove();
	}

	/** Replaces the whole view (toolbar included) with a message, e.g. for a Base whose project is gone. */
	showMessage(text: string): void {
		this.closeFilter(false);
		this.model = null;
		this.root.addClass('is-message');
		this.message.setText(text);
	}

	setModel(model: TimelineModel): void {
		// An edit that moves the selected event (its Date, Time, Event order, Scene…) keeps it in view. Only its own
		// placement counts: a neighbour added on the same day, or a scene inserted earlier, only nudges its spread
		// position and must not pull the viewport away from where the user is looking.
		const before = this.selected ? this.model?.events.find(event => event.path === this.selected) : undefined;
		const after = this.selected ? model.events.find(event => event.path === this.selected) : undefined;
		const moved = !!before && !!after && timelinePlacement(before) !== timelinePlacement(after)
			&& timelinePosition(before, this.mode) !== timelinePosition(after, this.mode);
		this.model = model;
		this.root.removeClass('is-message');
		this.root.toggleClass('is-empty', !model.events.length);
		this.root.toggleClass('is-series', !!model.series);
		// A long Series starts with its lanes collapsed; later collapse/expand choices are kept.
		if (model.series && this.lanesSeries !== model.series.id) {
			this.lanesSeries = model.series.id;
			this.collapsedLanes.clear();
			if (model.series.projects.length > LANES_EXPANDED_BY_DEFAULT) for (const project of model.series.projects) this.collapsedLanes.add(project.id);
		}
		this.message.setText('');
		const live = new Set(model.events.map(event => event.path));
		for (const path of [...this.bodies.keys()]) if (!live.has(path)) this.bodies.delete(path);
		this.cues = timelineReadingCues(model.events);
		this.syncCalendarOptions();
		this.syncFilterOptions();
		if (!model.events.length) this.message.setText('No timeline events yet. Add one from the menu of a text selection in a manuscript scene.');
		this.searchChanged();
		if (moved && after && timelinePosition(after, this.mode) !== null && this.scale) this.revealEvent(after.path);
	}

	/** The highlight follows at once; the host opens, retargets or closes the panel and confirms through `setSelected`. */
	private toggle(path: string): void {
		this.setSelected(this.selected === path ? null : path);
		this.select(path);
	}

	/** Highlights the event shown in the details panel (or none). */
	setSelected(path: string | null): void {
		if (path === this.selected) return;
		this.selected = path;
		if (!this.model) return;
		this.renderTray();
		this.requestStage();
	}

	/** Body text changed without a metadata change: re-run an active search against the new text. */
	bodiesChanged(): void {
		if (!this.model || !timelineSearchTokens(this.query).length) return;
		if (this.model.events.some(event => {
			const file = this.app.vault.getAbstractFileByPath(event.path);
			return file instanceof TFile && this.bodies.has(event.path) && this.bodies.get(event.path)!.mtime !== file.stat.mtime;
		})) this.searchChanged();
	}

	/** Width changes keep the left edge and scale; the first real size fits everything. */
	resized(): void {
		this.toolbarFit.update();
		this.renderMinimapDots();
		this.requestStage();
	}

	// ── Derived sets ────────────────────────────────────────────────────────

	private searchText(event: TimelineEventItem): string {
		return timelineSearchText(event, this.bodies.get(event.path)?.body ?? '');
	}

	/** Loads note bodies for search (cached by mtime) the first time a query needs them. */
	private searchChanged(): void {
		const tokens = timelineSearchTokens(this.query);
		if (tokens.length && this.model) {
			const missing = this.model.events.flatMap(event => {
				const file = this.app.vault.getAbstractFileByPath(event.path);
				return file instanceof TFile && this.bodies.get(event.path)?.mtime !== file.stat.mtime ? [file] : [];
			});
			if (missing.length) {
				const generation = ++this.searchGeneration;
				void Promise.all(missing.map(async file => {
					try { this.bodies.set(file.path, { mtime: file.stat.mtime, body: splitFrontmatter(await this.app.vault.cachedRead(file)).body }); }
					catch { this.bodies.set(file.path, { mtime: file.stat.mtime, body: '' }); }
				})).then(() => { if (generation === this.searchGeneration) this.refresh(); });
			}
		}
		this.refresh();
	}

	/**
	 * Recomputes filters, matches, the minimap and tray, then the stage. Keeps the viewport, except that a view at
	 * Fit stays at Fit: the range follows the shown events, so a filter down to one event would otherwise leave the
	 * view zoomed in on it after the filter is cleared.
	 */
	private refresh(): void {
		if (!this.model) return;
		const atFit = !this.needsFit && this.scale > 0 && this.stage.clientWidth > 0 && Math.abs(this.scale / this.fitScale() - 1) < 1e-9;
		const tokens = timelineSearchTokens(this.query);
		// Lanes show every project under the other filters; the Project filter only narrows the combined Timeline.
		const conditions = this.conditions;
		this.readRanges();
		const rangeOf = (condition: NarrativeLensCondition) => this.ranges.get(condition)?.range ?? null;
		const unprojected = this.model.events.filter(event => timelineEventPassesFilters(event, { ...this.filters, project: '' })
			&& (!conditions || timelineEventMatches(event, conditions, rangeOf, !!this.model?.storylines)));
		const filtered = this.filters.project ? unprojected.filter(event => event.project?.id === this.filters.project) : unprojected;
		const matching = new Set(tokens.length ? unprojected.filter(event => matchesTimelineSearch(this.searchText(event), tokens)).map(event => event.path) : []);
		this.matches = new Set(filtered.filter(event => matching.has(event.path)).map(event => event.path));
		this.version++;
		const only = (events: TimelineEventItem[]) => tokens.length && this.matchesOnly ? events.filter(event => matching.has(event.path)) : events;
		this.shown = sortTimelineEvents(only(filtered), this.mode);
		// Every lane shares the breaks, so the Project filter doesn't move them.
		this.points = this.mode !== 'world' ? [] : this.positioned(only(unprojected)).flatMap(({ event, value }) => timelineIsDuration(event) ? [value, this.drawn(event).end] : [value]).sort((left, right) => left - right);
		const breaks = timelineBreaks(this.points);
		this.breaks = breaks.length ? breaks : NO_BREAKS;
		this.syncGapButton();
		if (atFit) this.fit();
		this.laneEvents = new Map();
		if (this.model.series) for (const event of sortTimelineEvents(only(unprojected), this.mode)) {
			const id = event.project?.id;
			if (id) this.laneEvents.set(id, [...this.laneEvents.get(id) ?? [], event]);
		}
		this.laneMatches = matching;
		if (this.activeMatch && !this.matches.has(this.activeMatch)) this.activeMatch = null;
		this.root.toggleClass('is-searching', tokens.length > 0);
		const ordered = this.orderedMatches();
		this.matchCount.setText(tokens.length ? ordered.length
			? `${this.activeMatch ? ordered.indexOf(this.activeMatch) + 1 : 0} of ${ordered.length}` : 'No matches' : '');
		this.prevButton.disabled = this.nextButton.disabled = !ordered.length;
		this.renderFacets();
		this.renderTray();
		this.renderMinimapDots();
		this.renderLaneFrames();
		this.requestStage();
	}

	private positioned(events: readonly TimelineEventItem[] = this.shown): { event: TimelineEventItem; value: number }[] {
		return events.flatMap(event => {
			const value = timelinePosition(event, this.mode);
			return value === null ? [] : [{ event, value: this.mode === 'world' && timelineIsDuration(event) ? this.drawn(event).start : value }];
		});
	}

	/** Reads the applied date ranges on the present display calendar, and what they cut from durations (F2). */
	private readRanges(): void {
		const query = this.conditions, dates = this.model?.calendar?.dates ?? STANDARD_TIMELINE_DATES;
		this.ranges = new Map((query?.conditions ?? []).flatMap(condition => condition.kind === 'worldDate' ? [[condition, timelineDateRange(condition, dates)] as const] : []));
		const ranges = [...this.ranges.values()].flatMap(reading => reading.range ?? []);
		this.clip = this.mode === 'world' && query?.match === 'all' && ranges.length
			? { from: Math.max(...ranges.map(range => range.from)), to: Math.min(...ranges.map(range => range.to)) } : null;
	}

	/** The part of a duration World time draws: all of it, or what lies inside an applied date range. */
	private drawn(event: TimelineEventItem): { start: number; end: number; cutStart: boolean; cutEnd: boolean } {
		const { start, end } = event.date!, clip = this.clip;
		const cutStart = !!clip && start < clip.from, cutEnd = !!clip && end > clip.to;
		return { start: cutStart ? clip.from : start, end: cutEnd ? clip.to : end, cutStart, cutEnd };
	}

	/** Only how dates convert changed (a conversion was added, say): an applied range may read differently now. */
	calendarChanged(calendar: TimelineModel['calendar']): void {
		if (!this.model || !this.ranges.size) return;
		const before = JSON.stringify([...this.ranges.values()]);
		if (calendar) this.model.calendar = calendar; else delete this.model.calendar;
		this.readRanges();
		if (JSON.stringify([...this.ranges.values()]) === before) return;
		this.syncFilterButton();
		this.refresh();
	}

	/** World time's axis at the present width: shortened where `breaks` say so, else the plain linear scale. */
	private get axis(): TimelineAxis {
		const width = this.stage.clientWidth, breaks = this.shorten && this.mode === 'world' ? this.breaks : NO_BREAKS;
		if (!this.axisCache || this.axisCache.width !== width || this.axisCache.axis.breaks !== breaks) this.axisCache = { axis: new TimelineAxis(breaks, width), width };
		return this.axisCache.axis;
	}

	private syncGapButton(): void { if (syncTimelineGapButton(this.gapButton, this.breaks.length > 0, this.shorten)) this.toolbarFit.update(true); }

	/** Shortened or true scale: the same events, so a view at Fit stays at Fit and any other keeps its left edge. */
	private setShorten(shorten: boolean): void {
		const atFit = this.scale > 0 && Math.abs(this.scale / this.fitScale() - 1) < 1e-9;
		this.shorten = shorten;
		this.version++;
		this.syncGapButton();
		if (atFit) this.fit();
		this.renderMinimapDots();
		this.requestStage();
	}

	private orderedMatches(): string[] {
		return this.positioned().filter(entry => this.matches.has(entry.event.path)).map(entry => entry.event.path);
	}

	/**
	 * The timeline's range: exactly the first to the last positioned event, plus a small fixed margin (in px at
	 * Fit) so the end events aren't pressed against the edges. Nothing beyond it can be zoomed or panned to.
	 */
	private extent(): [number, number] {
		const entries = this.positioned();
		if (!entries.length) return this.mode === 'world' ? [0, 1] : [0, Math.max(1, this.model?.manuscript.scenes.length ?? 1)];
		let from = Infinity, to = -Infinity;
		for (const { value } of entries) { from = Math.min(from, value); to = Math.max(to, value); }
		// In World time a duration's end widens the timeline, so Fit shows it whole (a coarse moment's period still doesn't).
		if (this.mode === 'world') for (const { event } of entries) if (timelineIsDuration(event)) to = Math.max(to, this.drawn(event).end);
		// Series Manuscript order spans whole books (those with shown events), so each book's boundary stays in view.
		const blocks = this.mode === 'manuscript' ? this.model?.manuscript.projects : undefined;
		if (blocks) for (const { event } of entries) {
			const block = blocks.find(candidate => candidate.id === event.project?.id);
			if (block) { from = Math.min(from, block.firstScene); to = Math.max(to, block.firstScene + Math.max(1, block.sceneCount)); }
		}
		// A lone event (or one day/scene) still gets a readable span around it.
		if (to - from < 1) { const middle = (from + to) / 2; from = middle - 0.5; to = middle + 0.5; }
		const width = this.stage.clientWidth;
		const pad = this.edgePad(this.axis, from, to, width);
		return [from - pad, to + pad];
	}

	/** The time that fills the end margin at Fit. */
	private edgePad(axis: TimelineAxis, from: number, to: number, width: number): number {
		return width > EDGE_MARGIN * 4 ? EDGE_MARGIN / axis.fit(from, to, width - 2 * EDGE_MARGIN) : axis.length(from, to) * 0.04;
	}

	private fitScale(): number {
		const [from, to] = this.extent();
		return this.axis.fit(from, to, this.stage.clientWidth);
	}

	/** Fit is the farthest zoom: zooming out beyond the events only adds empty timeline. */
	private scaleLimits(): [number, number] {
		const fit = this.fitScale();
		return [fit, Math.max(fit, this.mode === 'world' ? MAX_WORLD_SCALE : MAX_MANUSCRIPT_SCALE)];
	}

	private fit(): void {
		const width = this.stage.clientWidth;
		if (!width) { this.needsFit = true; return; }
		const [from] = this.extent();
		this.scale = this.fitScale();
		this.start = from;
		this.needsFit = false;
	}

	private clampView(): void {
		const [min, max] = this.scaleLimits();
		this.scale = Math.min(max, Math.max(min, this.scale));
		const [from, to] = this.extent(), { axis } = this, width = this.stage.clientWidth;
		// Panning stops at the timeline's ends.
		this.start = width >= axis.distance(from, to, this.scale) ? from : Math.min(axis.offset(to, -width, this.scale), Math.max(from, this.start));
	}

	private zoomBy(factor: number, px = this.stage.clientWidth / 2): void {
		if (!this.scale) return;
		const unit = this.axis.offset(this.start, px, this.scale);
		this.scale *= factor;
		const [min, max] = this.scaleLimits();
		this.scale = Math.min(max, Math.max(min, this.scale));
		this.start = this.axis.offset(unit, -px, this.scale);
		this.requestStage();
	}

	private zoomToRange(from: number, to: number): void {
		const width = this.stage.clientWidth;
		this.scale = this.axis.fit(from, to, width / 1.3);
		const [min, max] = this.scaleLimits();
		this.scale = Math.min(max, Math.max(min, this.scale));
		this.start = this.axis.offset(from, (this.axis.distance(from, to, this.scale) - width) / 2, this.scale);
		this.requestStage();
	}

	private centerOn(value: number): void {
		this.start = this.axis.offset(value, -this.stage.clientWidth / 2, this.scale);
		this.requestStage();
	}

	// ── Toolbar ─────────────────────────────────────────────────────────────

	private setMode(mode: TimelineMode): void {
		if (mode === this.mode) return;
		this.mode = mode;
		this.syncModeButtons();
		this.needsFit = true;
		this.refresh();
	}

	private syncModeButtons(): void {
		for (const [mode, button] of this.modeButtons) {
			button.toggleClass('is-active', mode === this.mode);
			button.setAttribute('aria-pressed', String(mode === this.mode));
		}
		this.root.toggleClass('is-manuscript-order', this.mode === 'manuscript');
	}

	private setFilter(key: FilterKey, value: string): void {
		this.filters = { ...this.filters, [key]: value };
		const select = this.selects.get(key);
		if (select && select.value !== value) select.value = value;
		this.syncFilterBox(key);
		if (key === 'chapter') this.chapterField.set(this.chapters, value);
		// A choice's text sets its box's width, so the row may now fit, or no longer.
		this.toolbarFit.update(true);
		this.refresh();
	}

	/** The box shows the selected option's text and the accent border while a filter is set. */
	private syncFilterBox(key: FilterKey): void {
		const select = this.selects.get(key), parts = this.filterBoxes.get(key);
		if (!select || !parts) return;
		const option = Array.from(select.querySelectorAll<HTMLOptionElement>('option')).find(candidate => candidate.value === select.value);
		parts.label.setText(option?.text ?? '');
		parts.box.toggleClass('is-active', !!select.value);
		parts.box.setAttribute('title', option?.text ?? '');
	}

	// ── Filter dialog ───────────────────────────────────────────────────────

	/** `Filter · N` with the accent while conditions are applied; the tooltip lists them. */
	private syncFilterButton(): void {
		const button = this.filterButton, conditions = this.conditions?.conditions ?? [];
		if (!button) return;
		button.toggleClass('is-active', conditions.length > 0);
		button.querySelector<HTMLElement>('.saga-et-filter-button-count')?.setText(conditions.length ? `· ${conditions.length}` : '');
		const summary = conditions.map(condition => this.conditionLabel(condition)).join(' · ');
		const text = conditions.length ? `Filter: ${conditions.length > 1 ? this.conditions!.match === 'any' ? 'any of ' : 'all of ' : ''}${summary}` : 'Filter events';
		button.setAttribute('aria-label', text);
		setTooltip(button, text);
	}

	private conditionLabel(condition: NarrativeLensCondition): string {
		const { label } = narrativeLensKind(condition.kind);
		if (condition.kind === 'worldDate') {
			const reading = this.ranges.get(condition) ?? timelineDateRange(condition, this.model?.calendar?.dates ?? STANDARD_TIMELINE_DATES);
			return `${label}: ${reading.label}${reading.message ? ` (${reading.message})` : ''}`;
		}
		const storyline = narrativeLensEventStoryline(condition.kind);
		if (storyline && 'id' in condition) {
			const name = this.storylineChoices(storyline).find(option => option.value === condition.id)?.label ?? narrativeLensReferenceName(condition.id, condition.kind);
			return `${label}: ${name}${this.model?.storylines ? '' : ` (${this.storylineReason(storyline)})`}`;
		}
		if (condition.kind !== 'character' && condition.kind !== 'location') return label;
		return `${label}: ${this.references[condition.kind].find(option => option.value === condition.id)?.label ?? narrativeLensReferenceName(condition.id)}`;
	}

	/** The dialog's Plotlines or Threads: the chips' own, with "No plotline"/"No thread" always last. */
	private storylineChoices(key: 'plotline' | 'thread'): TimelineFilterOption[] {
		const records = this.model?.storylines?.[`${key}s`] ?? [];
		return timelineStorylineOptions(records, this.model?.events ?? [], `${key}s`, true);
	}

	/** Why there is nothing to filter by: Planning holds storylines only for the active project and its Series. */
	private storylineReason(key: 'plotline' | 'thread'): string {
		const series = !!this.model?.series;
		return this.model?.storylines ? `This ${series ? 'Series' : 'project'} has no ${key}s yet.`
			: `Switch to ${series ? 'a project in this Series' : 'this project'} to filter by ${key}s.`;
	}

	private applyConditions(query: NarrativeLensQuery | null): void {
		this.conditions = query?.conditions.length ? { match: query.match, conditions: query.conditions.map(condition => ({ ...condition })) } : null;
		this.readRanges();
		this.syncFilterButton();
		this.toolbarFit.update(true);
		this.refresh();
	}

	/** Another owner's Timeline in this view: its events, notes and presets are others. */
	ownerChanged(): void {
		this.closeFilter(false);
		if (this.conditions) this.applyConditions(null);
	}

	/** A renamed or moved note stays the one an applied condition names. Returns whether the events must be read again. */
	referenceRenamed(oldPath: string, path: string): boolean {
		const query = this.conditions;
		if (!query) return false;
		let changed = false;
		const conditions = query.conditions.map(condition => {
			if (condition.kind !== 'character' && condition.kind !== 'location') return condition;
			const [id = condition.id] = migrateNarrativeLensPaths(new Set([condition.id]), oldPath, path);
			if (id === condition.id) return condition;
			changed = true;
			return { ...condition, id };
		});
		// Applied without a refresh: the shown events still carry the old path until the view derives them again.
		if (changed) this.conditions = { match: query.match, conditions };
		return changed;
	}

	/** Every dated event's span in a calendar's own ticks, while the Timeline shows its events on that calendar. */
	private eventTicks(calendar: CalendarRef | null): readonly (readonly [number, number])[] {
		const scale = this.model?.calendar?.scale ?? STANDARD_GREGORIAN_SCALE;
		if (calendar ? scale.key !== calendarRefKey(calendar) : scale.calendar) return [];
		if (this.ticksCache?.model !== this.model) this.ticksCache = { model: this.model, spans: (this.model?.events ?? []).flatMap(({ date }) => date ? [[date.start * scale.ticksPerBase, date.end * scale.ticksPerBase] as const] : []) };
		return this.ticksCache.spans;
	}

	private toggleFilterDialog(): void {
		const button = this.filterButton;
		if (this.closeFilterDialog) { this.closeFilter(true); return; }
		if (!button || !this.model || !this.openFilter) return;
		const applied = () => this.conditions, events = () => this.model?.events ?? [], dates = () => this.model?.calendar?.dates ?? STANDARD_TIMELINE_DATES;
		const target: TimelineFilterTarget = {
			// Read live, for the dialog's Clear button.
			get query() { return applied(); },
			title: 'Filter events',
			description: 'Show only matching events in this timeline.',
			applyLabel: 'Apply filter',
			apply: query => this.applyConditions(query),
			clear: () => this.applyConditions(null),
			subject: {
				one: 'event', many: 'events', icon: 'calendar-range', total: events().length, kinds: this.model.series ? SERIES_TIMELINE_FILTER_KINDS : TIMELINE_FILTER_KINDS,
				// An unresolved name or a storyline has no path to search or show; its name stands for itself.
				choices: kind => {
					const storyline = narrativeLensEventStoryline(kind);
					if (storyline) return this.storylineChoices(storyline).map(({ value, label, color, detail }) =>
						({ value, label, path: label, icon: { dot: true as const, ...color ? { color } : {} }, ...detail ? { detail } : {} }));
					return kind !== 'character' && kind !== 'location' ? [] : this.references[kind].map(option =>
						({ value: option.value, label: option.label, ...option.value.startsWith('text:') ? { path: option.label, detail: 'No note' } : {} }));
				},
				unavailable: kind => {
					const storyline = narrativeLensEventStoryline(kind);
					return storyline ? this.storylineReason(storyline) : '';
				},
				count: query => {
					const ranges = new Map(query.conditions.map(condition => [condition, condition.kind === 'worldDate' ? timelineDateRange(condition, dates()).range : null] as const));
					return events().filter(event => timelineEventMatches(event, query, condition => ranges.get(condition) ?? null, !!this.model?.storylines)).length;
				},
				dates: {
					get current() { return dates().current; },
					scale: calendar => dates().scale(calendar),
					home: calendar => {
						const spans = this.eventTicks(calendar);
						return spans.length ? [Math.min(...spans.map(span => span[0])), Math.max(...spans.map(span => span[1]))] : null;
					},
					marked: (calendar, start, end) => this.eventTicks(calendar).some(span => span[0] >= start && span[0] < end),
					check: condition => {
						const { message, reversed } = timelineDateRange(condition, dates());
						return message ? { message, blocked: reversed } : null;
					},
				},
			},
		};
		this.closeFilterDialog = this.openFilter(this.root, button, target, focus => this.closeFilter(focus));
		if (this.closeFilterDialog) button.setAttribute('aria-expanded', 'true');
	}

	private closeFilter(focus: boolean): void {
		const close = this.closeFilterDialog;
		if (!close) return;
		this.closeFilterDialog = null;
		close();
		this.filterButton?.setAttribute('aria-expanded', 'false');
		if (focus) this.filterButton?.focus();
	}

	/** The display-calendar dropdown: present only when the model offers choices; the scale itself is the model's. */
	private syncCalendarOptions(): void {
		const options = this.model?.calendar?.options ?? [];
		this.root.toggleClass('has-calendar-choice', options.length > 0);
		if (!options.length && !this.calendarButton) return;
		if (!this.calendarButton) {
			// A small arrow on the World time side of the order switch; its menu opens only when clicked.
			const button = this.modeGroup.createEl('button', { cls: 'saga-et-mode-calendar', attr: { type: 'button', 'aria-haspopup': 'menu' } });
			setIcon(button, 'chevron-down');
			button.addEventListener('click', mouse => this.openCalendarMenu(mouse));
			this.calendarButton = button;
		}
		const selected = this.model?.calendar?.scale;
		const text = selected ? options.find(option => option.key === selected.key)?.name ?? selected.name : '';
		this.calendarButton.setAttribute('aria-label', text ? `Display calendar: ${text}` : 'Display calendar');
		setTooltip(this.calendarButton, text ? `World time on ${text}` : 'Display calendar');
	}

	private openCalendarMenu(mouse: MouseEvent): void {
		const calendar = this.model?.calendar;
		if (!calendar?.options.length) return;
		const menu = new Menu();
		for (const option of calendar.options) menu.addItem(item => item.setTitle(option.name).setChecked(option.key === calendar.scale.key)
			.onClick(() => { if (option.key !== calendar.scale.key) this.chooseCalendar(option.key); }));
		menu.showAtMouseEvent(mouse);
	}

	/** World ticks on the display calendar: its own divisions for a custom calendar, else the Standard ticks. */
	private worldTicks(from: number, to: number, pxPerUnit: number, minSpacing = 90) {
		const calendar = this.model?.calendar?.scale.calendar;
		return calendar ? calendarTicks(calendar, from, to, pxPerUnit, minSpacing) : timelineWorldTicks(from, to, pxPerUnit, minSpacing);
	}

	private axisTicks(axis: TimelineAxis, from: number, to: number, scale: number, minSpacing = 90) {
		return axis.ticks(from, to, scale, (start, end, px) => this.worldTicks(start, end, px, minSpacing), this.points, MAX_WORLD_SCALE);
	}

	private syncFilterOptions(): void {
		if (!this.model) return;
		const options = timelineFilterOptions(this.model.events, this.model.categories);
		const fill = (key: FilterKey, all: string, list: TimelineFilterOption[]) => {
			const select = this.selects.get(key)!;
			select.empty();
			select.createEl('option', { value: '', text: all });
			for (const option of list) select.createEl('option', { value: option.value, text: option.label });
			// A filter whose value vanished (e.g. its last event changed) resets rather than hiding everything.
			if (!list.some(option => option.value === this.filters[key])) this.filters = { ...this.filters, [key]: '' };
			select.value = this.filters[key];
			this.syncFilterBox(key);
		};
		fill('project', 'All projects', (this.model.series?.projects ?? []).map(project => ({ value: project.id, label: project.name })));
		this.chapters = options.chapters;
		if (!this.chapters.some(option => option.value === this.filters.chapter)) this.filters = { ...this.filters, chapter: '' };
		this.chapterField.set(this.chapters, this.filters.chapter);
		this.references = { character: options.characters, location: options.locations };
		this.readRanges();
		// A condition names its note as the events do now; unlike a dropdown's choice it never resets by itself.
		this.syncFilterButton();
		const storylines = this.model.storylines;
		this.facetOptions = {
			category: options.categories,
			// Offered only once some event is a duration, so a moment-only Timeline's chip row is unchanged.
			type: timelineTypeOptions(this.model.events),
			plotline: storylines ? timelineStorylineOptions(storylines.plotlines, this.model.events, 'plotlines') : [],
			thread: storylines ? timelineStorylineOptions(storylines.threads, this.model.events, 'threads') : [],
		};
		for (const key of ['type', 'plotline', 'thread'] as const) {
			if (this.filters[key] && !this.facetOptions[key].some(option => option.value === this.filters[key])) this.filters = { ...this.filters, [key]: '' };
		}
		// The category filter is the chip row's: a vanished choice resets rather than hiding everything.
		if (this.filters.category && !options.categories.some(option => option.value === this.filters.category)) this.filters = { ...this.filters, category: '' };
		this.toolbarFit.update(true);
	}

	/**
	 * The chip row: Categories, Plotlines and Threads as collapsible groups side by side. A collapsed group is one
	 * compact toggle (showing the active choice, else a count); an expanded group's chips stay on one line and
	 * scroll sideways, so many categories, Plotlines or Threads never push the timeline down.
	 */
	private renderFacets(): void {
		const scroll = new Map(Array.from(this.facets.querySelectorAll<HTMLElement>('[data-facet]'))
			.map(strip => [strip.dataset.facet, strip.scrollLeft] as const));
		this.facets.empty();
		this.renderFacet('category', 'Categories', '');
		// Moments or durations, single-select like the other groups; only when some event is a duration.
		if (this.facetOptions.type.length) this.renderFacet('type', 'Type', '');
		this.renderFacet('plotline', 'Plotlines', this.storylineReason('plotline'));
		this.renderFacet('thread', 'Threads', this.storylineReason('thread'));
		for (const strip of Array.from(this.facets.querySelectorAll<HTMLElement>('[data-facet]'))) strip.scrollLeft = scroll.get(strip.dataset.facet) ?? 0;
		for (const key of this.selects.keys()) this.syncFilterBox(key);
	}

	private renderFacet(key: FacetKey, label: string, emptyReason: string): void {
		const options = this.facetOptions[key];
		const expanded = this.expanded.has(key) && options.length > 0;
		const selected = options.find(option => option.value === this.filters[key]);
		const group = this.facets.createDiv({ cls: `saga-et-facet${expanded ? ' is-expanded' : ''}${selected ? ' is-filtered' : ''}` });
		const toggle = group.createEl('button', { cls: 'saga-et-facet-toggle', attr: { type: 'button', 'aria-expanded': String(expanded) } });
		iconSpan(toggle, expanded ? 'chevron-down' : 'chevron-right', 'saga-et-facet-chevron');
		toggle.createSpan({ cls: 'saga-et-facet-label', text: label });
		const count = options.filter(option => option.value !== TIMELINE_FILTER_NONE).length;
		// Collapsed, the toggle carries the active choice so a hidden filter is never forgotten.
		toggle.createSpan({ cls: 'saga-et-facet-badge', text: selected && !expanded ? this.chipLabel(key, selected) : String(count) });
		if (!options.length) {
			toggle.disabled = true;
			setTooltip(toggle, emptyReason);
			return;
		}
		toggle.addEventListener('click', () => {
			if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key);
			this.renderFacets();
		});
		if (!expanded) return;
		const strip = group.createDiv({ cls: 'saga-et-facet-chips', attr: { role: 'group', 'aria-label': label, 'data-facet': key } });
		// A vertical wheel scrolls the one-line strip sideways.
		strip.addEventListener('wheel', event => {
			if (strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
			event.preventDefault();
			strip.scrollLeft += event.deltaY;
		}, { passive: false });
		const chip = (value: string, text: string, option?: TimelineFilterOption) => {
			const active = this.filters[key] === value;
			const button = strip.createEl('button', { cls: `saga-et-chip${active ? ' is-active' : ''}`, attr: { type: 'button', 'aria-pressed': String(active) } });
			if (option?.icon) withColor(iconSpan(button, option.icon, 'saga-et-category-icon'), option.color);
			else if (option && key !== 'category') withColor(button.createSpan({ cls: 'saga-et-chip-dot', attr: { 'aria-hidden': 'true' } }), option.color);
			button.createSpan({ text });
			if (option?.detail) setTooltip(button, option.detail);
			else if (option && text !== option.label) setTooltip(button, option.label);
			button.addEventListener('click', () => this.setFilter(key, value === '' || active ? '' : value));
		};
		chip('', 'All');
		for (const option of options) chip(option.value, this.chipLabel(key, option), option);
	}

	private chipLabel(key: FacetKey, option: TimelineFilterOption): string {
		return key === 'category' && option.icon === MISSING_ICON ? 'Missing category' : option.label;
	}

	private stepMatch(direction: 1 | -1): void {
		const ordered = this.orderedMatches();
		if (!ordered.length) return;
		const index = this.activeMatch ? ordered.indexOf(this.activeMatch) : -1;
		const next = index < 0 ? (direction > 0 ? 0 : ordered.length - 1) : (index + direction + ordered.length) % ordered.length;
		this.activeMatch = ordered[next]!;
		this.matchCount.setText(`${next + 1} of ${ordered.length}`);
		this.revealEvent(this.activeMatch);
	}

	/** Centers an event and zooms in until it is no longer inside a cluster (or can't be separated). */
	private revealEvent(path: string): void {
		const entry = this.positioned().find(candidate => candidate.event.path === path);
		if (!entry) { this.requestStage(); return; }
		if (!this.scale) this.fit();
		this.centerOn(entry.value);
		const [, max] = this.scaleLimits();
		for (let attempt = 0; attempt < 12; attempt++) {
			const layout = this.computeLayout();
			if (!layout || !layout.layout.clusters.some(cluster => cluster.keys.includes(path)) || this.scale >= max) break;
			this.scale = Math.min(max, this.scale * 2);
			this.centerOn(entry.value);
		}
		this.requestStage();
	}

	// ── Stage ───────────────────────────────────────────────────────────────

	private requestStage(): void {
		if (this.frame !== null) return;
		this.frame = window.requestAnimationFrame(() => { this.frame = null; this.renderStage(); });
	}

	private px(value: number): number { return this.axis.distance(this.start, value, this.scale); }

	/**
	 * Rows per side the stage height allows; only icons reserve the outer cluster lanes, since only they cluster.
	 * `durations` is the px the duration rows take on the fuller side (0 without durations: exactly as before).
	 */
	private rowsFor(level: TimelineLevel, durations = 0): number {
		const half = (this.stage.clientHeight - HEADER) / 2 - STEM - (level === 'icon' ? CLUSTER_LANE : ROW_GAP) - durations;
		return 2 * Math.max(1, Math.floor((half + ROW_GAP) / (TIMELINE_LEVEL_SIZE[level].height + ROW_GAP)));
	}

	/**
	 * Layout of every shown event at the current zoom, in px from the timeline's start (not the viewport), so
	 * panning never changes a card's size. Cached until the zoom, stage height, mode or shown events change.
	 */
	private computeLayout(): TimelineLayoutState | null {
		const width = this.stage.clientWidth;
		if (!width || !this.scale) return null;
		const [from, to] = this.extent(), { axis } = this;
		const key = `${this.version}|${this.mode}|${this.scale}|${this.stage.clientHeight}|${from}|${to}|${axis.gap}`;
		if (this.layoutCache?.key === key) return this.layoutCache;
		const entries = new Map<string, { event: TimelineEventItem; value: number }>();
		const positioned = this.positioned();
		for (const entry of positioned) entries.set(entry.event.path, entry);
		// World time: durations take their own rows outside the moments' (by time overlap only); moments keep the
		// accepted layout over the height that remains. Manuscript order lays every event out as a moment.
		const world = this.mode === 'world';
		const durations = world ? layoutTimelineDurations(positioned.filter(entry => timelineIsDuration(entry.event))
			.map(entry => ({ key: entry.event.path, start: entry.value, end: this.drawn(entry.event).end })),
		(this.stage.clientHeight - HEADER) / 2 - STEM) : null;
		const band = durations ? Math.max(...durations.band) : 0;
		const items = positioned.filter(entry => !world || !timelineIsDuration(entry.event)).map(entry =>
			({ key: entry.event.path, x: axis.distance(from, entry.value, this.scale), group: timelineCategoryId(entry.event) ?? TIMELINE_FILTER_NONE }))
			.sort((left, right) => left.x - right.x);
		const layout = layoutTimeline(items, level => this.rowsFor(level, band), { min: 0, max: axis.distance(from, to, this.scale) });
		this.layoutCache = { key, layout, entries, origin: from, durations };
		const overflow = durations?.overflow ?? [];
		if (overflow.join('\n') !== this.durationOverflow.join('\n')) { this.durationOverflow = overflow; this.renderTray(); }
		return this.layoutCache;
	}

	private renderStage(): void {
		if (!this.model) return;
		const width = this.stage.clientWidth, height = this.stage.clientHeight;
		if (!width || !height) return;
		if (this.needsFit || !this.scale) this.fit();
		this.clampView();
		this.grid.empty();
		this.layer.empty();
		const axisY = HEADER + (height - HEADER) / 2;
		this.stage.setCssProps({ '--saga-et-axis': `${axisY}px` });
		this.zoomLabel.setText(`${Math.round(this.scale / this.fitScale() * 100)}%`);

		const { axis } = this, end = axis.offset(this.start, width, this.scale);
		const ticks = this.mode === 'world'
			? this.axisTicks(axis, this.start, end, this.scale)
			: timelineManuscriptTicks(this.model.manuscript, this.start, end, this.scale);
		const rooms = timelineTickLabelRoom(ticks.map(tick => ({ ...tick, value: this.px(tick.value) })), 1);
		drawTimelineBreaks(this.grid, axis, this.start, this.scale, width, { layer: this.layer, calendar: this.model.calendar?.scale, expand: () => this.setShorten(false) });
		ticks.forEach((tick, index) => {
			const x = this.px(tick.value);
			const line = this.grid.createDiv({ cls: `saga-et-tick${tick.minor ? ' is-minor' : ''}${tick.major ? ' is-major' : ''}` });
			line.setCssProps({ '--saga-et-x': `${x}px` });
			const label = line.createDiv({ cls: 'saga-et-tick-label' });
			label.createDiv({ text: tick.label });
			if (tick.sublabel) label.createDiv({ cls: 'saga-et-tick-sublabel', text: tick.sublabel });
			const room = rooms[index];
			if (room === null || room === undefined) return;
			// Clipped to the room before the next tick; the full name stays in the tooltip.
			label.addClass('is-bounded');
			label.setCssProps({ '--saga-et-label-room': `${room}px` });
			setTooltip(label, tick.sublabel ? `${tick.label}
${tick.sublabel}` : tick.label);
		});

		const computed = this.computeLayout();
		const positioned = this.positioned();
		if (!positioned.length) {
			this.layer.createDiv({ cls: 'saga-et-stage-note', text: this.shown.length
				? this.mode === 'world' ? this.shown.every(event => event.calendarExclusion) && this.model.calendar
					? `None of the shown events is on ${this.model.calendar.scale.name}.` : 'None of the shown events has a Date.'
					: 'None of the shown events is placed in the manuscript (Scene or Chapter).'
				: 'No events match the current filters.' });
		}
		this.renderAxisMarks(this.layer, positioned, width, this.matches);
		this.renderLaneTracks();
		if (!computed) return;
		const { layout, entries } = computed;
		// Layout positions are from the timeline's start; this shifts them into the viewport.
		const offset = axis.distance(computed.origin, this.start, this.scale);
		for (const item of layout.placed) {
			const entry = entries.get(item.key);
			if (!entry) continue;
			const size = TIMELINE_LEVEL_SIZE[item.level];
			const left = item.left - offset, x = item.x - offset;
			if (left > width || left + size.width < 0) continue;
			const above = item.row % 2 === 0, depth = Math.floor(item.row / 2);
			const top = above ? axisY - STEM - size.height - depth * (size.height + ROW_GAP) : axisY + STEM + depth * (size.height + ROW_GAP);
			const stem = this.layer.createDiv({ cls: `saga-et-stem${this.stateClasses(entry.event)}`, attr: { 'aria-hidden': 'true' } });
			stem.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${above ? top + size.height : axisY}px`,
				'--saga-et-height': `${above ? axisY - top - size.height : top - axisY}px` });
			withColor(stem, categoryVisual(entry.event).color);
			this.renderEvent(this.layer, entry.event, item.level, left, top, this.matches, timelineCardClamped(item));
		}
		const bands = computed.durations?.band ?? [0, 0];
		if (computed.durations) this.renderDurations(computed.durations, entries, axisY, height, width);
		for (const cluster of layout.clusters) this.renderCluster(cluster, entries, axisY, height, width, offset, bands);
		const eventCount = this.shown.length;
		const excluded = this.mode === 'world' && this.model.calendar ? this.shown.filter(event => event.calendarExclusion).length : 0;
		this.summary.setText(`${eventCount} event${eventCount === 1 ? '' : 's'}${layout.clusters.length
			? ` · ${layout.clusters.length} cluster${layout.clusters.length === 1 ? '' : 's'}` : ''}${excluded ? ` · ${excluded} not on ${this.model.calendar!.scale.name}` : ''}`);
		this.renderMinimapWindow();
	}

	/**
	 * Axis marks: every event, including clustered ones, so density stays visible. Dots that would overlap merge
	 * per search state into one mark with a hard-edged segment per color and its count; the selected event keeps
	 * its own ringed dot on top.
	 */
	private renderAxisMarks(layer: HTMLElement, positioned: readonly { event: TimelineEventItem; value: number }[], width: number,
		matches: ReadonlySet<string>, view: TimelineViewport = { start: this.start, scale: this.scale, axis: this.axis }): void {
		const px = (value: number) => view.axis.distance(view.start, value, view.scale);
		const byState = new Map<string, TimelineAxisMarkInput[]>([[' is-dimmed', []], ['', []]]);
		const selected: { event: TimelineEventItem; x: number }[] = [];
		for (const { event, value } of positioned) {
			// A duration cut at its start has no start to mark here.
			if (this.mode === 'world' && timelineIsDuration(event) && this.drawn(event).cutStart) continue;
			const x = px(value);
			if (x < -40 || x > width + 40) continue;
			const visual = categoryVisual(event);
			const state = this.stateClasses(event, matches);
			// A coarse moment's faint period bar; a duration draws its own extent instead (Batch 2's cards and bars).
			if (this.mode === 'world' && event.date && event.date.precision !== 'day' && event.date.precision !== 'period') {
				const span = px(event.date.end) - px(event.date.start);
				if (span >= 6) {
					const range = layer.createDiv({ cls: `saga-et-range${state}`, attr: { 'aria-hidden': 'true' } });
					range.setCssProps({ '--saga-et-x': `${px(event.date.start)}px`, '--saga-et-width': `${span}px` });
					withColor(range, visual.color);
				}
			}
			if (this.selected === event.path) { selected.push({ event, x }); continue; }
			const list = byState.get(state) ?? [];
			byState.set(state, list);
			list.push({ key: event.path, x, color: visual.color ?? null });
		}
		// Dimmed first, so matches draw over them; count labels skip any that would collide.
		let labelRight = -Infinity;
		const labels: { x: number; count: number; state: string }[] = [];
		for (const [state, items] of byState) for (const mark of timelineAxisMarks(items)) {
			const count = mark.keys.length;
			const size = count === 1 ? TIMELINE_AXIS_DOT : count < 5 ? TIMELINE_AXIS_DOT + 2 : TIMELINE_AXIS_DOT + 4;
			const span = mark.to - mark.from + size;
			const dot = layer.createDiv({ cls: `saga-et-dot${count > 1 ? ' is-merged' : ''}${state}`, attr: { 'aria-hidden': 'true' } });
			dot.setCssProps({ '--saga-et-x': `${(mark.from + mark.to) / 2}px`, '--saga-et-width': `${span}px`, '--saga-et-size': `${size}px` });
			if (mark.colors.length === 1) withColor(dot, mark.colors[0]!.color ?? undefined);
			else dot.setCssProps({ '--saga-et-fill': `linear-gradient(to right, ${timelineAxisSegments(mark.colors, span)
				.map(({ color, start, end }) => `${color ?? 'var(--text-faint)'} ${start.toFixed(2)}px ${end.toFixed(2)}px`).join(', ')})` });
			if (count > 1) labels.push({ x: (mark.from + mark.to) / 2, count, state });
		}
		for (const label of labels.sort((left, right) => left.x - right.x)) {
			const text = String(label.count), half = 3 + text.length * 3.5;
			if (label.x - half < labelRight + 2) continue;
			labelRight = label.x + half;
			layer.createDiv({ cls: `saga-et-dot-count${label.state}`, text, attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-et-x': `${label.x}px` });
		}
		for (const { event, x } of selected) {
			const dot = layer.createDiv({ cls: `saga-et-dot${this.stateClasses(event, matches)}`, attr: { 'aria-hidden': 'true' } });
			dot.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-width': `${TIMELINE_AXIS_DOT}px`, '--saga-et-size': `${TIMELINE_AXIS_DOT}px` });
			withColor(dot, categoryVisual(event).color);
		}
	}

	private stateClasses(event: TimelineEventItem, matches: ReadonlySet<string> = this.matches): string {
		const selected = this.selected === event.path ? ' is-selected' : '';
		if (!this.query.trim()) return selected;
		return (matches.has(event.path) ? ` is-match${this.activeMatch === event.path ? ' is-active-match' : ''}` : ' is-dimmed') + selected;
	}

	/** Middle-click still opens the note itself, in a new tab. */
	private openEvent(path: string): void {
		void this.app.workspace.openLinkText(path, '', 'tab');
	}

	/** Click (or Enter/Space) selects the event for the details panel, or closes the panel when it is already shown; middle-click opens its note in a new tab. */
	private bindOpen(element: HTMLElement, path: string): void {
		element.addEventListener('click', () => this.toggle(path));
		element.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); this.openEvent(path); } });
		element.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
		if (this.selected === path) element.setAttribute('aria-current', 'true');
	}

	/** One event at a semantic-zoom level. What happened (title) always leads; Location/Characters stay secondary. */
	private renderEvent(layer: HTMLElement, event: TimelineEventItem, level: TimelineLevel, left: number, top: number,
		matches: ReadonlySet<string> = this.matches, clamped = false): void {
		const visual = categoryVisual(event);
		const cue = this.mode === 'manuscript' ? this.cues.get(event.path) : undefined;
		// Series scope names the event's project in text only; the card keeps its category's icon and color.
		const project = this.model?.series ? event.project?.name ?? '' : '';
		const element = layer.createEl('button', { cls: `saga-et-event is-${level}${this.stateClasses(event, matches)}${cue?.earlier ? ' is-earlier' : ''}${clamped ? ' is-clamped' : ''}`,
			attr: { type: 'button', 'aria-label': [event.title, visual.name, project, eventMeta(event), eventCut(event), eventStated(event), event.location?.name ?? '', characterSummary(event)].filter(Boolean).join(', ') } });
		element.setCssProps({ '--saga-et-x': `${left}px`, '--saga-et-top': `${top}px` });
		withColor(element, visual.color);
		this.bindOpen(element, event.path);
		const icon = iconSpan(element, visual.icon, 'saga-et-category-icon');
		withColor(icon, visual.color);
		const tooltip = [event.title, project, eventMeta(event), eventCut(event), eventStated(event)].filter(Boolean).join('\n');
		if (level === 'icon') {
			setTooltip(element, tooltip);
			return;
		}
		if (level === 'short') {
			element.createSpan({ cls: 'saga-et-title', text: event.title });
			setTooltip(element, tooltip);
			return;
		}
		const text = element.createDiv({ cls: 'saga-et-text' });
		text.createDiv({ cls: 'saga-et-title', text: event.title });
		const meta = text.createDiv({ cls: 'saga-et-meta' });
		if (project) meta.createSpan({ cls: 'saga-et-project', text: project });
		cutMarker(meta, event);
		meta.createSpan({ cls: 'saga-et-when', text: eventMeta(event) });
		if (cue) {
			meta.createSpan({ cls: 'saga-et-rank', text: `#${cue.rank}`, attr: { title: `${ordinal(cue.rank)} in world time` } });
			if (cue.earlier) {
				const earlier = iconSpan(meta, 'history', 'saga-et-earlier');
				earlier.setAttribute('title', 'Earlier in world time than the event read before it');
			}
		}
		if (level !== 'card') return;
		if (event.location) {
			const row = text.createDiv({ cls: 'saga-et-context' });
			iconSpan(row, 'map-pin', 'saga-et-context-icon');
			row.createSpan({ text: event.location.name });
		}
		if (event.characters.length) {
			const row = text.createDiv({ cls: 'saga-et-context' });
			iconSpan(row, 'users', 'saga-et-context-icon');
			row.createSpan({ text: characterSummary(event) });
		}
	}

	/**
	 * World time's durations, each over exactly its span in px in its own row outside the moments. Card rows draw every
	 * duration at card height: a card (title, then `start – end · Ch.`) once the span is a compact card wide, else a
	 * tile (icon and title, the rest in its tooltip). Slim rows draw slim bars with the title in their tooltip. Two stems join its ends to the axis, with endpoint dots; the start keeps its
	 * ordinary axis mark and the end gets a hollow dot. The box is clipped to the viewport, so its title stays readable
	 * while a long duration is panned through. Selection, search and opening work as for moment cards.
	 */
	private renderDurations(durations: TimelineDurationLayout, entries: Map<string, { event: TimelineEventItem; value: number }>,
		axisY: number, height: number, width: number): void {
		const project = (event: TimelineEventItem) => this.model?.series ? event.project?.name ?? '' : '';
		for (const placement of durations.placed) {
			const event = entries.get(placement.key)?.event, date = event?.date;
			if (!event || !date) continue;
			const span = this.drawn(event), left = this.px(span.start), right = this.px(span.end);
			if (right < -2 || left > width + 2) continue;
			const kind = timelineDurationBox(durations, right - left);
			const box = kind === 'bar' ? TIMELINE_DURATION_BAR : TIMELINE_DURATION_CARD, above = placement.side === 0;
			const rowTop = above ? HEADER + 4 + placement.slot * (durations.rowHeight + TIMELINE_DURATION_GAP)
				: height - 4 - durations.rowHeight - placement.slot * (durations.rowHeight + TIMELINE_DURATION_GAP);
			// A bar sits on its row's axis side, where its stems start.
			const top = above ? rowTop + durations.rowHeight - box : rowTop, edge = above ? top + box : top;
			const visual = categoryVisual(event), state = this.stateClasses(event);
			// Where a date range cuts it, the box just ends: a stem or ring there would claim that date as its own.
			for (const [x, cut] of [[left, span.cutStart], [right, span.cutEnd]] as const) {
				if (cut || x < -2 || x > width + 2) continue;
				const stem = this.layer.createDiv({ cls: `saga-et-stem${state}`, attr: { 'aria-hidden': 'true' } });
				stem.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${above ? edge : axisY}px`, '--saga-et-height': `${Math.abs(axisY - edge)}px` });
				withColor(stem, visual.color);
				const dot = this.layer.createDiv({ cls: `saga-et-duration-end${state}`, attr: { 'aria-hidden': 'true' } });
				dot.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${edge}px` });
				withColor(dot, visual.color);
			}
			// The end's own axis mark, kept out of the merged axis marks: the start is the event.
			if (!span.cutEnd && right >= -2 && right <= width + 2) {
				const end = this.layer.createDiv({ cls: `saga-et-duration-axis-end${state}`, attr: { 'aria-hidden': 'true' } });
				end.setCssProps({ '--saga-et-x': `${right}px` });
				withColor(end, visual.color);
			}
			const shownLeft = Math.max(left, -1), shownWidth = Math.max(3, Math.min(right, width + 1) - shownLeft);
			const label = [event.title, visual.name, project(event), eventMeta(event), eventCut(event), eventStated(event), event.location?.name ?? '', characterSummary(event)].filter(Boolean).join(', ');
			const element = this.layer.createEl('button', { cls: `saga-et-event saga-et-duration ${kind === 'bar' ? 'is-duration-bar' : kind === 'tile' ? 'is-duration-card is-duration-tile' : 'is-duration-card'}${span.cutStart ? ' is-cut-start' : ''}${span.cutEnd ? ' is-cut-end' : ''}${state}`,
				attr: { type: 'button', 'aria-label': label } });
			element.setCssProps({ '--saga-et-x': `${shownLeft}px`, '--saga-et-top': `${top}px`, '--saga-et-width': `${shownWidth}px` });
			withColor(element, visual.color);
			this.bindOpen(element, event.path);
			const tooltip = [event.title, project(event), eventMeta(event), eventCut(event), eventStated(event)].filter(Boolean).join('\n');
			if (kind !== 'card') setTooltip(element, tooltip);
			if (kind === 'bar') continue;
			withColor(iconSpan(element, visual.icon, 'saga-et-category-icon'), visual.color);
			const text = element.createDiv({ cls: 'saga-et-text' });
			text.createDiv({ cls: 'saga-et-title', text: event.title });
			if (kind === 'tile') continue;
			const meta = text.createDiv({ cls: 'saga-et-meta' });
			if (project(event)) meta.createSpan({ cls: 'saga-et-project', text: project(event) });
			cutMarker(meta, event);
			meta.createSpan({ cls: 'saga-et-when', text: eventMeta(event) });
		}
	}

	/** A dense range: category composition (`⚔ 4 · ☠ 2 …`); clicking zooms into it, or lists events it can't separate. */
	private renderCluster(cluster: TimelineCluster, entries: Map<string, { event: TimelineEventItem; value: number }>, axisY: number, height: number, width: number,
		offset: number, bands: readonly [number, number] = [0, 0]): void {
		const chipLeft = cluster.left - offset;
		if (chipLeft > width || chipLeft + cluster.width < 0) return;
		const events = cluster.keys.flatMap(key => entries.get(key) ?? []);
		// The cluster lane sits just inside the duration rows (the stage's outer edge without durations).
		const top = cluster.lane === 0 ? HEADER + 4 + bands[0] : height - CLUSTER_CHIP - 4 - bands[1];
		const anchor = (cluster.from + cluster.to) / 2 - offset;
		const matched = events.some(entry => this.matches.has(entry.event.path));
		const state = this.query.trim() ? matched ? ' has-match' : ' is-dimmed' : '';
		const stem = this.layer.createDiv({ cls: `saga-et-stem is-cluster${state}`, attr: { 'aria-hidden': 'true' } });
		stem.setCssProps({ '--saga-et-x': `${anchor}px`, '--saga-et-top': `${cluster.lane === 0 ? top + CLUSTER_CHIP : axisY}px`,
			'--saga-et-height': `${cluster.lane === 0 ? axisY - top - CLUSTER_CHIP : top - axisY}px` });
		const byGroup = new Map(events.map(entry => [timelineCategoryId(entry.event) ?? TIMELINE_FILTER_NONE, entry.event] as const));
		const names = cluster.groups.map(group => `${group.count} ${byGroup.get(group.group) ? categoryVisual(byGroup.get(group.group)!).name : 'events'}`);
		const button = this.layer.createEl('button', { cls: `saga-et-cluster${state}`,
			attr: { type: 'button', 'aria-label': `${events.length} events: ${names.join(', ')}. Zoom in` } });
		button.setCssProps({ '--saga-et-x': `${chipLeft}px`, '--saga-et-top': `${top}px`, '--saga-et-width': `${cluster.width}px` });
		cluster.groups.slice(0, 3).forEach((group, index) => {
			if (index) button.createSpan({ cls: 'saga-et-cluster-sep', text: '·', attr: { 'aria-hidden': 'true' } });
			const sample = byGroup.get(group.group);
			const visual = sample ? categoryVisual(sample) : { icon: NONE_ICON };
			const part = button.createSpan({ cls: 'saga-et-cluster-part' });
			withColor(iconSpan(part, visual.icon, 'saga-et-category-icon'), 'color' in visual ? visual.color : undefined);
			part.createSpan({ text: String(group.count) });
		});
		const rest = cluster.groups.slice(3).reduce((sum, group) => sum + group.count, 0);
		if (rest) button.createSpan({ cls: 'saga-et-cluster-more', text: `+${rest}` });
		setTooltip(button, `${events.length} events in this period`);
		button.addEventListener('click', mouse => this.openCluster(events, mouse));
	}

	/** Zooms (main Timeline and lanes together) into a cluster's range, or lists events zooming can't separate. */
	private openCluster(events: readonly { event: TimelineEventItem; value: number }[], mouse: MouseEvent): void {
		const values = events.map(entry => entry.value);
		const from = Math.min(...values), to = Math.max(...values);
		const [, max] = this.scaleLimits();
		// Events at one instant can't be separated by zooming: list them instead.
		if (this.axis.length(from, to) * max < TIMELINE_LEVEL_SIZE.icon.width || this.scale >= max * 0.99) {
			const menu = new Menu();
			for (const entry of sortTimelineEvents(events.map(item => item.event), this.mode)) {
				const project = this.model?.series && entry.project ? `${entry.project.name} · ` : '';
				menu.addItem(item => item.setTitle(`${entry.title} (${project}${eventWhen(entry)})`).setIcon(categoryVisual(entry).icon)
					.onClick(() => this.toggle(entry.path)));
			}
			menu.showAtMouseEvent(mouse);
		} else this.zoomToRange(from, to);
	}

	// ── Series lanes ────────────────────────────────────────────────────────
	// Each lane is a header (collapse toggle, cover or placeholder, a name that toggles the Project filter, event
	// count) and, expanded, a compact track drawn from the combined Timeline's own viewport (`start`, `scale`) in the
	// same frame, so every lane pans and zooms with it and never scrolls on its own.

	/** Rebuilds the lane headers and track containers (with each model, filter or search change). */
	private renderLaneFrames(): void {
		this.lanes.empty();
		this.laneFrames = new Map();
		this.laneLayouts = new Map();
		const series = this.model?.series;
		if (!series) return;
		const head = this.lanes.createDiv({ cls: 'saga-et-lanes-head' });
		head.createSpan({ cls: 'saga-et-lanes-title', text: `Projects (${series.projects.length})` });
		const allCollapsed = series.projects.every(project => this.collapsedLanes.has(project.id));
		const all = head.createEl('button', { cls: 'saga-et-lanes-all', text: allCollapsed ? 'Expand all' : 'Collapse all', attr: { type: 'button' } });
		all.addEventListener('click', () => {
			for (const project of series.projects) if (allCollapsed) this.collapsedLanes.delete(project.id); else this.collapsedLanes.add(project.id);
			this.renderLaneFrames();
			this.requestStage();
		});
		const totals = new Map<string, number>();
		for (const event of this.model!.events) if (event.project) totals.set(event.project.id, (totals.get(event.project.id) ?? 0) + 1);
		for (const project of series.projects) {
			const collapsed = this.collapsedLanes.has(project.id);
			const filtered = this.filters.project === project.id;
			const root = this.lanes.createDiv({ cls: `saga-et-lane${collapsed ? ' is-collapsed' : ''}${filtered ? ' is-filtered' : ''}${this.filters.project && !filtered ? ' is-muted' : ''}`,
				attr: { role: 'listitem', 'data-project': project.id } });
			const header = root.createDiv({ cls: 'saga-et-lane-header' });
			// The whole header row collapses/expands the lane (the chevron stays the keyboard control); only the
			// project name, which toggles the Project filter, keeps its own click.
			const toggle = header.createEl('button', { cls: 'clickable-icon saga-et-lane-toggle',
				attr: { type: 'button', 'aria-expanded': String(!collapsed), 'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${project.name}` } });
			setIcon(toggle, collapsed ? 'chevron-right' : 'chevron-down');
			header.addEventListener('click', event => {
				if ((event.target as HTMLElement | null)?.closest('.saga-et-lane-name')) return;
				if (this.collapsedLanes.has(project.id)) this.collapsedLanes.delete(project.id); else this.collapsedLanes.add(project.id);
				this.renderLaneFrames();
				this.requestStage();
			});
			// Collapsed, a small cover keeps the project recognisable; expanded, the cover sits left of the lane's timeline.
			if (collapsed) this.laneCover(header, project, 'is-thumb');
			const name = header.createEl('button', { cls: 'saga-et-lane-name', text: project.name,
				attr: { type: 'button', 'aria-pressed': String(filtered) } });
			setTooltip(name, filtered ? 'Show every project' : `Show only ${project.name} in the combined timeline`);
			name.addEventListener('click', () => this.setFilter('project', filtered ? '' : project.id));
			const shown = this.laneEvents.get(project.id)?.length ?? 0, total = totals.get(project.id) ?? 0;
			const count = header.createSpan({ cls: 'saga-et-lane-count',
				text: shown === total ? `${total} event${total === 1 ? '' : 's'}` : `${shown} of ${total} events` });
			let track: HTMLElement | null = null;
			if (!collapsed) {
				const body = root.createDiv({ cls: 'saga-et-lane-body' });
				this.laneCover(body.createDiv({ cls: 'saga-et-lane-aside' }), project, 'is-large');
				track = body.createDiv({ cls: 'saga-et-lane-track', attr: { 'aria-label': `${project.name} events` } });
			}
			this.laneFrames.set(project.id, { root, track, count });
		}
	}

	/** The project's cover, or a neutral placeholder when it has none or the image can't load. */
	private laneCover(parent: HTMLElement, project: TimelineSeriesProject, size: 'is-thumb' | 'is-large'): void {
		const cover = parent.createDiv({ cls: `saga-et-lane-cover ${size}${project.cover ? '' : ' is-empty'}`, attr: { 'aria-hidden': 'true' } });
		if (!project.cover) { setIcon(cover, 'book'); return; }
		const image = cover.createEl('img', { attr: { src: project.cover, alt: '', draggable: 'false' } });
		image.addEventListener('error', () => { image.remove(); cover.addClass('is-empty'); setIcon(cover, 'book'); }, { once: true });
	}

	/**
	 * Draws every expanded lane on its own axis (`timelineLaneViewport`): the combined view fitted to the lane's
	 * width, never zoomed out beyond its whole range, clamped to its own ends, so what the combined Timeline shows of
	 * the project is always in view here too. A lane with events in view is highlighted, with the combined view's
	 * window marked.
	 */
	private renderLaneTracks(): void {
		if (!this.model?.series || !this.scale) return;
		const mainWidth = this.stage.clientWidth;
		const main = this.axis, mainFrom = this.start, mainTo = main.offset(this.start, mainWidth, this.scale);
		const [, maxScale] = this.scaleLimits();
		for (const [id, frame] of this.laneFrames) {
			const events = this.laneEvents.get(id) ?? [];
			const positioned = this.positioned(events);
			const inView = positioned.filter(entry => entry.value >= mainFrom && entry.value <= mainTo).map(entry => entry.value);
			frame.root.toggleClass('is-in-view', inView.length > 0);
			const track = frame.track;
			if (!track) continue;
			track.empty();
			const width = track.clientWidth || Math.max(1, mainWidth - LANE_COVER);
			const axisY = (track.clientHeight || LANE_HEIGHT) / 2;
			track.setCssProps({ '--saga-et-axis': `${axisY}px` });
			if (!positioned.length) {
				track.createDiv({ cls: 'saga-et-axis', attr: { 'aria-hidden': 'true' } });
				track.createDiv({ cls: 'saga-et-lane-empty', text: events.length ? 'No positioned events' : 'No events' });
				continue;
			}
			// A duration's end widens its lane's range in World time, as it does the combined Timeline's.
			const axis = new TimelineAxis(main.breaks, width);
			const [from, to] = this.laneExtent(axis, id, [...positioned.map(entry => entry.value), ...this.mode === 'world'
				? positioned.flatMap(entry => timelineIsDuration(entry.event) ? [this.drawn(entry.event).end] : []) : []], width);
			const view = { ...this.laneViewport(axis, { from, to, width, mainStart: this.start, mainScale: this.scale, mainWidth, maxScale }), axis };
			const px = (value: number) => axis.distance(view.start, value, view.scale);
			// The combined Timeline's visible window, where it overlaps this lane.
			const left = Math.max(0, px(mainFrom)), right = Math.min(width, px(mainTo));
			if (right > left) track.createDiv({ cls: 'saga-et-lane-window', attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-et-x': `${left}px`, '--saga-et-width': `${right - left}px` });
			const end = axis.offset(view.start, width, view.scale);
			drawTimelineBreaks(track, axis, view.start, view.scale, width);
			const ticks = this.mode === 'world' ? this.axisTicks(axis, view.start, end, view.scale, 110)
				: timelineManuscriptTicks(this.model.manuscript, view.start, end, view.scale, 110);
			for (const tick of ticks) {
				if (tick.minor) continue;
				const line = track.createDiv({ cls: `saga-et-tick is-lane${tick.major ? ' is-major' : ''}`, attr: { 'aria-hidden': 'true' } });
				line.setCssProps({ '--saga-et-x': `${px(tick.value)}px` });
				line.createDiv({ cls: 'saga-et-tick-label', text: tick.sublabel && this.mode === 'world' ? `${tick.label} ${tick.sublabel}` : tick.label });
			}
			track.createDiv({ cls: 'saga-et-axis', attr: { 'aria-hidden': 'true' } });
			// World time: a lane keeps its layout for moments and draws each duration only as a slim bar on its axis
			// (solid, unlike a coarse moment's faint period bar), selectable like a lane event.
			const world = this.mode === 'world';
			if (world) for (const { event } of positioned) {
				if (!timelineIsDuration(event)) continue;
				const span = this.drawn(event), barLeft = px(span.start), barRight = px(span.end);
				if (barRight < -2 || barLeft > width + 2) continue;
				const visual = categoryVisual(event);
				const bar = track.createEl('button', { cls: `saga-et-lane-duration${this.stateClasses(event, this.laneMatches)}`,
					attr: { type: 'button', 'aria-label': [event.title, visual.name, eventMeta(event)].filter(Boolean).join(', ') } });
				const shownLeft = Math.max(barLeft, -1);
				bar.setCssProps({ '--saga-et-x': `${shownLeft}px`, '--saga-et-width': `${Math.max(3, Math.min(barRight, width + 1) - shownLeft)}px` });
				withColor(bar, visual.color);
				setTooltip(bar, [event.title, eventMeta(event), eventStated(event)].filter(Boolean).join('\n'));
				this.bindOpen(bar, event.path);
			}
			this.renderAxisMarks(track, positioned, width, this.laneMatches, view);
			const key = `${this.version}|${this.mode}|${view.scale}|${from}|${to}|${axis.gap}`;
			let cached = this.laneLayouts.get(id);
			if (cached?.key !== key) {
				const entries = new Map(positioned.map(entry => [entry.event.path, entry] as const));
				const items = positioned.filter(entry => !world || !timelineIsDuration(entry.event)).map(entry => ({ key: entry.event.path, x: axis.distance(from, entry.value, view.scale),
					group: timelineCategoryId(entry.event) ?? TIMELINE_FILTER_NONE })).sort((a, b) => a.x - b.x);
				// The main Timeline's semantic zoom, within what the lane's height holds; what doesn't fit clusters.
				const rows = (level: TimelineLevel) => 2 * Math.max(1, Math.floor((axisY - LANE_STEM - LANE_LABELS + LANE_ROW_GAP)
					/ (TIMELINE_LEVEL_SIZE[level].height + LANE_ROW_GAP)));
				cached = { key, entries, layout: layoutTimeline(items, rows, { min: 0, max: axis.distance(from, to, view.scale) }, LANE_LEVELS) };
				this.laneLayouts.set(id, cached);
			}
			const offset = axis.distance(from, view.start, view.scale);
			for (const item of cached.layout.placed) {
				const entry = cached.entries.get(item.key);
				const size = TIMELINE_LEVEL_SIZE[item.level];
				const itemLeft = item.left - offset;
				if (!entry || itemLeft > width || itemLeft + size.width < 0) continue;
				const above = item.row % 2 === 0, depth = Math.floor(item.row / 2);
				const top = above ? axisY - LANE_STEM - size.height - depth * (size.height + LANE_ROW_GAP)
					: axisY + LANE_STEM + depth * (size.height + LANE_ROW_GAP);
				const stem = track.createDiv({ cls: `saga-et-stem${this.stateClasses(entry.event, this.laneMatches)}`, attr: { 'aria-hidden': 'true' } });
				stem.setCssProps({ '--saga-et-x': `${item.x - offset}px`, '--saga-et-top': `${above ? top + size.height : axisY}px`,
					'--saga-et-height': `${above ? axisY - top - size.height : top - axisY}px` });
				withColor(stem, categoryVisual(entry.event).color);
				this.renderEvent(track, entry.event, item.level, itemLeft, top, this.laneMatches, timelineCardClamped(item));
			}
			for (const cluster of cached.layout.clusters) {
				const members = cluster.keys.flatMap(clusterKey => cached.entries.get(clusterKey) ?? []);
				const anchor = (cluster.from + cluster.to) / 2 - offset;
				if (anchor < -60 || anchor > width + 60) continue;
				const lead = members.find(entry => (timelineCategoryId(entry.event) ?? TIMELINE_FILTER_NONE) === cluster.groups[0]?.group)?.event;
				const visual = lead ? categoryVisual(lead) : { icon: NONE_ICON };
				const matched = members.some(entry => this.laneMatches.has(entry.event.path));
				const state = this.query.trim() ? matched ? ' has-match' : ' is-dimmed' : '';
				const chip = track.createEl('button', { cls: `saga-et-cluster is-lane${state}`,
					attr: { type: 'button', 'aria-label': `${members.length} events. Zoom in` } });
				chip.setCssProps({ '--saga-et-x': `${anchor}px`, '--saga-et-top': `${axisY - LANE_CLUSTER / 2}px` });
				withColor(iconSpan(chip, visual.icon, 'saga-et-category-icon'), 'color' in visual ? visual.color : undefined);
				chip.createSpan({ text: String(members.length) });
				setTooltip(chip, `${members.length} events in this period`);
				chip.addEventListener('click', mouse => this.openCluster(members, mouse));
			}
		}
	}

	/**
	 * A lane's own range: its events plus a small margin, or in Series Manuscript order its project's whole block.
	 * A lone event (or one day/scene) still gets a readable span.
	 */
	/** `timelineLaneViewport` on an axis with breaks: the same rules, measured in px, since a break has no fixed length in time. */
	private laneViewport(axis: TimelineAxis, input: Parameters<typeof timelineLaneViewport>[0]): { start: number; scale: number } {
		if (!axis.breaks.length) return timelineLaneViewport(input);
		const { from, to, width } = input, fit = axis.fit(from, to, width);
		const scale = Math.min(Math.max(input.mainScale * width / Math.max(input.mainWidth, 1), fit), Math.max(fit, input.maxScale));
		if (width >= axis.distance(from, to, scale) - 1e-6) return { start: from, scale };
		const center = this.axis.offset(input.mainStart, input.mainWidth / 2, input.mainScale);
		return { start: Math.min(axis.offset(to, -width, scale), Math.max(from, axis.offset(center, -width / 2, scale))), scale };
	}

	private laneExtent(axis: TimelineAxis, projectId: string, values: readonly number[], width: number): [number, number] {
		let from = Math.min(...values), to = Math.max(...values);
		const block = this.mode === 'manuscript' ? this.model?.manuscript.projects?.find(candidate => candidate.id === projectId) : undefined;
		if (block) { from = Math.min(from, block.firstScene); to = Math.max(to, block.firstScene + Math.max(1, block.sceneCount)); }
		if (to - from < 1) { const middle = (from + to) / 2; from = middle - 0.5; to = middle + 0.5; }
		const pad = this.edgePad(axis, from, to, width);
		return [from - pad, to + pad];
	}

	private bindStage(): void {
		let drag: { pointer: number; x: number; start: number } | null = null;
		this.stage.addEventListener('pointerdown', event => {
			if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
			drag = { pointer: event.pointerId, x: event.clientX, start: this.start };
			this.stage.setPointerCapture(event.pointerId);
			this.stage.addClass('is-dragging');
		});
		this.stage.addEventListener('pointermove', event => {
			if (!drag || event.pointerId !== drag.pointer || !this.scale) return;
			this.start = this.axis.offset(drag.start, drag.x - event.clientX, this.scale);
			this.requestStage();
		});
		const end = (event: PointerEvent) => {
			if (!drag || event.pointerId !== drag.pointer) return;
			drag = null;
			this.stage.removeClass('is-dragging');
		};
		this.stage.addEventListener('pointerup', end);
		this.stage.addEventListener('pointercancel', end);
		this.stage.addEventListener('wheel', event => {
			if (!this.scale) return;
			event.preventDefault();
			const rect = this.stage.getBoundingClientRect();
			// Pinch and Ctrl/Cmd + wheel zoom at the pointer; otherwise the wheel pans horizontally.
			if (event.ctrlKey || event.metaKey) this.zoomBy(Math.exp(-event.deltaY * 0.0025), event.clientX - rect.left);
			else {
				this.start = this.axis.offset(this.start, Math.abs(event.deltaX) > Math.abs(event.deltaY) ? event.deltaX : event.deltaY, this.scale);
				this.requestStage();
			}
		}, { passive: false });
		this.stage.addEventListener('keydown', event => {
			if (event.target !== this.stage || !this.scale) return;
			const step = this.stage.clientWidth * 0.15;
			if (event.key === 'ArrowLeft') this.start = this.axis.offset(this.start, -step, this.scale);
			else if (event.key === 'ArrowRight') this.start = this.axis.offset(this.start, step, this.scale);
			else if (event.key === '+' || event.key === '=') { this.zoomBy(1.6); event.preventDefault(); return; }
			else if (event.key === '-') { this.zoomBy(1 / 1.6); event.preventDefault(); return; }
			else if (event.key === '0') this.fit();
			else return;
			event.preventDefault();
			this.requestStage();
		});
	}

	// ── Minimap and tray ────────────────────────────────────────────────────

	private bindMinimap(): void {
		let pointer: number | null = null;
		const moveTo = (clientX: number) => {
			const rect = this.minimapTrack.getBoundingClientRect();
			if (!rect.width || !this.scale) return;
			const [from, to] = this.extent(), { axis } = this, fit = this.fitScale();
			this.centerOn(axis.offset(from, (clientX - rect.left) / rect.width * axis.distance(from, to, fit), fit));
		};
		this.minimapTrack.addEventListener('pointerdown', event => {
			if (event.button !== 0) return;
			pointer = event.pointerId;
			this.minimapTrack.setPointerCapture(event.pointerId);
			moveTo(event.clientX);
		});
		this.minimapTrack.addEventListener('pointermove', event => { if (event.pointerId === pointer) moveTo(event.clientX); });
		const end = (event: PointerEvent) => { if (event.pointerId === pointer) pointer = null; };
		this.minimapTrack.addEventListener('pointerup', end);
		this.minimapTrack.addEventListener('pointercancel', end);
	}

	/** Where a position lies in the minimap, as a share of it: the whole timeline as Fit draws it, its breaks included. */
	private minimapShare(): (value: number) => number {
		const [from, to] = this.extent(), { axis } = this, fit = this.fitScale(), total = axis.distance(from, to, fit);
		return value => axis.distance(from, value, fit) / total;
	}

	private renderMinimapDots(): void {
		this.minimapDots.empty();
		this.minimapTicks.empty();
		if (!this.model) return;
		const [from, to] = this.extent(), { axis } = this, share = this.minimapShare();
		for (const gap of axis.breaks) this.minimapDots.createDiv({ cls: 'saga-et-minimap-break' })
			.setCssProps({ '--saga-et-left': `${share(gap.from) * 100}%`, '--saga-et-width': `${(share(gap.to) - share(gap.from)) * 100}%` });
		const positioned = this.positioned();
		// World time: each duration is a thin line over its range, above or below the centre by its row's side (rows depend
		// only on chronology and filters, so the minimap needs no stage layout), a little farther out for later rows.
		const durations = this.mode === 'world' ? positioned.filter(entry => timelineIsDuration(entry.event)) : [];
		const rows = timelineDurationRows(durations.map(entry => ({ key: entry.event.path, start: entry.value, end: this.drawn(entry.event).end })));
		for (const { event } of durations) {
			const row = rows.get(event.path) ?? 0, part = this.drawn(event);
			const line = this.minimapDots.createDiv({ cls: `saga-et-minimap-duration${row % 2 ? ' is-below' : ''}${this.stateClasses(event)}` });
			line.setCssProps({ '--saga-et-left': `${share(part.start) * 100}%`, '--saga-et-width': `${(share(part.end) - share(part.start)) * 100}%`,
				'--saga-et-offset': `${6 + Math.min(2, Math.floor(row / 2)) * 4}px` });
			withColor(line, categoryVisual(event).color);
		}
		for (const { event, value } of positioned) {
			if (this.mode === 'world' && timelineIsDuration(event)) continue;
			const dot = this.minimapDots.createDiv({ cls: `saga-et-minimap-dot${this.stateClasses(event)}` });
			dot.setCssProps({ '--saga-et-left': `${share(value) * 100}%` });
			withColor(dot, categoryVisual(event).color);
		}
		const width = this.minimapTrack.clientWidth || this.stage.clientWidth;
		if (!width) return;
		// The minimap's own px per unit, where it runs at true scale.
		const scale = axis.fit(from, to, this.stage.clientWidth) * width / Math.max(this.stage.clientWidth, 1);
		const ticks = this.mode === 'world'
			? this.axisTicks(axis, from, to, scale, 80)
			: timelineManuscriptTicks(this.model.manuscript, from, to, scale, 80);
		for (const tick of ticks) {
			this.minimapTicks.createDiv({ cls: 'saga-et-minimap-tick', text: tick.label })
				.setCssProps({ '--saga-et-left': `${share(tick.value) * 100}%` });
		}
	}

	private renderMinimapWindow(): void {
		const share = this.minimapShare();
		const left = Math.max(0, share(this.start)), right = Math.min(1, share(this.axis.offset(this.start, this.stage.clientWidth, this.scale)));
		this.minimapWindow.setCssProps({ '--saga-et-left': `${left * 100}%`, '--saga-et-width': `${Math.max(0, right - left) * 100}%` });
	}

	/** Events the current mode can't position: undated (World time) or outside the manuscript (Manuscript order). */
	private renderTray(): void {
		this.tray.empty();
		// World time: durations the stage height has no row for are listed (and selectable) here, never hidden silently.
		const crowded = this.mode === 'world' && this.durationOverflow.length
			? this.shown.filter(event => this.durationOverflow.includes(event.path)) : [];
		if (crowded.length) this.trayGroup(`Durations without room (${crowded.length})`, crowded);
		const unplaced = this.shown.filter(event => timelinePosition(event, this.mode) === null);
		if (!unplaced.length) return;
		// World time: events another calendar holds, with no valid conversion to the display calendar, are listed
		// apart with the reason, so they are disclosed rather than mistaken for undated ones.
		const world = this.mode === 'world';
		const excluded = world ? unplaced.filter(event => event.calendarExclusion) : [];
		const undated = world ? unplaced.filter(event => !event.calendarExclusion) : unplaced;
		if (undated.length) this.trayGroup(`${world ? 'Undated' : 'Not placed in the manuscript'} (${undated.length})`, undated);
		if (excluded.length) this.trayGroup(`Not on ${this.model?.calendar?.scale.name ?? 'this calendar'} (${excluded.length})`, excluded, true);
	}

	private trayGroup(title: string, events: readonly TimelineEventItem[], reasons = false): void {
		this.tray.createDiv({ cls: 'saga-et-tray-title', text: title });
		const list = this.tray.createDiv({ cls: 'saga-et-tray-list' });
		for (const event of events) {
			const visual = categoryVisual(event);
			const chip = list.createEl('button', { cls: `saga-et-tray-item${this.stateClasses(event)}`, attr: { type: 'button' } });
			withColor(iconSpan(chip, visual.icon, 'saga-et-category-icon'), visual.color);
			chip.createSpan({ cls: 'saga-et-title', text: event.title });
			const meta = [this.model?.series ? event.project?.name ?? '' : '', eventMeta(event)].filter(Boolean).join(' · ');
			if (meta) chip.createSpan({ cls: 'saga-et-meta', text: meta });
			if (reasons && event.calendarExclusion) setTooltip(chip, event.calendarExclusion);
			this.bindOpen(chip, event.path);
		}
	}
}

function ordinal(value: number): string {
	const suffix = value % 100 >= 11 && value % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][value % 10] ?? 'th';
	return `${value}${suffix}`;
}

/** The Series a Series Base shows: its configured Series, else the Series of its events' projects, else the active project's. */
export function timelineSeriesFromPaths(paths: readonly string[], state: Pick<ProjectSettingsState, 'projects' | 'series'>): string | null {
	for (const path of paths) {
		const id = timelineProjectFromPaths([path], state);
		const seriesId = id ? state.projects.find(project => project.id === id)?.seriesId : null;
		if (seriesId) return seriesId;
	}
	return null;
}

/**
 * Registers Saga's project "Timeline" and "Series timeline" Bases views, guarded like the Plotline timeline and
 * Story structure: Obsidian < 1.10 has no Bases API, and `registerBasesView` returns false when Bases is disabled.
 * The class lives inside the guard because `BasesView` is undefined on older Obsidian. Both views share one class
 * and one renderer; the Series view derives the same model over every member project, plus its lanes.
 */
export function registerTimelineView(plugin: Plugin, host: TimelineViewHost): boolean {
	if (requireApiVersion('1.10.0')) {
		class TimelineView extends BasesView {
			readonly type: string;
			private readonly renderer: TimelineRenderer;
			private signature = '';
			private timer: number | null = null;
			/** Ordered manuscript scene paths per root; a root is dropped on any create/delete/rename inside it. */
			private scenes = new Map<string, string[]>();
			/** Cover image paths the last Series derivation showed; a change to one re-derives. */
			private covers = new Set<string>();
			private readonly resize = new ResizeObserver(() => this.renderer.resized());
			/** The project or Series this view shows: whose display calendar and filter presets it uses. */
			private calendarOwner: TimelineCalendarOwner | null = null;

			constructor(controller: QueryController, containerEl: HTMLElement, private readonly scope: TimelineScope) {
				super(controller);
				this.type = scope === 'series' ? SERIES_TIMELINE_VIEW : TIMELINE_VIEW;
				const showKnowledge = host.showKnowledge, knowledge = showKnowledge && host.knowledgeAvailable?.()
					? () => showKnowledge(containerEl, { project: this.config?.get(PLOTLINE_BASE_PROJECT_KEY), series: this.config?.get(SERIES_TIMELINE_BASE_KEY) }) : undefined;
				this.renderer = new TimelineRenderer(containerEl, this.app, path => host.selectEvent(path, scope),
					key => { if (this.calendarOwner) host.calendarChoices?.set(this.calendarOwner, key); }, host.newEvent, knowledge,
					host.openFilter && ((container, anchor, target, onclose) => this.calendarOwner ? host.openFilter!(container, anchor, this.calendarOwner, target, onclose) : null));
			}

			onload(): void {
				this.register(host.subscribe(() => this.schedule()));
				// Only Planning emits that changed storyline inputs arrive (`subscribeStorylines`), coalesced and signature
				// checked. Both scopes listen: the Series view's storyline filters follow Planning's Series derivation.
				this.register(host.subscribeStorylines(() => this.schedule()));
				this.register(host.subscribeSelection(() => this.renderer.setSelected(host.selectedEvent())));
				if (host.calendarChoices) this.register(host.calendarChoices.subscribe(() => this.schedule()));
				this.renderer.setSelected(host.selectedEvent());
				const touched = (path: string) => {
					let changed = this.covers.has(configuredPathKey(path).toLocaleLowerCase());
					for (const root of [...this.scenes.keys()]) if (configuredPathContains(root, path)) { this.scenes.delete(root); changed = true; }
					if (changed) this.schedule();
				};
				this.registerEvent(this.app.vault.on('create', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('delete', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('rename', (file, oldPath) => {
					touched(oldPath); touched(file.path);
					if (this.renderer.referenceRenamed(oldPath, file.path)) this.schedule();
				}));
				this.resize.observe(this.renderer.root);
			}
			onunload(): void {
				this.resize.disconnect();
				if (this.timer !== null) window.clearTimeout(this.timer);
				this.timer = null;
				this.renderer.dispose();
			}
			onDataUpdated(): void { this.schedule(); }

			/** Base results and settings changes arrive in bursts; coalesce them into one derivation. */
			private schedule(): void {
				if (this.timer !== null) return;
				this.timer = window.setTimeout(() => { this.timer = null; this.derive(); }, 150);
			}

			private scenePaths(root: string): string[] {
				let paths = this.scenes.get(root);
				if (!paths) { paths = manuscriptScenePaths(this.app, root); this.scenes.set(root, paths); }
				return paths;
			}

			private manuscriptOf(project: SagaProject): TimelineManuscript {
				const root = normalizeConfiguredRoot(project.manuscriptRoot) ?? null;
				return timelineManuscript(root, root ? this.scenePaths(root) : []);
			}

			private inputs(files: readonly TFile[]): TimelineEventInput[] {
				return files.map(file => ({ path: file.path, title: file.basename, frontmatter: this.app.metadataCache.getFileCache(file)?.frontmatter }));
			}

			private message(text: string): void {
				if (this.signature !== text) { this.signature = text; this.renderer.showMessage(text); }
			}

			/** Only re-renders when the derived model changed; otherwise an active search re-checks edited bodies. */
			/**
			 * The display calendar for this owner's events, or null when calendars play no part (no host choice store,
			 * Standard-only owners): then the Standard reading runs exactly as before.
			 */
			private calendar(owner: TimelineCalendarOwner, inputs: readonly TimelineEventInput[]) {
				if (this.calendarOwner && (this.calendarOwner.kind !== owner.kind || this.calendarOwner.id !== owner.id)) this.renderer.ownerChanged();
				this.calendarOwner = owner;
				if (!host.calendarChoices) return null;
				const settings = host.settings(), frontmatters = inputs.map(input => input.frontmatter);
				if (!timelineCalendarsRelevant(settings, owner, frontmatters)) return null;
				return timelineCalendarView(settings, owner, frontmatters, host.calendarChoices.get(owner));
			}

			private apply(model: TimelineModel, extra: unknown): void {
				const signature = JSON.stringify([model.events, model.categories, model.manuscript.chapters, model.manuscript.scenes.length,
					model.manuscript.projects, model.storylines, model.series, extra]);
				if (signature === this.signature) { this.renderer.calendarChanged(model.calendar); this.renderer.bodiesChanged(); return; }
				this.signature = signature;
				this.renderer.setModel(model);
			}

			/** Derived from the query result, metadata cache, catalog and manuscript; re-rendered only when that changed. */
			private derive(): void {
				if (!this.data) return;
				const files = this.data.data.map(entry => entry.file).filter(file => file.extension.toLocaleLowerCase() === 'md');
				if (this.scope === 'series') { this.deriveSeries(files); return; }
				const settings = host.settings();
				const stored = this.config?.get(PLOTLINE_BASE_PROJECT_KEY);
				const projectId = typeof stored === 'string' && stored ? stored
					: timelineProjectFromPaths(files.map(file => file.path), settings) ?? settings.activeProjectId;
				const project = projectId ? settings.projects.find(record => record.id === projectId) : undefined;
				if (!project) {
					this.message(projectId ? 'This Base belongs to a Saga project that no longer exists.' : 'Choose a Saga project to see its timeline.');
					return;
				}
				const manuscript = this.manuscriptOf(project);
				const categories = effectiveTimelineCategories(settings, project.id);
				const planning = host.storylines(project.id);
				const storyline = ({ id, name, color, detail }: TimelineStoryline): TimelineStoryline => ({ id, name, color, ...(detail ? { detail } : {}) });
				const storylines = planning ? { plotlines: planning.plotlines.map(storyline), threads: planning.threads.map(storyline) } : null;
				const inputs = this.inputs(files), calendar = this.calendar({ kind: 'project', id: project.id }, inputs);
				const events = timelineEventItems(inputs, {
					categories, manuscript, storylines: planning,
					resolveLink: (target, source) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null,
					...calendar ? { calendar: calendar.placer } : {}, cut: host.cut?.() ?? null,
				});
				this.apply({ events, categories, manuscript, storylines, ...calendar ? { calendar: { scale: calendar.selected, options: calendar.options, dates: calendar.dates } } : {} },
					calendar?.signature ?? null);
			}

			/**
			 * The Series Timeline: every current member's events (the Base's query result, grouped by the associated
			 * project folder each lives in), one shared axis, the Series category catalog, a lane per member in
			 * Series order. Events of a project that isn't a current member are left out. Nothing is stored.
			 */
			private deriveSeries(files: readonly TFile[]): void {
				const settings = host.settings();
				const stored = this.config?.get(SERIES_TIMELINE_BASE_KEY);
				const active = settings.activeProjectId ? settings.projects.find(project => project.id === settings.activeProjectId) : undefined;
				const seriesId = typeof stored === 'string' && stored ? stored
					: timelineSeriesFromPaths(files.map(file => file.path), settings) ?? active?.seriesId ?? null;
				const series = seriesId ? settings.series.find(record => record.id === seriesId) : undefined;
				this.covers = new Set();
				if (!series) {
					this.message(seriesId ? 'This Base belongs to a Saga Series that no longer exists.' : 'Choose a Saga Series to see its timeline.');
					return;
				}
				const members = orderedSeriesProjects(settings.projects, series.id);
				if (!members.length) { this.message(`${series.name} has no projects yet.`); return; }
				const byProject = new Map<string, TFile[]>();
				for (const file of files) {
					const id = timelineProjectFromPaths([file.path], settings);
					if (id) byProject.set(id, [...byProject.get(id) ?? [], file]);
				}
				const categories = effectiveTimelineCategories(settings, members[0]!.id);
				// Series storylines: each member scene's links resolve against that member's own Plotlines/Threads
				// (persisted `saga-scene-threads`, no Canvas read); a scene outside the member's manuscript has none.
				const planning = host.seriesStorylines?.(series.id) ?? null;
				const memberInputs = new Map(members.map(project => [project.id, this.inputs(byProject.get(project.id) ?? [])] as const));
				const calendar = this.calendar({ kind: 'series', id: series.id }, [...memberInputs.values()].flat());
				const { events, manuscript } = timelineSeriesEventItems(members.map((project, order) => {
					const own = this.manuscriptOf(project);
					const scene = (path: string) => own.sceneIndex.has(path) ? planning?.sceneStorylines(project.id, path) : undefined;
					return {
						project: { id: project.id, name: project.name, order },
						inputs: memberInputs.get(project.id) ?? [],
						manuscript: own,
						storylines: planning && {
							scenePlotlines: (path: string) => scene(path)?.plotlines ?? [],
							sceneThreads: (path: string) => scene(path)?.threads ?? [],
						},
					};
				}), { categories, resolveLink: (target, source) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null,
					...calendar ? { calendar: calendar.placer } : {}, cut: host.cut?.() ?? null });
				const projects = members.map(project => {
					const configured = normalizeCoverImagePath(project.coverImage);
					if (configured) this.covers.add(configured.toLocaleLowerCase());
					const file = projectCoverFile(this.app, project);
					return { id: project.id, name: project.name, cover: file ? this.app.vault.getResourcePath(file) : null };
				});
				const storylines = planning && { plotlines: planning.plotlines, threads: planning.threads };
				this.apply({ events, categories, manuscript, storylines, series: { id: series.id, name: series.name, projects },
					...calendar ? { calendar: { scale: calendar.selected, options: calendar.options, dates: calendar.dates } } : {} }, calendar?.signature ?? null);
			}
		}

		const project = plugin.registerBasesView(TIMELINE_VIEW, {
			name: 'Timeline',
			icon: 'calendar-range',
			factory: (controller, containerEl) => new TimelineView(controller, containerEl, 'project'),
		});
		const series = plugin.registerBasesView(SERIES_TIMELINE_VIEW, {
			name: 'Series timeline',
			icon: 'library',
			factory: (controller, containerEl) => new TimelineView(controller, containerEl, 'series'),
		});
		return project && series;
	}
	return false;
}
