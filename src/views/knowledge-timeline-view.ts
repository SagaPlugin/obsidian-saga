import { BasesView, Menu, Notice, requireApiVersion, setIcon, setTooltip, TFile, TFolder, type QueryController, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { configuredPathKey, orderedSeriesProjects } from '../core/projects';
import {
	createTimelineBaseOnRequest, KNOWLEDGE_TIMELINE_VIEW, PROJECT_TIMELINE_BASE_FILE, SERIES_TIMELINE_BASE_KEY, seriesTimelineBasePath,
} from '../timeline/timeline-base';
import { PLOTLINE_BASE_PROJECT_KEY } from '../planning/storylines/planning-plotline-base';
import { calendarTicks } from '../timeline/calendar/calendar-arithmetic';
import { timelineCalendarsRelevant } from '../timeline/calendar/calendar-chronology';
import {
	layoutTimeline, TIMELINE_AXIS_DOT, TIMELINE_FILTER_NONE, TIMELINE_LEVEL_SIZE, timelineAxisMarks, timelineAxisSegments, timelineCategoryId,
	timelineManuscriptTicks, timelineTickLabelRoom, timelineWorldTicks, type TimelineCluster, type TimelineEventItem, type TimelineLayout,
	type TimelineLevel, type TimelineMode, type TimelineScope,
} from '../timeline/timeline-view-model';
import { categoryVisual, cutMarker, drawTimelineBreaks, eventCut, eventMeta, iconSpan, syncTimelineGapButton, timelineCardClamped, timelineGapButton, timelineViewSwitch, withColor } from './timeline-view';
import { TimelineAxis, timelineBreaks, type TimelineBreak } from '../timeline/timeline-axis';
import { TimelineToolbarFit } from './timeline-toolbar-fit';
import { TimelineChoiceField } from './timeline-choice-field';
import { KnowledgeConsumer, type KnowledgeReadout } from '../planning/knowledge/knowledge-consumer';
import { knowledgeConcernsProject } from '../planning/knowledge/knowledge-filter';
import { storylineChoices, storylineItems } from '../planning/knowledge/knowledge-assignment';
import { issue, titleOf } from '../planning/knowledge/knowledge-controls';
import { sameOwner, type KnowledgeItem } from '../planning/knowledge/knowledge-model';
import {
	enableKnowledgeTimelineView, isBaseFile, knowledgeBindingKey, knowledgeTimelineBinding, planKnowledgeViewEntry, timelineViewName, type KnowledgeTimelineBinding,
	type KnowledgeTimelineBindingResult,
} from '../planning/knowledge/knowledge-timeline-base';
import {
	KNOWLEDGE_TRAY_GROUPS, knowledgeEventAt, knowledgeTimelinePresentation, type KnowledgeCard, type KnowledgeLane, type KnowledgeLaneMark, type KnowledgeResolver,
	type KnowledgeTimelinePresentation, type KnowledgeTrayEntry, type KnowledgeTrayGroup,
} from '../planning/knowledge/knowledge-timeline-model';
import type { KnowledgeChronology } from '../planning/knowledge/knowledge-chronology';

/** What the view needs beyond the plugin: the Timeline's Event Details selection, as the Timeline view uses it. */
export interface KnowledgeTimelineHost {
	plugin: SagaPlugin;
	links: KnowledgeTimelineLinks;
	selectEvent: (path: string, scope: TimelineScope) => void;
	selectedEvent: () => string | null;
	subscribeSelection: (listener: () => void) => () => void;
}

/** A live Knowledge view, as **Show on Timeline** finds it. */
export interface KnowledgeTimelineInstance {
	basePath(): string | null;
	binding(): KnowledgeTimelineBinding | null;
	visible(): boolean;
	leaf(): WorkspaceLeaf | null;
	focusItem(itemId: string): void;
}

/**
 * The Knowledge views alive in this session and one pending item focus. **Show on Timeline** focuses a visible view of
 * the same Base and owner directly; otherwise it opens the Base on the Knowledge entry, and the view that loads there
 * takes the pending item only after it has validated the same binding.
 */
export class KnowledgeTimelineLinks {
	private readonly instances = new Set<KnowledgeTimelineInstance>();
	private pending: { basePath: string; kind: 'project' | 'series'; id: string; itemId: string } | null = null;
	add(instance: KnowledgeTimelineInstance): () => void { this.instances.add(instance); return () => { this.instances.delete(instance); }; }
	live(): readonly KnowledgeTimelineInstance[] { return [...this.instances]; }
	request(basePath: string, kind: 'project' | 'series', id: string, itemId: string): void { this.pending = { basePath, kind, id, itemId }; }
	claim(instance: KnowledgeTimelineInstance): string | null {
		const pending = this.pending, binding = instance.binding();
		if (!pending || !binding || pending.basePath !== instance.basePath() || binding.kind !== pending.kind || binding.id !== pending.id) return null;
		this.pending = null;
		return pending.itemId;
	}
	clear(): void { this.pending = null; this.instances.clear(); }
}

// Stage geometry (px), from the Timeline: a tick header, Event cards above the axis, then one lane per row below it.
const HEADER = 46;
const STEM = 18;
const ROW_GAP = 8;
const AXIS = 214;
const LANE_TOP = 12;
const LANE_HEIGHT = 28;
const LANE_BOTTOM = 16;
const CLUSTER_CHIP = 36;
const EDGE_MARGIN = 36;
const MAX_WORLD_SCALE = 3200;
const NO_BREAKS: readonly TimelineBreak[] = [];
const MAX_MANUSCRIPT_SCALE = 900;
const NONE_ICON = 'circle-dashed';

type FilterKey = 'item' | 'character' | 'plotline' | 'thread';
type FacetKey = Exclude<FilterKey, 'character'>;
interface Option { value: string; label: string; color?: string | null }
/**
 * Lane colours, in order: the theme's own named colours, so learners and items differ at a glance in every theme. Text
 * never wears them; a lane's bar, markers and the dot beside its name do.
 */
const LANE_COLORS = ['--color-blue', '--color-green', '--color-orange', '--color-pink', '--color-cyan', '--color-yellow', '--color-red', '--color-purple'] as const;
const laneColor = (index: number) => `var(${LANE_COLORS[index % LANE_COLORS.length]!})`;

/** One readout of the bound owner, prepared for presentation. */
export interface KnowledgeTimelineData {
	items: readonly KnowledgeItem[];
	source: KnowledgeChronology | null;
	resolver: KnowledgeResolver | null;
	path: KnowledgeReadout['path'];
	stories: KnowledgeReadout['stories'];
	/** The Base's own rows: Event cards are drawn only for these. */
	visible: ReadonlySet<string>;
	displayProject: string | null;
	scopeLabel: string;
	issues: readonly string[];
}

const TRAY_TITLES: Record<KnowledgeTrayGroup, (calendar: string) => string> = {
	initial: () => 'Initial', unassigned: () => 'Unassigned', scene: () => 'Scene acquisitions, no World time', undated: () => 'Undated',
	calendar: name => `Not on ${name}`, order: () => 'Uncertain order', unplaced: () => 'Not placed in the manuscript',
	unavailable: () => 'World time unavailable', attention: () => 'Needs attention',
};
const TRAY_ICONS: Record<KnowledgeTrayGroup, string> = {
	initial: 'flag', unassigned: 'circle-dashed', scene: 'file-text', undated: 'calendar-off', calendar: 'calendar-x', order: 'shuffle',
	unplaced: 'file-question', unavailable: 'circle-slash', attention: 'alert-triangle',
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;

/**
 * The Timeline's Knowledge view. It is the Timeline's own composition (toolbar, tick header, Event cards, accent axis,
 * minimap and tray, all with the Timeline's classes), with one lane per learner, item or character row below the axis.
 * Read-only: Event cards open Event Details, Scene markers open the Scene, item names open the item.
 */
export class KnowledgeTimelineRenderer {
	readonly root: HTMLElement;
	private readonly searchInput: HTMLInputElement;
	private readonly matchCount: HTMLElement;
	private readonly toolbarFit: TimelineToolbarFit;
	private readonly learnerField: TimelineChoiceField;
	/** Long empty stretches of World time, shortened as in the Timeline (`timelineBreaks`), with the same switch. */
	private breaks: readonly TimelineBreak[] = [];
	private points: readonly number[] = [];
	private shorten = true;
	private axisCache: { axis: TimelineAxis; width: number; breaks: readonly TimelineBreak[] } | null = null;
	private readonly gapButton: HTMLButtonElement;
	private readonly facets: HTMLElement;
	/** Expanded chip groups, as the Timeline's: Knowledge items open, Plotlines and Threads collapsed. */
	private readonly expanded = new Set<FacetKey>(['item']);
	/** The Base's other Events on the current axis: they set the range, as in the Timeline, and show as faint axis dots. */
	private context: { path: string; at: number; color: string | null; event: TimelineEventItem }[] = [];
	private readonly zoomLabel: HTMLElement;
	private readonly modeGroup: HTMLElement;
	private readonly modeButtons = new Map<TimelineMode, HTMLButtonElement>();
	private calendarButton: HTMLButtonElement | null = null;
	private readonly caption: HTMLElement;
	private readonly summary: HTMLElement;
	private readonly message: HTMLElement;
	private readonly stage: HTMLElement;
	private readonly grid: HTMLElement;
	private readonly layer: HTMLElement;
	private readonly minimapTrack: HTMLElement;
	private readonly minimapDots: HTMLElement;
	private readonly minimapWindow: HTMLElement;
	private readonly minimapTicks: HTMLElement;
	private readonly tray: HTMLElement;

	private data: KnowledgeTimelineData | null = null;
	private mode: TimelineMode = 'world';
	private filters: Record<FilterKey, string> = { item: '', character: '', plotline: '', thread: '' };
	private query = '';
	private presentation: KnowledgeTimelinePresentation | null = null;
	private shownItems: KnowledgeItem[] = [];
	private scale = 0;
	private start = 0;
	private needsFit = true;
	private frame: number | null = null;
	private version = 0;
	private layoutCache: { key: string; layout: TimelineLayout; cards: Map<string, KnowledgeCard>; origin: number } | null = null;
	/** A World time point (display-calendar units) the counts are read at; cleared by a mode or calendar change. */
	private cursor: number | null = null;
	private cursorScale: string | null = null;
	private selected: string | null = null;
	private pendingItem: string | null = null;

	constructor(parent: HTMLElement, private readonly actions: {
		selectEvent: (path: string) => void; openScene: (path: string) => void; openNote: (path: string) => void;
		openItem: (itemId: string) => void; chooseCalendar: (key: string) => void; name: (path: string) => string;
		/** Switches the Base's leaf to its Events timeline; absent, there is no view switch. */
		showEvents?: () => void;
	}) {
		this.root = parent.createDiv({ cls: 'saga-event-timeline saga-knowledge-timeline' });
		const toolbar = this.root.createDiv({ cls: 'saga-et-toolbar' });
		const top = toolbar.createDiv({ cls: 'saga-et-toolbar-row' });
		if (actions.showEvents) timelineViewSwitch(top, 'knowledge', actions.showEvents);
		const search = top.createDiv({ cls: 'saga-et-search' });
		iconSpan(search, 'search', 'saga-et-search-icon');
		this.searchInput = search.createEl('input', { type: 'search', attr: { placeholder: 'Search knowledge…', 'aria-label': 'Search knowledge items' } });
		this.matchCount = search.createSpan({ cls: 'saga-et-match-count', attr: { 'aria-live': 'polite' } });
		this.searchInput.addEventListener('input', () => { this.query = this.searchInput.value; this.refresh(); });
		this.searchInput.addEventListener('keydown', event => {
			if (event.key === 'Escape' && this.searchInput.value) { event.preventDefault(); event.stopPropagation(); this.searchInput.value = ''; this.query = ''; this.refresh(); }
		});
		const filters = top.createDiv({ cls: 'saga-et-filters' });
		this.toolbarFit = new TimelineToolbarFit(this.root, [top, filters]);
		// Items, Plotlines and Threads are the chip row's, as the Timeline's categories are; the top row keeps Learner.
		this.learnerField = new TimelineChoiceField(filters, { key: 'learner', name: 'Learner', all: 'All learners', change: value => this.setFilter('character', value) });
		const iconButton = (host: HTMLElement, icon: string, label: string) => {
			const button = host.createEl('button', { cls: 'clickable-icon saga-et-icon-button', attr: { type: 'button', 'aria-label': label } });
			setIcon(button, icon);
			return button;
		};
		const zoom = top.createDiv({ cls: 'saga-et-zoom' });
		iconButton(zoom, 'minus', 'Zoom out').addEventListener('click', () => this.zoomBy(1 / 1.6));
		this.zoomLabel = zoom.createSpan({ cls: 'saga-et-zoom-label', attr: { 'aria-live': 'polite' } });
		iconButton(zoom, 'plus', 'Zoom in').addEventListener('click', () => this.zoomBy(1.6));
		iconButton(zoom, 'maximize-2', 'Fit all').addEventListener('click', () => { this.fit(); this.requestStage(); });
		this.gapButton = timelineGapButton(zoom, () => this.setShorten(!this.shorten));
		this.modeGroup = top.createDiv({ cls: 'saga-et-mode', attr: { role: 'group', 'aria-label': 'Timeline order' } });
		for (const [mode, label] of [['world', 'World time'], ['manuscript', 'Manuscript order']] as const) {
			const button = this.modeGroup.createEl('button', { cls: 'saga-et-mode-button', text: label, attr: { type: 'button', 'aria-pressed': 'false' } });
			button.addEventListener('click', () => this.setMode(mode));
			this.modeButtons.set(mode, button);
		}
		const second = toolbar.createDiv({ cls: 'saga-et-toolbar-row' });
		this.facets = second.createDiv({ cls: 'saga-et-facets' });
		const right = second.createDiv({ cls: 'saga-kt-summary' });
		this.caption = right.createDiv({ cls: 'saga-kt-caption' });
		this.summary = right.createDiv({ cls: 'saga-et-summary' });
		this.message = this.root.createDiv({ cls: 'saga-et-message' });
		const body = this.root.createDiv({ cls: 'saga-et-body' });
		this.stage = body.createDiv({ cls: 'saga-et-stage', attr: { tabindex: '0', role: 'region',
			'aria-label': 'Knowledge timeline. Drag or use arrow keys to pan, plus and minus to zoom, 0 to fit. Click to place a cursor in World time; Escape clears it.' } });
		this.grid = this.stage.createDiv({ cls: 'saga-et-grid', attr: { 'aria-hidden': 'true' } });
		this.stage.createDiv({ cls: 'saga-et-axis', attr: { 'aria-hidden': 'true' } });
		this.layer = this.stage.createDiv({ cls: 'saga-et-layer' });
		const minimap = body.createDiv({ cls: 'saga-et-minimap', attr: { 'aria-label': 'Overview. Click or drag to move the visible range.' } });
		this.minimapTrack = minimap.createDiv({ cls: 'saga-et-minimap-track' });
		this.minimapDots = this.minimapTrack.createDiv({ cls: 'saga-et-minimap-dots', attr: { 'aria-hidden': 'true' } });
		this.minimapWindow = this.minimapTrack.createDiv({ cls: 'saga-et-minimap-window', attr: { 'aria-hidden': 'true' } });
		this.minimapTicks = minimap.createDiv({ cls: 'saga-et-minimap-ticks', attr: { 'aria-hidden': 'true' } });
		this.tray = body.createDiv({ cls: 'saga-et-tray' });
		this.stage.setCssProps({ '--saga-et-axis': `${AXIS}px` });
		this.bindStage();
		this.bindMinimap();
		this.syncModeButtons();
	}

	dispose(): void {
		this.learnerField.dispose();
		if (this.frame !== null) window.cancelAnimationFrame(this.frame);
		this.frame = null;
		this.root.remove();
	}

	/** Replaces the view with a message and optional actions (an unbound or inactive owner, a read error). */
	showMessage(text: string, actions: readonly { label: string; run: () => void }[] = []): void {
		this.data = null;
		this.root.addClass('is-message');
		this.message.empty();
		this.message.createDiv({ text });
		for (const action of actions) {
			const button = this.message.createEl('button', { cls: 'saga-kt-message-action', text: action.label, attr: { type: 'button' } });
			button.addEventListener('click', () => action.run());
		}
	}

	setData(data: KnowledgeTimelineData): void {
		const scaleKey = data.source?.scale?.key ?? null;
		if (scaleKey !== this.cursorScale) { this.cursorScale = scaleKey; this.cursor = null; }
		this.data = data;
		this.root.removeClass('is-message');
		this.message.empty();
		this.syncCalendar();
		if (this.pendingItem && data.items.some(item => item.id === this.pendingItem)) { this.focusItem(this.pendingItem); return; }
		this.refresh();
	}

	setSelected(path: string | null): void {
		if (path === this.selected) return;
		this.selected = path;
		this.requestStage();
	}

	/** Selects one item, as **Show on Timeline** asks: other narrowing that would hide it is cleared. */
	focusItem(itemId: string): void {
		// Before the first readout, or before a just-saved item arrives, the focus waits for the data.
		if (!this.data?.items.some(item => item.id === itemId)) { this.pendingItem = itemId; return; }
		this.pendingItem = null;
		this.filters = { item: itemId, character: '', plotline: '', thread: '' };
		this.expanded.add('item');
		this.query = this.searchInput.value = '';
		this.needsFit = true;
		this.refresh();
	}

	resized(): void { this.toolbarFit.update(); this.renderMinimapDots(); this.requestStage(); }

	// ── Derived sets ────────────────────────────────────────────────────────

	private storylineOptions(kind: 'plotline' | 'thread'): Option[] {
		const stories = this.data?.stories;
		if (!stories) return [];
		return storylineChoices(stories).filter(choice => choice.kind === kind && storylineItems(stories, choice.path).size > 0)
			.map(choice => ({ value: choice.path, label: choice.title, color: choice.record.color ?? null })).sort((a, b) => a.label.localeCompare(b.label));
	}

	private refresh(): void {
		const data = this.data;
		if (!data) return;
		const tokens = this.query.toLocaleLowerCase().split(/\s+/u).filter(Boolean);
		const stories = data.stories;
		const plotlines = this.storylineOptions('plotline'), threads = this.storylineOptions('thread');
		if (this.filters.plotline && !plotlines.some(option => option.value === this.filters.plotline)) this.filters.plotline = '';
		if (this.filters.thread && !threads.some(option => option.value === this.filters.thread)) this.filters.thread = '';
		const characterPaths = new Map<string, string>();
		for (const item of data.items) for (const group of item.acquisitions) for (const ref of group.characters) characterPaths.set(ref.path.toLocaleLowerCase(), ref.path);
		const characters = [...characterPaths.values()].map(path => ({ value: path, label: this.actions.name(path) })).sort((a, b) => a.label.localeCompare(b.label));
		if (this.filters.character && !characterPaths.has(this.filters.character.toLocaleLowerCase())) this.filters.character = '';
		// Plotline and Thread together intersect; a character keeps the items it has an acquisition for.
		let items = data.items.filter(item => tokens.every(token => `${item.title} ${item.description ?? ''}`.toLocaleLowerCase().includes(token)));
		if (stories && this.filters.plotline) { const set = storylineItems(stories, this.filters.plotline); items = items.filter(item => set.has(item.id)); }
		if (stories && this.filters.thread) { const set = storylineItems(stories, this.filters.thread); items = items.filter(item => set.has(item.id)); }
		const character = this.filters.character.toLocaleLowerCase();
		if (character) items = items.filter(item => item.acquisitions.some(group => group.characters.some(ref => ref.path.toLocaleLowerCase() === character)));
		items = [...items].sort((a, b) => a.title.localeCompare(b.title));
		if (this.filters.item && !items.some(item => item.id === this.filters.item)) this.filters.item = '';
		this.shownItems = items;
		this.learnerField.set(characters.map(({ value, label }) => ({ value, label, path: value })), this.filters.character);
		// Its choice sets the box's width, so the row may now fit, or no longer.
		this.toolbarFit.update(true);
		this.renderFacets({ item: items.map(item => ({ value: item.id, label: item.title })), plotline: plotlines, thread: threads });
		this.matchCount.setText(tokens.length ? plural(items.length, 'item') : '');
		this.root.toggleClass('is-searching', tokens.length > 0);
		const atFit = !this.needsFit && this.scale > 0 && this.stage.clientWidth > 0 && Math.abs(this.scale / this.fitScale() - 1) < 1e-9;
		this.presentation = data.source && data.resolver ? knowledgeTimelinePresentation({
			items, mode: this.mode, focus: { ...this.filters.item ? { item: this.filters.item } : {}, ...this.filters.character ? { character: this.filters.character } : {} },
			source: data.source, resolver: data.resolver, path: data.path, name: this.actions.name, visible: data.visible, displayProject: data.displayProject,
			projectName: id => data.source?.parts.find(part => part.project.id === id)?.project.name,
		}) : null;
		// The range follows the Base's Events, as the Events timeline does, plus everything the presentation draws.
		const source = data.source;
		this.context = source ? [...data.visible].flatMap(path => {
			const event = source.events.get(path), at = event && !event.event.calendarExclusion ? knowledgeEventAt(event, this.mode) : null;
			return event && at !== null ? [{ path, at, color: categoryVisual(event.event).color ?? null, event: event.event }] : [];
		}) : [];
		this.points = this.mode === 'world' ? this.positions().sort((a, b) => a - b) : [];
		this.breaks = timelineBreaks(this.points);
		if (syncTimelineGapButton(this.gapButton, this.breaks.length > 0, this.shorten)) this.toolbarFit.update(true);
		this.version++;
		if (atFit) this.fit();
		this.stage.setCssProps({ '--saga-kt-stage-height': `${AXIS + LANE_TOP + (this.presentation?.lanes.length ?? 0) * LANE_HEIGHT + LANE_BOTTOM}px` });
		this.renderCaption();
		this.renderTray();
		this.renderMinimapDots();
		this.requestStage();
	}

	/**
	 * The chip row, as the Timeline's: Knowledge items (open), Plotlines and Threads (collapsed) as collapsible groups side by
	 * side, each chip single-select with All; a collapsed group shows its choice so a hidden filter is never forgotten.
	 */
	private renderFacets(options: Record<FacetKey, readonly Option[]>): void {
		const scroll = new Map(Array.from(this.facets.querySelectorAll<HTMLElement>('[data-facet]')).map(strip => [strip.dataset.facet, strip.scrollLeft] as const));
		this.facets.empty();
		for (const [key, label, empty] of [['item', 'Knowledge items', 'No knowledge items match.'], ['plotline', 'Plotlines', 'No Plotline has knowledge items.'],
			['thread', 'Threads', 'No Thread has knowledge items.']] as const) this.renderFacet(key, label, options[key], empty);
		for (const strip of Array.from(this.facets.querySelectorAll<HTMLElement>('[data-facet]'))) strip.scrollLeft = scroll.get(strip.dataset.facet) ?? 0;
	}

	private renderFacet(key: FacetKey, label: string, options: readonly Option[], emptyReason: string): void {
		const expanded = this.expanded.has(key) && options.length > 0, selected = options.find(option => option.value === this.filters[key]);
		const group = this.facets.createDiv({ cls: `saga-et-facet${expanded ? ' is-expanded' : ''}${selected ? ' is-filtered' : ''}` });
		const toggle = group.createEl('button', { cls: 'saga-et-facet-toggle', attr: { type: 'button', 'aria-expanded': String(expanded) } });
		iconSpan(toggle, expanded ? 'chevron-down' : 'chevron-right', 'saga-et-facet-chevron');
		toggle.createSpan({ cls: 'saga-et-facet-label', text: label });
		toggle.createSpan({ cls: 'saga-et-facet-badge', text: selected && !expanded ? selected.label : String(options.length) });
		if (!options.length) { toggle.disabled = true; setTooltip(toggle, emptyReason); return; }
		toggle.addEventListener('click', () => { if (this.expanded.has(key)) this.expanded.delete(key); else this.expanded.add(key); this.refresh(); });
		if (!expanded) return;
		const strip = group.createDiv({ cls: 'saga-et-facet-chips', attr: { role: 'group', 'aria-label': label, 'data-facet': key } });
		strip.addEventListener('wheel', event => {
			if (strip.scrollWidth <= strip.clientWidth || Math.abs(event.deltaX) > Math.abs(event.deltaY)) return;
			event.preventDefault();
			strip.scrollLeft += event.deltaY;
		}, { passive: false });
		const chip = (value: string, text: string, option?: Option) => {
			const active = this.filters[key] === value;
			const button = strip.createEl('button', { cls: `saga-et-chip${active ? ' is-active' : ''}`, attr: { type: 'button', 'aria-pressed': String(active) } });
			if (option && key !== 'item') withColor(button.createSpan({ cls: 'saga-et-chip-dot', attr: { 'aria-hidden': 'true' } }), option.color ?? undefined);
			button.createSpan({ text });
			if (option) setTooltip(button, option.label);
			button.addEventListener('click', () => this.setFilter(key, value === '' || active ? '' : value));
		};
		chip('', key === 'item' ? 'All tracked' : 'All');
		for (const option of options) chip(option.value, option.label, option);
	}

	private setFilter(key: FilterKey, value: string): void {
		if (this.filters[key] === value) return;
		this.filters = { ...this.filters, [key]: value };
		this.needsFit = true;
		this.refresh();
	}

	private setMode(mode: TimelineMode): void {
		if (mode === this.mode) return;
		this.mode = mode;
		this.cursor = null;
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

	/** The Timeline's display-calendar arrow on World time, present only when the owner's Events offer a choice. */
	private syncCalendar(): void {
		const options = this.data?.source?.calendarOptions ?? [], scale = this.data?.source?.scale ?? null;
		this.root.toggleClass('has-calendar-choice', options.length > 0);
		if (!options.length && !this.calendarButton) return;
		if (!this.calendarButton) {
			const button = this.modeGroup.createEl('button', { cls: 'saga-et-mode-calendar', attr: { type: 'button', 'aria-haspopup': 'menu' } });
			setIcon(button, 'chevron-down');
			button.addEventListener('click', mouse => {
				const choices = this.data?.source?.calendarOptions ?? [], current = this.data?.source?.scale?.key;
				if (!choices.length) return;
				const menu = new Menu();
				for (const option of choices) menu.addItem(item => item.setTitle(option.name).setChecked(option.key === current)
					.onClick(() => { if (option.key !== current) this.actions.chooseCalendar(option.key); }));
				menu.showAtMouseEvent(mouse);
			});
			this.calendarButton = button;
		}
		const text = scale ? options.find(option => option.key === scale.key)?.name ?? scale.name : '';
		this.calendarButton.setAttribute('aria-label', text ? `Display calendar: ${text}` : 'Display calendar');
		setTooltip(this.calendarButton, text ? `World time on ${text}` : 'Display calendar');
	}

	private renderCaption(): void {
		const data = this.data!, presentation = this.presentation;
		this.caption.empty();
		const item = this.filters.item ? data.items.find(candidate => candidate.id === this.filters.item) : undefined;
		if (item) {
			const link = this.caption.createEl('button', { cls: 'saga-kt-link', text: item.title, attr: { type: 'button', title: 'Open in Knowledge' } });
			link.addEventListener('click', () => this.actions.openItem(item.id));
			const reader = data.path(item);
			const line = this.caption.createSpan({ cls: 'saga-kt-caption-meta' });
			line.createSpan({ text: ' · Reader: ' });
			if (reader) {
				const scene = line.createEl('button', { cls: 'saga-kt-link', text: titleOf(reader), attr: { type: 'button', title: reader } });
				scene.addEventListener('click', () => this.actions.openScene(reader));
				if (this.mode === 'world') line.createSpan({ text: ' (Manuscript order)' });
			} else line.createSpan({ text: item.revelation ? 'needs attention' : 'not assigned' });
		} else {
			const parts = [data.scopeLabel, this.filters.character ? `Learned by ${this.actions.name(this.filters.character)}` : 'All tracked'];
			for (const key of ['plotline', 'thread'] as const) if (this.filters[key]) parts.push(`${key === 'plotline' ? 'Plotline' : 'Thread'}: ${titleOf(this.filters[key])}`);
			this.caption.createSpan({ cls: 'saga-kt-caption-meta', text: parts.join(' · ') });
		}
		if (this.mode === 'manuscript') this.caption.createSpan({ cls: 'saga-kt-caption-meta', text: ' · Narrative presentation, not World-time knowledge' });
		const lanes = presentation?.lanes ?? [], unplaced = presentation?.tray.length ?? 0;
		const counted = item ? plural(lanes.filter(lane => lane.kind === 'learner').length, 'learner') : plural(lanes.length, 'item');
		const events = presentation?.cards.length ?? 0;
		this.summary.setText([counted, events ? plural(events, 'event') : '', unplaced ? `${unplaced} not positioned` : '',
			data.issues.length ? plural(data.issues.length, 'issue') : ''].filter(Boolean).join(' · '));
		if (data.issues.length) setTooltip(this.summary, [...new Set(data.issues)].slice(0, 8).join('\n'));
		// The stripes explain themselves: an Event without a Time of day, or dated only by month or year.
		if (this.mode === 'world' && lanes.some(lane => !lane.initial && lane.from !== null && lane.certain !== null && lane.certain > lane.from)) {
			const legend = this.summary.createSpan({ cls: 'saga-kt-legend' });
			legend.createSpan({ cls: 'saga-kt-legend-swatch', attr: { 'aria-hidden': 'true' } });
			legend.createSpan({ text: 'Learned some time in this period' });
			// A custom display calendar has no months or years of its own to name: its coarse dates are periods.
			const coarse = data.source?.scale?.calendar ? 'only a coarser date' : 'only a month or year';
			setTooltip(legend, `The Event has no Time of day, or ${coarse}, so when in that period the learner learned it is not known. Knowledge is certain after it.`);
		}
	}

	// ── Viewport (the Timeline's rules: Fit is the farthest zoom, panning stops at the ends) ───────────────

	private manuscriptLength(): number { return Math.max(1, this.data?.source?.manuscript.scenes.length ?? 1); }

	private get axis(): TimelineAxis {
		const width = this.stage.clientWidth, breaks = this.shorten && this.mode === 'world' ? this.breaks : NO_BREAKS;
		if (!this.axisCache || this.axisCache.width !== width || this.axisCache.breaks !== breaks) this.axisCache = { axis: new TimelineAxis(breaks, width), width, breaks };
		return this.axisCache.axis;
	}

	private setShorten(shorten: boolean): void {
		const atFit = this.scale > 0 && Math.abs(this.scale / this.fitScale() - 1) < 1e-9;
		this.shorten = shorten;
		this.version++;
		syncTimelineGapButton(this.gapButton, this.breaks.length > 0, shorten);
		if (atFit) this.fit();
		this.renderMinimapDots();
		this.requestStage();
	}

	/** What the axis covers, the Events timeline's range: in World time a duration's whole span widens it (no duration cards are drawn here). */
	private positions(): number[] {
		const durations = this.mode === 'world' ? this.context.flatMap(entry => entry.event.date?.precision === 'period' ? [entry.event.date.start, entry.event.date.end] : []) : [];
		return [...this.presentation?.values ?? [], ...this.context.map(entry => entry.at), ...durations].filter(Number.isFinite);
	}

	private extent(): [number, number] {
		const values = this.positions();
		if (!values.length) return this.mode === 'world' ? [0, 1] : [0, this.manuscriptLength()];
		let from = Math.min(...values), to = Math.max(...values);
		// Series Manuscript order spans whole books, as in the Timeline, so each book's boundary stays in view.
		const blocks = this.mode === 'manuscript' ? this.data?.source?.manuscript.projects : undefined;
		if (blocks) for (const block of blocks) if (values.some(value => value >= block.firstScene && value <= block.firstScene + Math.max(1, block.sceneCount))) {
			from = Math.min(from, block.firstScene); to = Math.max(to, block.firstScene + Math.max(1, block.sceneCount));
		}
		if (to - from < 1) { const middle = (from + to) / 2; from = middle - 0.5; to = middle + 0.5; }
		const width = this.stage.clientWidth, { axis } = this;
		const pad = width > EDGE_MARGIN * 4 ? EDGE_MARGIN / axis.fit(from, to, width - 2 * EDGE_MARGIN) : axis.length(from, to) * 0.04;
		return [from - pad, to + pad];
	}

	private fitScale(): number { const [from, to] = this.extent(); return this.axis.fit(from, to, this.stage.clientWidth); }

	private scaleLimits(): [number, number] {
		const fit = this.fitScale();
		return [fit, Math.max(fit, this.mode === 'world' ? MAX_WORLD_SCALE : MAX_MANUSCRIPT_SCALE)];
	}

	private fit(): void {
		if (!this.stage.clientWidth) { this.needsFit = true; return; }
		this.scale = this.fitScale();
		this.start = this.extent()[0];
		this.needsFit = false;
	}

	private clampView(): void {
		const [min, max] = this.scaleLimits();
		this.scale = Math.min(max, Math.max(min, this.scale));
		const [from, to] = this.extent(), { axis } = this, width = this.stage.clientWidth;
		this.start = width >= axis.distance(from, to, this.scale) ? from : Math.min(axis.offset(to, -width, this.scale), Math.max(from, this.start));
	}

	private zoomBy(factor: number, px = this.stage.clientWidth / 2): void {
		if (!this.scale) return;
		const unit = this.axis.offset(this.start, px, this.scale);
		const [min, max] = this.scaleLimits();
		this.scale = Math.min(max, Math.max(min, this.scale * factor));
		this.start = this.axis.offset(unit, -px, this.scale);
		this.requestStage();
	}

	private requestStage(): void {
		if (this.frame !== null) return;
		this.frame = window.requestAnimationFrame(() => { this.frame = null; this.renderStage(); });
	}

	private px(value: number): number { return this.axis.distance(this.start, value, this.scale); }

	private ticks(from: number, to: number, pxPerUnit: number, minSpacing = 90) {
		const source = this.data?.source;
		if (this.mode === 'manuscript') return source ? timelineManuscriptTicks(source.manuscript, from, to, pxPerUnit, minSpacing) : [];
		const calendar = source?.scale?.calendar;
		const world = (start: number, end: number, scale: number) => calendar ? calendarTicks(calendar, start, end, scale, minSpacing) : timelineWorldTicks(start, end, scale, minSpacing);
		return this.axis.ticks(from, to, pxPerUnit, world, this.points, MAX_WORLD_SCALE);
	}

	// ── Stage ───────────────────────────────────────────────────────────────

	private rowsFor(level: TimelineLevel): number {
		const room = AXIS - HEADER - STEM - (level === 'icon' ? 2 * (CLUSTER_CHIP + 4) : 4);
		return Math.max(1, Math.floor((room + ROW_GAP) / (TIMELINE_LEVEL_SIZE[level].height + ROW_GAP)));
	}

	/** Card layout over the whole axis (px from its start), cached until zoom, mode or the presentation change. */
	private computeLayout() {
		const width = this.stage.clientWidth;
		if (!width || !this.scale || !this.presentation) return null;
		const [from, to] = this.extent(), { axis } = this;
		const key = `${this.version}|${this.mode}|${this.scale}|${from}|${to}|${axis.gap}`;
		if (this.layoutCache?.key === key) return this.layoutCache;
		const cards = new Map(this.presentation.cards.map(card => [card.path, card] as const));
		const items = this.presentation.cards.map(card => ({ key: card.path, x: axis.distance(from, card.at, this.scale), group: timelineCategoryId(card.event.event) ?? TIMELINE_FILTER_NONE }))
			.sort((a, b) => a.x - b.x);
		this.layoutCache = { key, layout: layoutTimeline(items, level => this.rowsFor(level), { min: 0, max: axis.distance(from, to, this.scale) }), cards, origin: from };
		return this.layoutCache;
	}

	private renderStage(): void {
		const data = this.data, presentation = this.presentation;
		if (!data) return;
		const width = this.stage.clientWidth, height = this.stage.clientHeight;
		if (!width || !height) return;
		if (this.needsFit || !this.scale) this.fit();
		this.clampView();
		this.grid.empty();
		this.layer.empty();
		this.zoomLabel.setText(`${Math.round(this.scale / this.fitScale() * 100)}%`);
		const ticks = this.ticks(this.start, this.axis.offset(this.start, width, this.scale), this.scale);
		const rooms = timelineTickLabelRoom(ticks.map(tick => ({ ...tick, value: this.px(tick.value) })), 1);
		drawTimelineBreaks(this.grid, this.axis, this.start, this.scale, width, { layer: this.layer, calendar: data.source?.scale ?? undefined, expand: () => this.setShorten(false) });
		ticks.forEach((tick, index) => {
			const line = this.grid.createDiv({ cls: `saga-et-tick${tick.minor ? ' is-minor' : ''}${tick.major ? ' is-major' : ''}` });
			line.setCssProps({ '--saga-et-x': `${this.px(tick.value)}px` });
			const label = line.createDiv({ cls: 'saga-et-tick-label' });
			label.createDiv({ text: tick.label });
			if (tick.sublabel) label.createDiv({ cls: 'saga-et-tick-sublabel', text: tick.sublabel });
			const room = rooms[index];
			if (room === null || room === undefined) return;
			label.addClass('is-bounded');
			label.setCssProps({ '--saga-et-label-room': `${room}px` });
			setTooltip(label, tick.sublabel ? `${tick.label}\n${tick.sublabel}` : tick.label);
		});
		if (!presentation) {
			this.layer.createDiv({ cls: 'saga-et-stage-note', text: data.items.length ? 'Knowledge sources are unavailable.' : 'No knowledge items yet. Create one in the Knowledge workspace.' });
			return;
		}
		if (!presentation.lanes.length) this.layer.createDiv({ cls: 'saga-et-stage-note', text: this.shownItems.length ? 'Nothing to show for this choice.' : 'No items match.' });
		this.renderCards();
		this.renderLanes(presentation.lanes, width);
		this.renderCursor(height);
		this.renderMinimapWindow();
	}

	private renderCards(): void {
		const computed = this.computeLayout();
		if (!computed) return;
		const width = this.stage.clientWidth, offset = this.axis.distance(computed.origin, this.start, this.scale);
		// The Base's other Events, faint, so the Knowledge view keeps the Events timeline's chronology in sight. Each names
		// itself on hover and opens Event Details, like a card.
		for (const entry of this.context) {
			const x = this.px(entry.at);
			if (computed.cards.has(entry.path) || x < -10 || x > width + 10) continue;
			const label = `${entry.event.title} · ${eventMeta(entry.event)} · No knowledge recorded at this Event`;
			const dot = this.layer.createEl('button', { cls: `saga-et-dot is-dimmed saga-kt-context${this.selected === entry.path ? ' is-selected' : ''}`,
				attr: { type: 'button', 'aria-label': label } });
			dot.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-width': `${TIMELINE_AXIS_DOT}px`, '--saga-et-size': `${TIMELINE_AXIS_DOT}px` });
			withColor(dot, entry.color ?? undefined);
			setTooltip(dot, label);
			dot.addEventListener('click', () => this.actions.selectEvent(entry.path));
		}
		const dots: { key: string; x: number; color: string | null }[] = [];
		for (const card of computed.cards.values()) {
			const x = this.px(card.at);
			if (x >= -40 && x <= width + 40) dots.push({ key: card.path, x, color: categoryVisual(card.event.event).color ?? null });
		}
		for (const mark of timelineAxisMarks(dots)) {
			const count = mark.keys.length, size = count === 1 ? TIMELINE_AXIS_DOT : count < 5 ? TIMELINE_AXIS_DOT + 2 : TIMELINE_AXIS_DOT + 4, span = mark.to - mark.from + size;
			const dot = this.layer.createDiv({ cls: `saga-et-dot${count > 1 ? ' is-merged' : ''}${mark.keys.includes(this.selected ?? '') ? ' is-selected' : ''}`, attr: { 'aria-hidden': 'true' } });
			dot.setCssProps({ '--saga-et-x': `${(mark.from + mark.to) / 2}px`, '--saga-et-width': `${span}px`, '--saga-et-size': `${size}px` });
			if (mark.colors.length === 1) withColor(dot, mark.colors[0]!.color ?? undefined);
			else dot.setCssProps({ '--saga-et-fill': `linear-gradient(to right, ${timelineAxisSegments(mark.colors, span)
				.map(({ color, start, end }) => `${color ?? 'var(--text-faint)'} ${start.toFixed(2)}px ${end.toFixed(2)}px`).join(', ')})` });
		}
		for (const item of computed.layout.placed) {
			const card = computed.cards.get(item.key);
			if (!card) continue;
			const size = TIMELINE_LEVEL_SIZE[item.level], left = item.left - offset;
			if (left > width || left + size.width < 0) continue;
			const top = AXIS - STEM - size.height - item.row * (size.height + ROW_GAP);
			const stem = this.layer.createDiv({ cls: `saga-et-stem${this.selected === card.path ? ' is-selected' : ''}`, attr: { 'aria-hidden': 'true' } });
			stem.setCssProps({ '--saga-et-x': `${item.x - offset}px`, '--saga-et-top': `${top + size.height}px`, '--saga-et-height': `${AXIS - top - size.height}px` });
			withColor(stem, categoryVisual(card.event.event).color);
			this.renderCard(card, item.level, left, top, timelineCardClamped(item));
		}
		for (const cluster of computed.layout.clusters) this.renderCluster(cluster, computed.cards, offset, width);
	}

	/** The Timeline's Event card at its zoom level; its context rows name who learns here instead of the participants. */
	private renderCard(card: KnowledgeCard, level: TimelineLevel, left: number, top: number, clamped: boolean): void {
		const event: TimelineEventItem = card.event.event, visual = categoryVisual(event);
		const learners = card.learners.length > 3 ? `${card.learners.slice(0, 3).join(', ')} +${card.learners.length - 3}` : card.learners.join(', ');
		const items = this.filters.item ? '' : card.items.length > 2 ? `${card.items.slice(0, 2).join(', ')} +${card.items.length - 2}` : card.items.join(', ');
		const forgetters = card.forgetters ?? [], forget = forgetters.length > 3 ? `${forgetters.slice(0, 3).join(', ')} +${forgetters.length - 3}` : forgetters.join(', ');
		const element = this.layer.createEl('button', { cls: `saga-et-event is-${level}${this.selected === card.path ? ' is-selected' : ''}${clamped ? ' is-clamped' : ''}`,
			attr: { type: 'button', 'aria-label': [event.title, visual.name, eventMeta(event), eventCut(event), items && `Items: ${items}`, learners && `Learn here: ${learners}`, forget && `Forget here: ${forget}`].filter(Boolean).join(', ') } });
		element.setCssProps({ '--saga-et-x': `${left}px`, '--saga-et-top': `${top}px` });
		withColor(element, visual.color);
		element.addEventListener('click', () => this.actions.selectEvent(card.path));
		if (this.selected === card.path) element.setAttribute('aria-current', 'true');
		withColor(iconSpan(element, visual.icon, 'saga-et-category-icon'), visual.color);
		const tooltip = [event.title, eventMeta(event), eventCut(event), items && `Items: ${items}`, learners && `Learn here: ${learners}`, forget && `Forget here: ${forget}`].filter(Boolean).join('\n');
		if (level === 'icon') { setTooltip(element, tooltip); return; }
		if (level === 'short') { element.createSpan({ cls: 'saga-et-title', text: event.title }); setTooltip(element, tooltip); return; }
		const text = element.createDiv({ cls: 'saga-et-text' });
		text.createDiv({ cls: 'saga-et-title', text: event.title });
		const meta = text.createDiv({ cls: 'saga-et-meta' });
		cutMarker(meta, event);
		meta.createSpan({ cls: 'saga-et-when', text: eventMeta(event) });
		if (level !== 'card') { setTooltip(element, tooltip); return; }
		if (items) { const row = text.createDiv({ cls: 'saga-et-context' }); iconSpan(row, 'book-key', 'saga-et-context-icon'); row.createSpan({ text: items }); }
		if (learners) { const row = text.createDiv({ cls: 'saga-et-context' }); iconSpan(row, 'users', 'saga-et-context-icon'); row.createSpan({ text: learners }); }
		if (forget) { const row = text.createDiv({ cls: 'saga-et-context' }); iconSpan(row, 'eraser', 'saga-et-context-icon'); row.createSpan({ text: forget }); }
	}

	private renderCluster(cluster: TimelineCluster, cards: Map<string, KnowledgeCard>, offset: number, width: number): void {
		const left = cluster.left - offset;
		if (left > width || left + cluster.width < 0) return;
		const members = cluster.keys.flatMap(key => cards.get(key) ?? []);
		const top = HEADER + 4 + cluster.lane * (CLUSTER_CHIP + 4), anchor = (cluster.from + cluster.to) / 2 - offset;
		const stem = this.layer.createDiv({ cls: 'saga-et-stem is-cluster', attr: { 'aria-hidden': 'true' } });
		stem.setCssProps({ '--saga-et-x': `${anchor}px`, '--saga-et-top': `${top + CLUSTER_CHIP}px`, '--saga-et-height': `${AXIS - top - CLUSTER_CHIP}px` });
		const button = this.layer.createEl('button', { cls: 'saga-et-cluster', attr: { type: 'button', 'aria-label': `${members.length} events. Zoom in` } });
		button.setCssProps({ '--saga-et-x': `${left}px`, '--saga-et-top': `${top}px`, '--saga-et-width': `${cluster.width}px` });
		const byGroup = new Map(members.map(card => [timelineCategoryId(card.event.event) ?? TIMELINE_FILTER_NONE, card.event.event] as const));
		cluster.groups.slice(0, 3).forEach((group, index) => {
			if (index) button.createSpan({ cls: 'saga-et-cluster-sep', text: '·', attr: { 'aria-hidden': 'true' } });
			const sample = byGroup.get(group.group), visual = sample ? categoryVisual(sample) : { icon: NONE_ICON, color: undefined };
			const part = button.createSpan({ cls: 'saga-et-cluster-part' });
			withColor(iconSpan(part, visual.icon, 'saga-et-category-icon'), visual.color);
			part.createSpan({ text: String(group.count) });
		});
		const rest = cluster.groups.slice(3).reduce((sum, group) => sum + group.count, 0);
		if (rest) button.createSpan({ cls: 'saga-et-cluster-more', text: `+${rest}` });
		setTooltip(button, `${members.length} events in this period`);
		button.addEventListener('click', mouse => {
			const values = members.map(card => card.at), from = Math.min(...values), to = Math.max(...values);
			const [, max] = this.scaleLimits();
			if (this.axis.length(from, to) * max < TIMELINE_LEVEL_SIZE.icon.width || this.scale >= max * 0.99) {
				const menu = new Menu();
				for (const card of members) menu.addItem(item => item.setTitle(`${card.event.event.title} (${eventMeta(card.event.event)})`)
					.setIcon(categoryVisual(card.event.event).icon).onClick(() => this.actions.selectEvent(card.path)));
				menu.showAtMouseEvent(mouse);
				return;
			}
			this.scale = this.axis.fit(from, to, width / 1.3);
			const [min, top] = this.scaleLimits();
			this.scale = Math.min(top, Math.max(min, this.scale));
			this.start = this.axis.offset(from, (this.axis.distance(from, to, this.scale) - width) / 2, this.scale);
			this.requestStage();
		});
	}

	/**
	 * Lanes below the axis. World time: a bar from where knowledge is established to the end (hatched while the Event's
	 * own period still runs; from the left edge for Initial). Manuscript order: markers only, where each acquisition is
	 * presented, and the reader's disclosure on its own marker; no bar, since reading order implies no possession.
	 */
	private renderLanes(lanes: readonly KnowledgeLane[], width: number): void {
		const counts = this.mode === 'world' && this.cursor !== null && !this.filters.item && this.data?.resolver ? this.data.resolver : null;
		let colors = 0;
		// One faint dotted line from each Event's axis dot down through its markers, so learners at one Event read together.
		const reach = new Map<string, { at: number; bottom: number }>();
		lanes.forEach((lane, index) => {
			const middle = AXIS + LANE_TOP + index * LANE_HEIGHT + LANE_HEIGHT / 2;
			for (const mark of lane.marks) if (mark.kind === 'event') reach.set(mark.path, { at: mark.at, bottom: Math.max(reach.get(mark.path)?.bottom ?? 0, middle) });
		});
		for (const { at, bottom } of reach.values()) {
			const x = this.px(at);
			if (x < -2 || x > width + 2) continue;
			this.layer.createDiv({ cls: 'saga-kt-connector', attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${AXIS}px`, '--saga-et-height': `${bottom - AXIS}px` });
		}
		lanes.forEach((lane, index) => {
			const top = AXIS + LANE_TOP + index * LANE_HEIGHT, middle = top + LANE_HEIGHT / 2;
			// Each learner or item lane takes the next theme colour; the reader keeps the accent.
			const color = lane.kind === 'reader' ? null : laneColor(colors++);
			const row = this.layer.createDiv({ cls: `saga-kt-lane is-${lane.kind}`, attr: { 'aria-hidden': 'true' } });
			row.setCssProps({ '--saga-et-top': `${top}px` });
			if (this.mode === 'world') {
				// One character's possession is a full bar; an item's spread over several learners is a thin line.
				const right = width, thin = lane.kind === 'item' && !lane.learner;
				// A learner who forgets: one bar per span, ending where the forgetting is established (hatched while its period runs).
				if (lane.spans) for (const span of lane.spans) {
					const end = span.until ? Math.min(right, Math.max(0, this.px(span.until.from))) : right;
					let start = 0;
					if (!span.initial && span.from !== null && span.certain !== null) {
						const from = Math.max(0, this.px(span.from)), certain = Math.max(0, this.px(span.certain));
						if (certain > from) this.bar(from, Math.min(certain, end), middle, thin, true, color);
						start = certain;
					}
					if (start < end) this.bar(start, end, middle, thin, false, color);
					if (span.until) {
						const certain = Math.min(right, Math.max(0, this.px(span.until.certain)));
						if (certain > end) this.bar(end, certain, middle, thin, true, color, 'Forgot some time in this period');
					}
				}
				else if (lane.initial) this.bar(0, right, middle, thin, false, color);
				else if (lane.certain !== null && lane.from !== null) {
					const from = Math.max(0, this.px(lane.from)), certain = Math.max(0, this.px(lane.certain));
					if (certain > from) this.bar(from, Math.min(certain, right), middle, thin, true, color);
					if (certain < right) this.bar(certain, right, middle, thin, false, color);
				}
			}
			for (const mark of lane.marks) this.renderMark(lane, mark, middle, width, color);
			this.renderLaneLabel(lane, top, color);
			if (counts && this.cursor !== null) {
				const x = this.px(this.cursor);
				if (x >= 0 && x <= width) {
					const state = lane.learner ? counts.state(lane.itemId, lane.learner, { kind: 'point', at: this.cursor }) : null;
					const known = lane.learner ? null : counts.counts(lane.itemId, { kind: 'point', at: this.cursor });
					const text = state ? STATE_LABELS[state] ?? state : known ? String(known.knows) : '—';
					const chip = this.layer.createDiv({ cls: 'saga-kt-cursor-count', text });
					chip.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${middle}px` });
					setTooltip(chip, state ? `${lane.label}: ${text}` : known ? `${known.knows} recorded learner${known.knows === 1 ? '' : 's'} know at the cursor` : 'Unavailable at the cursor');
				}
			}
		});
	}

	private bar(from: number, to: number, middle: number, thin: boolean, pending: boolean, color: string | null, reason = 'Learned some time in this period'): void {
		if (to - from < 1) return;
		const bar = this.layer.createDiv({ cls: `saga-kt-bar${thin ? ' is-thin' : ''}${pending ? ' is-pending' : ''}`, attr: { 'aria-hidden': 'true' } });
		bar.setCssProps({ '--saga-et-x': `${from}px`, '--saga-et-width': `${to - from}px`, '--saga-et-top': `${middle}px` });
		if (pending) setTooltip(bar, reason);
		if (color) bar.setCssProps({ '--saga-kt-color': color });
	}

	private renderMark(lane: KnowledgeLane, mark: KnowledgeLaneMark, middle: number, width: number, color: string | null): void {
		const x = this.px(mark.at);
		if (x < -20 || x > width + 20) return;
		if (mark.chapter) {
			const span = this.px(mark.to) - this.px(mark.from);
			if (span >= 6) this.layer.createDiv({ cls: 'saga-kt-range', attr: { 'aria-hidden': 'true' } })
				.setCssProps({ '--saga-et-x': `${this.px(mark.from)}px`, '--saga-et-width': `${span}px`, '--saga-et-top': `${middle}px` });
		}
		const title = mark.kind === 'reader' ? `Reader: ${titleOf(mark.path)}`
			: `${mark.forgets ? 'Forgets · ' : ''}${mark.kind === 'event' ? 'Event' : 'Scene'}: ${titleOf(mark.path)}${mark.chapter ? ' (its Chapter)' : ''}`;
		const who = mark.learners.length ? ` · ${mark.learners.join(', ')}` : '';
		const label = `${lane.kind === 'item' && !this.filters.character ? `${lane.label} · ` : ''}${title}${who}${mark.hidden ? ` (${mark.hidden})` : ''}`;
		const button = this.layer.createEl('button', { cls: `saga-kt-mark is-${mark.kind}${mark.forgets ? ' is-forget' : ''}${mark.hidden ? ' is-hidden' : ''}${this.selected === mark.path ? ' is-selected' : ''}`,
			attr: { type: 'button', 'aria-label': label } });
		button.setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-top': `${middle}px` });
		if (color && mark.kind !== 'reader') button.setCssProps({ '--saga-kt-color': color });
		if (mark.kind === 'reader') setIcon(button, 'glasses');
		else if (lane.kind === 'item' && mark.learners.length > 1) button.createSpan({ cls: 'saga-kt-mark-count', text: String(mark.learners.length) });
		setTooltip(button, label);
		button.addEventListener('click', () => {
			if (mark.kind === 'event') this.actions.selectEvent(mark.path);
			else this.actions.openScene(mark.path);
		});
	}

	private renderLaneLabel(lane: KnowledgeLane, top: number, color: string | null): void {
		const label = this.layer.createDiv({ cls: `saga-kt-lane-label is-${lane.kind}` });
		label.setCssProps({ '--saga-et-top': `${top}px` });
		if (color) label.createSpan({ cls: 'saga-kt-lane-dot', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-kt-color': color });
		if (lane.kind === 'reader') {
			iconSpan(label, 'glasses', 'saga-kt-lane-icon');
			label.createSpan({ cls: 'saga-kt-lane-name', text: 'Reader' });
		} else {
			const name = label.createEl('button', { cls: 'saga-kt-lane-name', text: lane.label, attr: { type: 'button' } });
			if (lane.kind === 'learner' && lane.learner) {
				const path = lane.learner;
				setTooltip(name, `Open ${lane.label}`);
				name.addEventListener('click', () => this.actions.openNote(path));
			} else {
				setTooltip(name, `Show ${lane.label}`);
				name.addEventListener('click', () => this.setFilter('item', lane.itemId));
			}
		}
		if (lane.initial) label.createSpan({ cls: 'saga-kt-lane-tag', text: 'Initial' });
		if (lane.note) label.createSpan({ cls: 'saga-kt-lane-note', text: lane.note });
		if (lane.recorded !== undefined && lane.recorded > 0) {
			const count = this.layer.createDiv({ cls: 'saga-kt-lane-count', text: `${lane.recorded} recorded` });
			count.setCssProps({ '--saga-et-top': `${top}px` });
			setTooltip(count, 'Recorded learners at every anchor; not a count at one point in time');
		}
	}

	/** The cursor: a World point whose counts come from the prepared resolver, so moving it reads nothing. */
	private renderCursor(height: number): void {
		if (this.mode !== 'world' || this.cursor === null) return;
		const x = this.px(this.cursor);
		if (x < 0 || x > this.stage.clientWidth) return;
		this.layer.createDiv({ cls: 'saga-kt-cursor', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-et-x': `${x}px`, '--saga-et-height': `${height - HEADER}px` });
		const label = this.layer.createDiv({ cls: 'saga-kt-cursor-label' });
		label.setCssProps({ '--saga-et-x': `${x}px` });
		const resolver = this.data?.resolver, item = this.filters.item;
		let text = 'Cursor';
		if (item && resolver) {
			const counts = resolver.counts(item, { kind: 'point', at: this.cursor });
			text = counts ? COUNT_ORDER.flatMap(key => counts[key] || key === 'knows' ? [`${counts[key]} ${COUNT_LABELS[key]}`] : []).join(' · ') : 'Not available at this point';
		} else if (!item) text = this.filters.character ? 'States at the cursor' : 'Learners who know, per item';
		label.createSpan({ text });
		const clear = label.createEl('button', { cls: 'clickable-icon saga-kt-cursor-clear', attr: { type: 'button', 'aria-label': 'Clear cursor' } });
		setIcon(clear, 'x');
		clear.addEventListener('click', () => { this.cursor = null; this.requestStage(); });
	}

	private bindStage(): void {
		let drag: { pointer: number; x: number; start: number; moved: boolean } | null = null;
		this.stage.addEventListener('pointerdown', event => {
			if (event.button !== 0 || (event.target as HTMLElement).closest('button')) return;
			drag = { pointer: event.pointerId, x: event.clientX, start: this.start, moved: false };
			this.stage.setPointerCapture(event.pointerId);
		});
		this.stage.addEventListener('pointermove', event => {
			if (!drag || event.pointerId !== drag.pointer || !this.scale) return;
			if (Math.abs(event.clientX - drag.x) > 3) { drag.moved = true; this.stage.addClass('is-dragging'); }
			if (!drag.moved) return;
			this.start = this.axis.offset(drag.start, drag.x - event.clientX, this.scale);
			this.requestStage();
		});
		const end = (event: PointerEvent, place: boolean) => {
			if (!drag || event.pointerId !== drag.pointer) return;
			const click = !drag.moved;
			drag = null;
			this.stage.removeClass('is-dragging');
			// A click without a drag places the World time cursor there.
			if (place && click && this.mode === 'world' && this.scale) {
				const rect = this.stage.getBoundingClientRect();
				this.cursor = this.axis.offset(this.start, event.clientX - rect.left, this.scale);
				this.requestStage();
			}
		};
		this.stage.addEventListener('pointerup', event => end(event, true));
		this.stage.addEventListener('pointercancel', event => end(event, false));
		this.stage.addEventListener('wheel', event => {
			if (!this.scale) return;
			// A vertical wheel scrolls a view whose lanes overflow; otherwise it pans, as in the Timeline.
			const vertical = Math.abs(event.deltaY) > Math.abs(event.deltaX);
			if (vertical && !event.ctrlKey && !event.metaKey && !event.shiftKey && this.root.scrollHeight > this.root.clientHeight + 1) return;
			event.preventDefault();
			const rect = this.stage.getBoundingClientRect();
			if (event.ctrlKey || event.metaKey) this.zoomBy(Math.exp(-event.deltaY * 0.0025), event.clientX - rect.left);
			else { this.start = this.axis.offset(this.start, vertical ? event.deltaY : event.deltaX, this.scale); this.requestStage(); }
		}, { passive: false });
		this.stage.addEventListener('keydown', event => {
			if (event.target !== this.stage || !this.scale) return;
			const step = this.stage.clientWidth * 0.15;
			if (event.key === 'ArrowLeft') this.start = this.axis.offset(this.start, -step, this.scale);
			else if (event.key === 'ArrowRight') this.start = this.axis.offset(this.start, step, this.scale);
			else if (event.key === '+' || event.key === '=') { this.zoomBy(1.6); event.preventDefault(); return; }
			else if (event.key === '-') { this.zoomBy(1 / 1.6); event.preventDefault(); return; }
			else if (event.key === '0') this.fit();
			else if (event.key === 'Escape' && this.cursor !== null) this.cursor = null;
			else return;
			event.preventDefault();
			this.requestStage();
		});
	}

	private bindMinimap(): void {
		let pointer: number | null = null;
		const moveTo = (clientX: number) => {
			const rect = this.minimapTrack.getBoundingClientRect();
			if (!rect.width || !this.scale) return;
			const [from, to] = this.extent(), { axis } = this, fit = this.fitScale();
			const at = axis.offset(from, (clientX - rect.left) / rect.width * axis.distance(from, to, fit), fit);
			this.start = axis.offset(at, -this.stage.clientWidth / 2, this.scale);
			this.requestStage();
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

	/** Where a position lies in the minimap, as a share of the whole timeline as Fit draws it, its breaks included. */
	private minimapShare(): (value: number) => number {
		const [from, to] = this.extent(), { axis } = this, fit = this.fitScale(), total = axis.distance(from, to, fit);
		return value => axis.distance(from, value, fit) / total;
	}

	private renderMinimapDots(): void {
		this.minimapDots.empty();
		this.minimapTicks.empty();
		const presentation = this.presentation;
		if (!presentation) return;
		const [from, to] = this.extent(), share = this.minimapShare();
		for (const gap of this.axis.breaks) this.minimapDots.createDiv({ cls: 'saga-et-minimap-break' })
			.setCssProps({ '--saga-et-left': `${share(gap.from) * 100}%`, '--saga-et-width': `${(share(gap.to) - share(gap.from)) * 100}%` });
		const seen = new Set<string>();
		for (const lane of presentation.lanes) for (const mark of lane.marks) {
			if (seen.has(`${mark.kind}:${mark.path}`)) continue;
			seen.add(`${mark.kind}:${mark.path}`);
			const card = presentation.cards.find(candidate => candidate.path === mark.path);
			const dot = this.minimapDots.createDiv({ cls: `saga-et-minimap-dot${mark.kind === 'reader' ? ' saga-kt-minimap-reader' : ''}` });
			dot.setCssProps({ '--saga-et-left': `${share(mark.at) * 100}%` });
			if (card) withColor(dot, categoryVisual(card.event.event).color);
		}
		const width = this.minimapTrack.clientWidth || this.stage.clientWidth;
		if (!width) return;
		// The minimap's own px per unit, where it runs at true scale.
		const scale = this.fitScale() * width / Math.max(this.stage.clientWidth, 1);
		for (const tick of this.ticks(from, to, scale, 80)) {
			this.minimapTicks.createDiv({ cls: 'saga-et-minimap-tick', text: tick.label }).setCssProps({ '--saga-et-left': `${share(tick.value) * 100}%` });
		}
	}

	private renderMinimapWindow(): void {
		const share = this.minimapShare();
		const left = Math.max(0, share(this.start)), right = Math.min(1, share(this.axis.offset(this.start, this.stage.clientWidth, this.scale)));
		this.minimapWindow.setCssProps({ '--saga-et-left': `${left * 100}%`, '--saga-et-width': `${Math.max(0, right - left) * 100}%` });
	}

	/** Everything the axis cannot place, grouped with its reason: no fake coordinates. */
	private renderTray(): void {
		this.tray.empty();
		const entries = this.presentation?.tray ?? [];
		const calendar = this.data?.source?.scale?.name ?? 'this calendar';
		for (const group of KNOWLEDGE_TRAY_GROUPS) {
			const members = entries.filter(entry => entry.group === group);
			if (!members.length) continue;
			this.tray.createDiv({ cls: 'saga-et-tray-title', text: `${TRAY_TITLES[group](calendar)} (${members.length})` });
			const list = this.tray.createDiv({ cls: 'saga-et-tray-list' });
			for (const entry of members) this.trayChip(list, entry, group);
		}
	}

	private trayChip(list: HTMLElement, entry: KnowledgeTrayEntry, group: KnowledgeTrayGroup): void {
		const chip = list.createEl('button', { cls: 'saga-et-tray-item', attr: { type: 'button' } });
		iconSpan(chip, TRAY_ICONS[group], 'saga-et-category-icon');
		chip.createSpan({ cls: 'saga-et-title', text: entry.label });
		if (entry.path) chip.createSpan({ cls: 'saga-et-meta', text: titleOf(entry.path) });
		setTooltip(chip, [entry.label, entry.path ?? '', entry.reason].filter(Boolean).join('\n'));
		const path = entry.path;
		chip.addEventListener('click', () => {
			if (path && this.data?.source?.events.has(path)) this.actions.selectEvent(path);
			else if (path && group !== 'attention') this.actions.openScene(path);
			else this.actions.openItem(entry.itemId);
		});
	}
}

const COUNT_ORDER = ['knows', 'learns-later', 'forgot', 'uncertain', 'needs-attention', 'not-recorded'] as const;
const COUNT_LABELS: Record<(typeof COUNT_ORDER)[number], string> = {
	knows: 'know', 'learns-later': 'learn later', forgot: 'forgot', uncertain: 'uncertain', 'needs-attention': 'need attention', 'not-recorded': 'not recorded',
};
const STATE_LABELS: Record<string, string> = {
	knows: 'Knows', 'learns-later': 'Learns later', forgot: 'Forgot', uncertain: 'Uncertain', 'needs-attention': 'Needs attention', 'not-recorded': 'Not recorded',
};

/** The Base file a Bases view's container belongs to, through the public leaf/view API; null when embedded. */
function hostLeaf(host: KnowledgeTimelineHost, container: HTMLElement): WorkspaceLeaf | null {
	return host.plugin.app.workspace.getLeavesOfType('bases').find(leaf => leaf.view.containerEl.contains(container)) ?? null;
}
function leafFile(leaf: WorkspaceLeaf | null): TFile | null {
	const file = (leaf?.view as { file?: unknown } | undefined)?.file;
	return file instanceof TFile ? file : null;
}

/**
 * Registers the Knowledge Bases view, guarded like the Timeline: Obsidian < 1.10 has no Bases API and
 * `registerBasesView` returns false when Bases is disabled. One view type serves the project and the Series Timeline Base.
 */
export function registerKnowledgeTimelineView(host: KnowledgeTimelineHost): boolean {
	const { plugin } = host;
	if (!requireApiVersion('1.10.0')) return false;
	class KnowledgeTimelineView extends BasesView implements KnowledgeTimelineInstance {
		readonly type = KNOWLEDGE_TIMELINE_VIEW;
		private readonly renderer: KnowledgeTimelineRenderer;
		private consumer: KnowledgeConsumer | null = null;
		private consumerOwner = '';
		private readout: KnowledgeReadout | string | null = null;
		private timer: number | null = null;
		private result: KnowledgeTimelineBindingResult | null = null;
		private readonly resize = new ResizeObserver(() => this.renderer.resized());

		constructor(controller: QueryController, private readonly container: HTMLElement) {
			super(controller);
			const app = plugin.app;
			this.renderer = new KnowledgeTimelineRenderer(container, {
				selectEvent: path => host.selectEvent(path, this.result?.status === 'bound' && this.result.binding.kind === 'series' ? 'series' : 'project'),
				openScene: path => { void plugin.planning.openScene(path).catch(error => new Notice(issue(error))); },
				openNote: path => { void app.workspace.openLinkText(path, '', false); },
				openItem: itemId => { void plugin.openKnowledge({ itemId }).catch(error => new Notice(issue(error))); },
				chooseCalendar: key => { const owner = this.ownerOf(); if (owner) plugin.timelineCalendarChoices.set(owner, key); },
				name: path => plugin.loreIndex.get(path)?.title ?? titleOf(path),
				showEvents: () => { void switchTimelineBaseView(host, container, 'timeline').catch(error => new Notice(issue(error))); },
			});
		}

		onload(): void {
			this.register(host.links.add(this));
			this.register(plugin.subscribeProjectSettings(() => this.schedule()));
			this.register(host.subscribeSelection(() => this.renderer.setSelected(host.selectedEvent())));
			// A display-calendar change invalidates the source; the consumer reads again at once.
			this.register(plugin.timelineCalendarChoices.subscribe(() => this.consumer?.refresh()));
			this.renderer.setSelected(host.selectedEvent());
			this.resize.observe(this.renderer.root);
			this.schedule();
		}
		onunload(): void {
			this.resize.disconnect();
			if (this.timer !== null) window.clearTimeout(this.timer);
			this.timer = null;
			this.closeConsumer();
			this.renderer.dispose();
		}
		onDataUpdated(): void { this.schedule(); }

		// ── KnowledgeTimelineInstance ──
		basePath(): string | null { return leafFile(hostLeaf(host, this.container))?.path ?? null; }
		binding(): KnowledgeTimelineBinding | null {
			const result = this.resolveBinding();
			return result.status === 'bound' ? result.binding : null;
		}
		visible(): boolean { return this.renderer.root.isShown(); }
		leaf(): WorkspaceLeaf | null { return hostLeaf(host, this.container); }
		focusItem(itemId: string): void { this.renderer.focusItem(itemId); }

		private resolveBinding(): KnowledgeTimelineBindingResult {
			return knowledgeTimelineBinding({ project: this.config?.get(PLOTLINE_BASE_PROJECT_KEY), series: this.config?.get(SERIES_TIMELINE_BASE_KEY) },
				this.basePath(), plugin.settings);
		}
		private ownerOf(): { kind: 'project' | 'series'; id: string } | null {
			const result = this.result;
			if (result?.status !== 'bound') return null;
			if (result.binding.kind === 'series') return { kind: 'series', id: result.binding.id };
			const project = plugin.settings.projects.find(record => record.id === result.binding.id);
			return project?.seriesId ? { kind: 'series', id: project.seriesId } : { kind: 'project', id: result.binding.id };
		}
		private closeConsumer(): void { this.consumer?.close(); this.consumer = null; this.consumerOwner = ''; this.readout = null; }

		/** Settings, Base rows and readouts arrive in bursts; one derivation follows them. */
		private schedule(): void {
			if (this.timer !== null) return;
			this.timer = window.setTimeout(() => { this.timer = null; this.derive(); }, 120);
		}

		/** The binding must name the active project's own Knowledge owner: zero or ambiguous rows never pick one. */
		private derive(): void {
			const settings = plugin.settings, result = this.result = this.resolveBinding();
			if (result.status === 'missing') {
				this.closeConsumer();
				this.renderer.showMessage(`This Knowledge view belongs to a Saga ${result.kind} that no longer exists.`);
				return;
			}
			const active = plugin.getActiveProject();
			if (result.status === 'unbound') {
				this.closeConsumer();
				const actions: { label: string; run: () => void }[] = [];
				if (active) actions.push({ label: `Bind to ${active.name}`, run: () => this.bind('project', active.id) });
				const series = active?.seriesId ? settings.series.find(record => record.id === active.seriesId) : undefined;
				if (series) actions.push({ label: `Bind to ${series.name}`, run: () => this.bind('series', series.id) });
				this.renderer.showMessage(`${result.reason} Choose the owner it shows.`, actions);
				return;
			}
			const owner = this.ownerOf()!, binding = result.binding;
			const activeOwner = active ? active.seriesId ? { kind: 'series' as const, id: active.seriesId } : { kind: 'project' as const, id: active.id } : null;
			if (!activeOwner || !sameOwner(owner, activeOwner)) {
				this.closeConsumer();
				const target = binding.kind === 'project' ? settings.projects.find(record => record.id === binding.id)
					: orderedSeriesProjects(settings.projects, binding.id)[0];
				const name = binding.kind === 'project' ? target?.name : settings.series.find(record => record.id === binding.id)?.name;
				this.renderer.showMessage(`Switch to ${binding.kind === 'project' ? name ?? 'its project' : `a project in ${name ?? 'its Series'}`} to explore this knowledge.`,
					target ? [{ label: `Switch to ${target.name}`, run: () => { void plugin.activateProject(target.id); } }] : []);
				return;
			}
			const key = `${owner.kind}:${owner.id}`;
			if (!this.consumer || this.consumerOwner !== key) {
				this.closeConsumer();
				this.consumerOwner = key;
				this.consumer = new KnowledgeConsumer(plugin, this.renderer.root, snapshot => ({
					items: snapshot.items, events: snapshot.items.length > 0, scenes: snapshot.items.length > 0, stories: true, axis: 'both',
				}), readout => { this.readout = readout; this.schedule(); });
				return;
			}
			const readout = this.readout;
			if (readout === null) return;
			if (typeof readout === 'string') { this.renderer.showMessage(readout, [{ label: 'Retry', run: () => this.consumer?.refresh() }]); return; }
			if (!sameOwner(readout.snapshot.scope.owner, owner)) return;
			const displayProject = binding.kind === 'project' && owner.kind === 'series' ? binding.id : null;
			const links = (item: KnowledgeItem) => readout.stories?.reverse.get(item.id) ?? [];
			const items = displayProject ? readout.snapshot.items.filter(item => knowledgeConcernsProject(item, links(item), displayProject)) : readout.snapshot.items;
			const visible = new Set((this.data?.data ?? []).map(entry => entry.file.path));
			const scopeName = displayProject ? settings.projects.find(record => record.id === displayProject)?.name ?? 'This project'
				: owner.kind === 'series' ? settings.series.find(record => record.id === owner.id)?.name ?? 'Series' : active?.name ?? 'Project';
			this.renderer.setData({
				items, source: readout.source ?? null, resolver: readout.resolver ?? null, path: readout.path, stories: readout.stories,
				visible, displayProject, scopeLabel: displayProject ? `${scopeName} (Series knowledge)` : scopeName, issues: readout.issues,
			});
			const pending = host.links.claim(this);
			if (pending) this.renderer.focusItem(pending);
		}

		/** Explicit binding of a manually added entry, through the view's own config (it saves only this entry). */
		private bind(kind: 'project' | 'series', id: string): void {
			try { this.config.set(knowledgeBindingKey(kind), id); } catch (error) { new Notice(`Could not bind the Knowledge view: ${issue(error)}`); return; }
			this.schedule();
		}
	}
	return plugin.registerBasesView(KNOWLEDGE_TIMELINE_VIEW, {
		name: 'Knowledge',
		icon: 'book-key',
		factory: (controller, containerEl) => new KnowledgeTimelineView(controller, containerEl),
	});
}

/**
 * **Show on Timeline**: the item in the Knowledge view of the owner's Timeline Base: the Series Base for Series scope,
 * else the project's. A visible Knowledge view of that Base is focused directly. Otherwise a missing Base is created and
 * a Base without a Knowledge entry gains one, without a confirmation since neither writes over anything; then the Base opens on that entry.
 */
export async function showKnowledgeOnTimeline(host: KnowledgeTimelineHost, itemId: string, seriesScope: boolean): Promise<void> {
	const { plugin } = host, { app } = plugin;
	const project = plugin.getActiveProject();
	if (!project) throw new Error('Choose an active project first.');
	if (!requireApiVersion('1.10.0') || !plugin.knowledgeTimelineRegistered) throw new Error('Enable the Bases core plugin to show knowledge on the Timeline.');
	const series = seriesScope && project.seriesId ? project.seriesId : null;
	const kind = series ? 'series' : 'project', id = series ?? project.id;
	const scope = plugin.getEffectiveTimelineScope(project.id);
	if (scope.status !== 'ready') throw new Error(scope.message ?? 'The project has no usable Planning root.');
	const basePath = series ? seriesTimelineBasePath(scope.planningRoot ?? '/') : `${configuredPathKey(scope.projectFolder ?? '')}/${PROJECT_TIMELINE_BASE_FILE}`;
	const current = () => plugin.getActiveProject()?.id === project.id;
	const matches = (instance: KnowledgeTimelineInstance) => {
		const binding = instance.binding();
		return instance.basePath()?.toLocaleLowerCase() === basePath.toLocaleLowerCase() && binding?.kind === kind && binding.id === id;
	};
	const shown = host.links.live().find(instance => matches(instance) && instance.visible());
	if (shown) {
		shown.focusItem(itemId);
		const leaf = shown.leaf();
		if (leaf) await app.workspace.revealLeaf(leaf);
		return;
	}
	const folderPath = basePath.includes('/') ? basePath.slice(0, basePath.lastIndexOf('/')) : '';
	const find = () => {
		const folder = folderPath ? app.vault.getAbstractFileByPath(folderPath) : app.vault.getRoot();
		return folder instanceof TFolder ? folder.children.find(child => child.name.toLocaleLowerCase() === basePath.slice(basePath.lastIndexOf('/') + 1).toLocaleLowerCase()) ?? null : null;
	};
	let file = find();
	if (!file) {
		const result = await createTimelineBaseOnRequest(app, scope, !!series, {
			customView: plugin.timelineViewRegistered, knowledgeView: true,
			calendarColumns: timelineCalendarsRelevant(plugin.settings, { kind: 'project', id: project.id }, []),
			claimProjectFolder: () => plugin.claimProjectFolder(project.id),
		});
		if (result.status === 'unavailable' || result.status === 'failed') throw new Error(result.message);
		file = find();
	}
	if (!isBaseFile(file)) throw new Error(`${basePath} is occupied by another item.`);
	if (!current()) throw new Error('The active project changed.');
	const base = file;
	const plan = planKnowledgeViewEntry(await app.vault.read(base), kind, id);
	if (plan.status === 'refused') throw new Error(`Could not add a Knowledge view to ${base.path}: ${plan.reason}`);
	const name = await enableKnowledgeTimelineView(app, base, kind, id, current);
	host.links.request(base.path, kind, id, itemId);
	const open = app.workspace.getLeavesOfType('bases').find(leaf => leafFile(leaf) === base);
	const state = { subpath: `#${name}` };
	if (open) { await app.workspace.revealLeaf(open); open.setEphemeralState(state); }
	else await app.workspace.getLeaf('tab').openFile(base, { active: true, eState: state });
	// The view that shows the entry claims the item once it has validated the binding; one already open does so now.
	for (const instance of host.links.live()) if (matches(instance)) { const pending = host.links.claim(instance); if (pending) instance.focusItem(pending); }
}

/**
 * The Events / Knowledge switch: shows the other view of the same Base in the same leaf, by name through the native link
 * subpath. Knowledge is bound like the Timeline view it switches from; a Base without a Knowledge entry gains one only
 * at once, through the same guarded, non-destructive edit as **Show on Timeline**.
 */
export async function switchTimelineBaseView(host: KnowledgeTimelineHost, container: HTMLElement, to: 'knowledge' | 'timeline',
	stored: { project: unknown; series: unknown } = { project: undefined, series: undefined }): Promise<void> {
	const { app } = host.plugin, leaf = hostLeaf(host, container), file = leafFile(leaf);
	if (!leaf || !isBaseFile(file)) throw new Error('Open the Timeline Base itself to switch between its views.');
	let name: string | null;
	if (to === 'timeline') {
		name = timelineViewName(await app.vault.read(file));
		if (!name) throw new Error(`${file.path} has no Timeline view. Add one from the Base’s view menu.`);
	} else {
		const result = knowledgeTimelineBinding(stored, file.path, host.plugin.settings);
		if (result.status !== 'bound') throw new Error('This Timeline view is not bound to a Saga project or Series, so Saga cannot tell whose knowledge to show.');
		const { kind, id } = result.binding, content = await app.vault.read(file), plan = planKnowledgeViewEntry(content, kind, id);
		if (plan.status === 'refused') throw new Error(`Could not add a Knowledge view to ${file.path}: ${plan.reason}`);
		name = await enableKnowledgeTimelineView(app, file, kind, id, () => leafFile(leaf) === file);
	}
	leaf.setEphemeralState({ subpath: `#${name}` });
}
