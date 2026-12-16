import { ItemView, Modal, Notice, Setting, setIcon, setTooltip, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import { niceStep } from '../statistics/project-statistics';
import { orderedSeriesProjects, type SagaProject, type SagaSeries } from '../core/projects';
import { localDateKey, validDateKey, type WritingCounts, type WritingHistoryAggregate } from '../writing-history/writing-history';
import type { WritingHistoryStore } from '../writing-history/writing-history-storage';
import type { WritingHistoryTracker } from '../writing-history/writing-history-tracker';
import {
	addDays,
	autoGrouping,
	periodStart,
	calendarWeeks,
	change,
	comparisonRange,
	goalProgress,
	goalsFor,
	goalValue,
	groupingOptions,
	isWritingScopeKey,
	measure,
	observedRange,
	periodRange,
	projectBreakdown,
	projectScope,
	rangeLength,
	seriesScope,
	shiftPeriod,
	summarizeRange,
	WRITING_GOAL_MAX,
	WRITING_GOAL_PERIODS,
	writingBuckets,
	WritingHistoryReader,
	writingRecords,
	writingScope,
	type DateRange,
	type RangeSummary,
	type WritingBucket,
	type WritingGoal,
	type WritingGoalMetric,
	type WritingGoalPeriod,
	type WritingGoalProgress,
	type WritingGoalSettings,
	type WritingGrouping,
	type WritingMeasure,
	type WritingPeriod,
	type WritingRecords,
	type WritingScopeKey,
	type WritingUnit,
} from '../writing-history/writing-history-statistics';
import { num, pct, plural, Renderer, share } from './statistics-renderer';
import { GOAL_PERIOD_LABEL, goalMeters, goalMetricLabel, longDate, shortDate, signed } from './writing-activity-panel';

export const VIEW_TYPE_WRITING_HISTORY = 'saga-writing-history';

export interface WritingHistoryViewHost {
	tracker: () => WritingHistoryTracker;
	goals: WritingGoalSettings;
	settings: () => { projects: readonly SagaProject[]; series: readonly SagaSeries[] };
	/** Project/Series settings transitions (names, membership). */
	subscribeSettings: (listener: () => void) => () => void;
	/** Today's local date key. */
	today: () => string;
	/** Writes a CSV of one scope's recorded days. */
	exportHistory: (scope: WritingScopeKey, label: string) => Promise<void>;
	/** Chooses another tool's CSV and opens the import dialog. */
	importHistory: () => void;
}

const PERIODS: readonly { id: WritingPeriod; label: string }[] = [
	{ id: 'day', label: 'Day' }, { id: 'week', label: 'Week' }, { id: 'month', label: 'Month' }, { id: 'year', label: 'Year' }, { id: 'custom', label: 'Custom' }];
const GROUPINGS: readonly { id: WritingGrouping; label: string }[] = [{ id: 'day', label: 'Days' }, { id: 'week', label: 'Weeks' }, { id: 'month', label: 'Months' }, { id: 'year', label: 'Years' }];
const MEASURES: readonly { id: WritingMeasure; label: string }[] = [{ id: 'added', label: 'Added' }, { id: 'removed', label: 'Removed' }, { id: 'net', label: 'Net' }];
/** The calendar shows at most this many weeks: the end of a longer range. */
const CALENDAR_WEEKS = 53;
/** Space between calendar days, in pixels (`.saga-wh-calendar` gap in styles.css). */
const CALENDAR_GAP = 3;

/** What the leaf remembers; `anchor` null follows today, so the view moves to the new period at midnight. */
export interface WritingHistoryViewState {
	scope: WritingScopeKey;
	period: WritingPeriod;
	anchor: string | null;
	from: string;
	to: string;
	grouping: WritingGrouping | 'auto';
	unit: WritingUnit;
	show: WritingMeasure[];
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
export function normalizeWritingHistoryViewState(value: unknown, today: string): WritingHistoryViewState {
	const state = isRecord(value) ? value : {};
	let from = validDateKey(state.from) ? state.from : addDays(today, -364), to = validDateKey(state.to) ? state.to : today;
	if (from > to) [from, to] = [to, from];
	const show = Array.isArray(state.show) ? MEASURES.map(item => item.id).filter(id => (state.show as unknown[]).includes(id)) : [];
	return {
		scope: isWritingScopeKey(state.scope) ? state.scope : 'all',
		period: PERIODS.some(item => item.id === state.period) ? state.period as WritingPeriod : 'month',
		anchor: validDateKey(state.anchor) && state.anchor <= today ? state.anchor : null,
		from, to,
		grouping: state.grouping === 'auto' || GROUPINGS.some(item => item.id === state.grouping) ? state.grouping as WritingGrouping | 'auto' : 'auto',
		unit: state.unit === 'characters' ? 'characters' : 'words',
		show: show.length ? show : MEASURES.map(item => item.id),
	};
}

/**
 * What a drill-down replaces and Back restores: the scope, the period with its anchor or custom range, and the
 * chart grouping shown with it. Unit and shown values are display preferences and stay as they are.
 */
export type WritingHistoryReturn = Pick<WritingHistoryViewState, 'scope' | 'period' | 'anchor' | 'from' | 'to' | 'grouping'>;
const returnLevel = (state: WritingHistoryViewState): WritingHistoryReturn =>
	({ scope: state.scope, period: state.period, anchor: state.anchor, from: state.from, to: state.to, grouping: state.grouping });

export interface WritingScopeOption { key: WritingScopeKey; label: string; group: 'all' | 'series' | 'project' }
/**
 * All projects, then each Series and each project: the configured ones, plus any that only remain in recorded
 * history (removed from Settings), so their writing stays reachable.
 */
export function writingScopeOptions(settings: { projects: readonly SagaProject[]; series: readonly SagaSeries[] }, aggregate: WritingHistoryAggregate | null): WritingScopeOption[] {
	const options: WritingScopeOption[] = [{ key: 'all', label: 'All projects', group: 'all' }];
	const byName = (a: { label: string }, b: { label: string }) => a.label.localeCompare(b.label);
	const series = settings.series.map(record => ({ key: seriesScope(record.id), label: record.name, group: 'series' as const }));
	for (const [id, name] of aggregate?.seriesNames ?? []) if (!settings.series.some(record => record.id === id)) series.push({ key: seriesScope(id), label: `${name} (removed)`, group: 'series' });
	const projects: WritingScopeOption[] = [];
	for (const record of [...settings.series].sort((a, b) => a.name.localeCompare(b.name)))
		for (const project of orderedSeriesProjects([...settings.projects], record.id)) projects.push({ key: projectScope(project.id), label: `${project.name} · ${record.name}`, group: 'project' });
	const standalone = settings.projects.filter(project => !project.seriesId || !settings.series.some(record => record.id === project.seriesId))
		.map(project => ({ key: projectScope(project.id), label: project.name, group: 'project' as const })).sort(byName);
	const removed: WritingScopeOption[] = [];
	for (const [id, name] of aggregate?.projectNames ?? []) if (!settings.projects.some(project => project.id === id)) removed.push({ key: projectScope(id), label: `${name} (removed)`, group: 'project' });
	return [...options, ...series.sort(byName), ...projects, ...standalone, ...removed.sort(byName)];
}

const parseKey = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
const monthName = (key: string, month: 'long' | 'short' = 'long') => parseKey(key).toLocaleDateString(undefined, { month, year: 'numeric' });
const weekdayDate = (key: string) => parseKey(key).toLocaleDateString(undefined, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
const UNIT_LABEL: Record<WritingUnit, string> = { words: 'Words', characters: 'Characters' };
const BREAKDOWN_TITLE: Record<WritingGrouping, string> = { day: 'Daily', week: 'Weekly', month: 'Monthly', year: 'Yearly' };

function rangeTitle(period: WritingPeriod, range: DateRange): string {
	if (period === 'day') return weekdayDate(range.from);
	if (period === 'month') return monthName(range.from);
	if (period === 'year') return range.from.slice(0, 4);
	return `${shortDate(range.from)} – ${longDate(range.to)}`;
}
function bucketTitle(bucket: DateRange, grouping: WritingGrouping): string {
	if (grouping === 'day') return weekdayDate(bucket.from);
	if (grouping === 'week') return bucket.from === bucket.to ? longDate(bucket.from) : `${shortDate(bucket.from)} – ${longDate(bucket.to)}`;
	return grouping === 'month' ? monthName(bucket.from) : bucket.from.slice(0, 4);
}

/**
 * A monotone cubic curve through points one unit apart (Fritsch–Carlson tangents): a gentle bend at each point that
 * never overshoots it, so the line never rises above or dips below the markers it joins.
 */
export function smoothPath(points: readonly [number, number][]): string {
	const slopes = points.slice(1).map((point, index) => point[1] - points[index]![1]);
	const tangents = points.map((_, index) => index === 0 ? slopes[0]! : index === points.length - 1 ? slopes[index - 1]!
		: slopes[index - 1]! * slopes[index]! <= 0 ? 0 : (slopes[index - 1]! + slopes[index]!) / 2);
	slopes.forEach((slope, index) => {
		if (!slope) { tangents[index] = tangents[index + 1] = 0; return; }
		const a = tangents[index]! / slope, b = tangents[index + 1]! / slope, length = a * a + b * b;
		if (length > 9) { const scale = 3 / Math.sqrt(length); tangents[index] = scale * a * slope; tangents[index + 1] = scale * b * slope; }
	});
	const round = (value: number) => Math.round(value * 10000) / 10000;
	return points.reduce((path, [x, y], index) => {
		if (!index) return `M${round(x)},${round(y)}`;
		const [px, py] = points[index - 1]!, step = (x - px) / 3;
		return `${path} C${round(px + step)},${round(py + tangents[index - 1]! * step)} ${round(x - step)},${round(y - tangents[index]! * step)} ${round(x)},${round(y)}`;
	}, '');
}

/**
 * The column count giving the largest whole-pixel squares for `count` days laid out row by row in a box; on a tie the
 * fewer columns (a fuller last row) win.
 */
export function calendarColumns(count: number, width: number, height: number, gap: number): { columns: number; cell: number } {
	let best = { columns: Math.max(1, count), cell: 0 };
	for (let columns = 1; columns <= count; columns++) {
		const rows = Math.ceil(count / columns);
		const cell = Math.floor(Math.min((width - (columns - 1) * gap) / columns, (height - (rows - 1) * gap) / rows));
		if (cell > best.cell) best = { columns, cell };
	}
	return best;
}

/** Everything one render shows; its JSON is the rebuild signature. */
interface Model {
	state: WritingHistoryViewState;
	today: string;
	range: DateRange;
	grouping: WritingGrouping;
	groupings: WritingGrouping[];
	observed: DateRange;
	trackingStart: string | null;
	scopeLabel: string;
	recorded: boolean;
	summary: RangeSummary;
	compareLabel: string;
	buckets: WritingBucket[];
	records: WritingRecords;
	goals: WritingGoalProgress[];
	projects: { id: string; name: string; series: string; added: number; removed: number; net: number; activeDays: number }[] | null;
	/** A month calendar (Day, Week, Month, a custom range inside one month) or week columns (Year, longer ranges). */
	/** A month calendar (Day, Week, Month, a custom range inside one month) or one continuous block of days (Year, longer ranges). */
	calendar: { mode: 'month' | 'days'; range: DateRange; days: Record<string, WritingCounts> };
	warnings: string[];
}

/**
 * The Writing History workspace view: one scope (all projects, a project or a Series), one period (day, week,
 * month, year or custom range) and one unit, over Writing History's authoritative records. It only reads; goals
 * are written through the settings-backed goal store. Recorded writing, goal and settings changes re-render it
 * (coalesced, and only when the shown output changed); while hidden it only marks itself dirty. Closing it never
 * affects recording, which belongs to the plugin-lifetime tracker.
 */
export class WritingHistoryView extends ItemView {
	private state: WritingHistoryViewState;
	private root: HTMLElement | null = null;
	private subtitle: HTMLElement | null = null;
	private toolbar: HTMLElement | null = null;
	private content: HTMLElement | null = null;
	private readonly ui: Renderer<'history'>;
	private reader: WritingHistoryReader | null = null;
	private unsubscribers: (() => void)[] = [];
	private timer: number | null = null;
	private midnight: number | null = null;
	private signature = '';
	private toolbarSignature = '';
	private dirty = false;
	private resize: ResizeObserver | null = null;
	/** Sizes the current continuous calendar's squares to its frame; replaced with each page build. */
	private calendarLayout: ResizeObserver | null = null;
	/**
	 * Same-leaf drill-downs (a column, day, record, breakdown row or project) push the view they replace; Back pops
	 * one level. Ordinary navigation (scope, period, Previous/Next/Today, dates, unit) discards them. View memory
	 * only: never part of the leaf state, so nothing is saved with the workspace.
	 */
	private returns: WritingHistoryReturn[] = [];

	constructor(leaf: WorkspaceLeaf, private readonly host: WritingHistoryViewHost) {
		super(leaf);
		this.state = normalizeWritingHistoryViewState(null, host.today());
		this.ui = new Renderer<'history'>({ open: () => {}, chapter: () => {}, node: () => {}, page: () => {}, pageLabel: () => '' });
	}

	getViewType(): string { return VIEW_TYPE_WRITING_HISTORY; }
	getDisplayText(): string { return 'Writing history'; }
	getIcon(): string { return 'bar-chart-2'; }

	getState(): Record<string, unknown> { return { ...this.state, show: [...this.state.show] }; }
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		// Opening or restoring the leaf from outside is navigation of its own, not a step to return from.
		this.returns = [];
		this.state = normalizeWritingHistoryViewState({ ...this.state, ...(isRecord(state) ? state : {}) }, this.host.today());
		this.refresh();
		await super.setState(state, result);
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		const root = this.root = this.contentEl.createDiv({ cls: 'saga-project-statistics saga-writing-history' });
		const header = root.createDiv({ cls: 'saga-wh-header' });
		setIcon(header.createDiv({ cls: 'saga-ps-card-icon', attr: { 'aria-hidden': 'true' } }), 'bar-chart-2');
		const heading = header.createDiv({ cls: 'saga-wh-heading' });
		heading.createEl('h2', { text: 'Writing history' });
		this.subtitle = heading.createDiv({ cls: 'saga-ps-subtitle' });
		const actions = header.createDiv({ cls: 'saga-wh-actions' });
		const action = (icon: string, label: string, run: () => void) => {
			// The name stays on the button when a narrow leaf hides its label (R-02).
			const button = actions.createEl('button', { cls: 'saga-wh-action', attr: { type: 'button', 'aria-label': label } });
			setIcon(button.createSpan({ attr: { 'aria-hidden': 'true' } }), icon);
			button.createSpan({ text: label, attr: { 'aria-hidden': 'true' } });
			setTooltip(button, label);
			button.addEventListener('click', run);
		};
		action('target', 'Goals', () => this.openGoals());
		action('download', 'Import', () => this.host.importHistory());
		action('upload', 'Export', () => {
			const store = this.host.tracker().store, scope = this.state.scope;
			const label = scope === 'all' ? '' : this.scopeLabel(writingScopeOptions(this.host.settings(), store.state === 'ready' ? store.live : null));
			void this.host.exportHistory(scope, label);
		});
		this.toolbar = root.createDiv({ cls: 'saga-wh-toolbar' });
		this.content = root.createDiv({ cls: 'saga-ps-content' });
		const store = this.host.tracker().store;
		this.unsubscribers.push(store.subscribe(() => this.schedule()), this.host.goals.subscribe(() => this.schedule()), this.host.subscribeSettings(() => this.schedule()));
		this.resize = new ResizeObserver(() => { if (this.dirty && this.root?.isShown()) this.schedule(); });
		this.resize.observe(root);
		this.render();
	}

	async onClose(): Promise<void> {
		for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
		this.resize?.disconnect(); this.resize = null;
		this.calendarLayout?.disconnect(); this.calendarLayout = null;
		if (this.timer !== null) window.clearTimeout(this.timer);
		if (this.midnight !== null) window.clearTimeout(this.midnight);
		this.timer = this.midnight = null;
		this.reader?.clear(); this.reader = null;
		this.root = this.subtitle = this.toolbar = this.content = null;
		this.contentEl.empty();
	}

	/** Coalesces bursts (every recorded observation announces itself); hidden views only mark themselves dirty. */
	private schedule(): void {
		if (!this.root?.isShown()) { this.dirty = true; return; }
		if (this.timer !== null) return;
		this.timer = window.setTimeout(() => { this.timer = null; this.render(); }, 250);
	}

	private update(patch: Partial<WritingHistoryViewState>): void {
		this.state = normalizeWritingHistoryViewState({ ...this.state, ...patch }, this.host.today());
		this.refresh();
		this.app.workspace.requestSaveLayout();
	}
	/** Ordinary navigation: a new place to start from, so pending return levels are discarded. */
	private navigate(patch: Partial<WritingHistoryViewState>): void {
		this.returns = [];
		this.update(patch);
	}
	/** A drill-down in the same leaf: remembers the view it replaces, so Back can restore it. */
	private drill(patch: Partial<WritingHistoryViewState>): void {
		const level = returnLevel(this.state);
		const next = returnLevel(normalizeWritingHistoryViewState({ ...this.state, ...patch }, this.host.today()));
		if ((Object.keys(level) as (keyof WritingHistoryReturn)[]).some(key => level[key] !== next[key])) this.returns.push(level);
		this.update(patch);
	}
	/** Back one drill-down level: the preceding scope and period, with its anchor or custom range. */
	private back(): void {
		const level = this.returns.pop();
		if (level) this.update(level);
	}
	private refresh(): void { this.signature = ''; this.toolbarSignature = ''; this.render(); }

	private range(today: string): DateRange {
		const { period, anchor, from, to } = this.state;
		return period === 'custom' ? { from, to } : periodRange(period, anchor ?? today);
	}

	/** One timer to the next local midnight, so a view left open moves to the new day without polling. */
	private armMidnight(): void {
		if (this.midnight !== null) return;
		const now = new Date(), next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1);
		this.midnight = window.setTimeout(() => { this.midnight = null; this.schedule(); }, next.getTime() - now.getTime() + 1000);
	}

	private scopeLabel(options: readonly WritingScopeOption[]): string {
		const option = options.find(item => item.key === this.state.scope);
		if (option) return option.key === 'all' ? 'all projects' : option.label;
		return writingScope(this.state.scope).kind === 'series' ? 'an unknown Series' : 'an unknown project';
	}

	private render(): void {
		if (!this.root || !this.content) return;
		if (!this.root.isShown()) { this.dirty = true; return; }
		this.dirty = false;
		this.armMidnight();
		const store = this.host.tracker().store, today = this.host.today();
		const options = writingScopeOptions(this.host.settings(), store.state === 'ready' ? store.live : null);
		this.renderToolbar(options, today);
		if (store.state !== 'ready') {
			this.subtitle?.setText('');
			this.message(store.state === 'failed' ? `Writing history could not be loaded. ${store.errors.at(-1) ?? ''}` : store.state === 'closed' ? 'Writing history is closed.' : 'Loading writing history…');
			return;
		}
		const model = this.model(store, today, options);
		const signature = JSON.stringify(model);
		if (signature === this.signature) return;
		this.signature = signature;
		this.subtitle?.setText(model.trackingStart ? `Writing in Saga's editors across your projects and Series · recorded since ${longDate(model.trackingStart)}` : 'Writing in Saga\'s editors across your projects and Series');
		const content = this.content, scroll = content.scrollTop;
		content.empty();
		this.page(content.createDiv({ cls: 'saga-ps-page' }), model);
		content.scrollTop = scroll;
	}

	private message(text: string): void {
		if (this.signature === text || !this.content) return;
		this.signature = text;
		this.content.empty();
		this.content.createDiv({ cls: 'saga-ps-message', text });
	}

	private model(store: WritingHistoryStore, today: string, options: readonly WritingScopeOption[]): Model {
		if (this.reader?.aggregate !== store.live) this.reader = new WritingHistoryReader(store.live);
		const state = this.state, history = this.reader.history(state.scope), range = this.range(today);
		const trackingStart = store.meta ? localDateKey(new Date(store.meta.trackingSince)) : null;
		const observed = observedRange(history, trackingStart, today);
		const groupings = groupingOptions(range);
		const grouping = state.grouping !== 'auto' && groupings.includes(state.grouping) ? state.grouping : autoGrouping(range);
		const comparison = comparisonRange(state.period, range, today);
		const summary = summarizeRange(history, range, observed, comparison);
		const previousLength = state.period === 'custom' ? rangeLength(range) : rangeLength(periodRange(state.period, comparison.from));
		const compareLabel = state.period === 'custom' ? `vs previous ${plural(rangeLength(range), 'day')}`
			: rangeLength(comparison) < previousLength ? `vs same point last ${state.period}` : `vs previous ${state.period}`;
		const scope = writingScope(state.scope), settings = this.host.settings();
		const projectName = (id: string) => settings.projects.find(project => project.id === id)?.name ?? `${store.live.projectNames.get(id) ?? id} (removed)`;
		const seriesName = (id: string) => settings.series.find(record => record.id === id)?.name ?? store.live.seriesNames.get(id) ?? id;
		// Short periods keep the month calendar (days outside the period dimmed); longer ones use week columns.
		const month = state.period === 'custom' ? periodStart(range.from, 'month') === periodStart(range.to, 'month') ? range.from : null
			: state.period === 'year' ? null : range.to <= today ? range.to : range.from <= today ? today : range.from;
		const weeksFrom = addDays(range.to, -(CALENDAR_WEEKS * 7 - 1));
		const calendar = month ? periodRange('month', month) : { from: weeksFrom > range.from ? weeksFrom : range.from, to: range.to };
		const days: Record<string, WritingCounts> = {};
		for (const date of history.dates) if (date >= calendar.from && date <= calendar.to) days[date] = history.days.get(date)!;
		return {
			state, today, range, grouping, groupings, observed, trackingStart, scopeLabel: this.scopeLabel(options),
			recorded: this.reader.history('all').dates.length > 0,
			summary, compareLabel,
			buckets: writingBuckets(history, range, grouping, observed),
			records: writingRecords(history, state.unit, today),
			goals: goalsFor(this.host.goals.goals, state.scope).map(goal => goalProgress(history, goal, today, observed, range)),
			projects: scope.kind === 'project' ? null : projectBreakdown(store.live, state.scope, range).map(row => ({
				id: row.projectId, name: projectName(row.projectId), series: row.seriesIds.map(seriesName).join(', '),
				added: measure(row.counts, state.unit, 'added'), removed: measure(row.counts, state.unit, 'removed'), net: measure(row.counts, state.unit, 'net'), activeDays: row.activeDays })),
			calendar: { mode: month ? 'month' : 'days', range: calendar, days },
			warnings: [...store.blockedYears.values()],
		};
	}

	// ── Toolbar ───────────────────────────────────────────────────────

	/** Rebuilt only when the controls' state or choices change, so a focused control survives recorded writing. */
	private renderToolbar(options: readonly WritingScopeOption[], today: string): void {
		const toolbar = this.toolbar;
		if (!toolbar) return;
		const signature = JSON.stringify([this.state, today, options, this.returns.at(-1) ?? null]);
		if (signature === this.toolbarSignature) return;
		this.toolbarSignature = signature;
		toolbar.empty();
		const select = toolbar.createEl('select', { cls: 'dropdown saga-wh-scope', attr: { 'aria-label': 'Writing scope' } });
		const groups = { series: 'Series', project: 'Projects' } as const;
		let group: HTMLElement = select;
		for (const option of options) {
			if (option.group !== 'all' && group.getAttribute('label') !== groups[option.group]) group = select.createEl('optgroup', { attr: { label: groups[option.group] } });
			group.createEl('option', { text: option.label, attr: { value: option.key } });
		}
		if (!options.some(option => option.key === this.state.scope)) select.createEl('option', { text: this.scopeLabel(options), attr: { value: this.state.scope } });
		select.value = this.state.scope;
		select.addEventListener('change', () => { if (isWritingScopeKey(select.value)) this.navigate({ scope: select.value }); });
		this.ui.segmented(toolbar, PERIODS, this.state.period, period => this.navigate({ period }));
		const navigation = toolbar.createDiv({ cls: 'saga-wh-navigation' });
		if (this.state.period === 'custom') {
			const input = (label: string, value: string, apply: (date: string) => void) => {
				const field = navigation.createEl('input', { cls: 'saga-wh-date', attr: { type: 'date', 'aria-label': label, max: today } });
				field.value = value;
				field.addEventListener('change', () => { if (validDateKey(field.value)) apply(field.value); else { field.value = value; new Notice('Enter a valid date.'); } });
			};
			input('From', this.state.from, from => this.navigate(from <= this.state.to ? { from } : { from: this.state.to, to: from }));
			navigation.createSpan({ cls: 'saga-ps-muted', text: '–' });
			input('To', this.state.to, to => this.navigate(to >= this.state.from ? { to } : { from: to, to: this.state.from }));
		} else {
			const period = this.state.period, range = this.range(today);
			const step = (icon: string, label: string, steps: number, disabled: boolean) => {
				const button = navigation.createEl('button', { cls: 'saga-wh-step clickable-icon', attr: { type: 'button', 'aria-label': label } });
				setIcon(button, icon); setTooltip(button, label);
				button.disabled = disabled;
				button.addEventListener('click', () => {
					const anchor = shiftPeriod(range.from, period, steps);
					this.navigate({ anchor: periodRange(period, anchor).to >= today && anchor <= today ? null : anchor });
				});
			};
			step('chevron-left', `Previous ${period}`, -1, false);
			navigation.createSpan({ cls: 'saga-wh-range', text: rangeTitle(period, range) });
			step('chevron-right', `Next ${period}`, 1, shiftPeriod(range.from, period, 1) > today);
			if (this.state.anchor && !(range.from <= today && today <= range.to)) {
				const button = navigation.createEl('button', { cls: 'saga-ps-link saga-wh-today', text: 'Today', attr: { type: 'button' } });
				button.addEventListener('click', () => this.navigate({ anchor: null }));
			}
		}
		// After the period controls, which take the free width, so its appearance moves nothing else.
		const level = this.returns.at(-1);
		if (level) {
			const name = `Back to ${this.returnTitle(level, options, today)}`;
			const button = navigation.createEl('button', { cls: 'saga-ps-link saga-wh-back', attr: { type: 'button', 'aria-label': name } });
			setIcon(button.createSpan({ cls: 'saga-wh-back-icon', attr: { 'aria-hidden': 'true' } }), 'arrow-left');
			button.createSpan({ text: 'Back', attr: { 'aria-hidden': 'true' } });
			setTooltip(button, name);
			button.addEventListener('click', () => this.back());
		}
		this.ui.segmented(toolbar, [{ id: 'words', label: 'Words' }, { id: 'characters', label: 'Characters' }] as const, this.state.unit, unit => this.navigate({ unit }));
	}

	/** `March 2026`, or `All projects · March 2026` when the drill-down also changed the scope. */
	private returnTitle(level: WritingHistoryReturn, options: readonly WritingScopeOption[], today: string): string {
		const period = rangeTitle(level.period, level.period === 'custom' ? { from: level.from, to: level.to } : periodRange(level.period, level.anchor ?? today));
		if (level.scope === this.state.scope) return period;
		const option = options.find(item => item.key === level.scope);
		return `${option ? option.label : 'the previous selection'} · ${period}`;
	}

	// ── Page ──────────────────────────────────────────────────────────

	private page(page: HTMLElement, model: Model): void {
		for (const warning of model.warnings) this.ui.note(page, `${warning} Until it is repaired, only that year's unsaved journal entries are shown.`);
		if (!model.recorded) this.ui.note(page, `No writing recorded yet. Writing History records what you write in manuscript scenes, in the manuscript view and in native editors, from ${model.trackingStart ? longDate(model.trackingStart) : 'now'}.`);
		else if (!model.summary.observed) this.ui.note(page, model.range.from > model.today ? 'This period has not started yet.' : `Saga was not recording writing in this period; recording began on ${longDate(model.observed.from)}.`);
		this.cards(page, model);
		const activity = this.ui.panel(page, 'Writing activity', `${UNIT_LABEL[model.state.unit]} added, removed and net per ${model.grouping} · ${rangeTitle(model.state.period, model.range)}`, { wide: true,
			control: el => {
				if (model.groupings.length > 1) this.ui.segmented(el, GROUPINGS.filter(item => model.groupings.includes(item.id)), model.grouping, grouping => this.update({ grouping }));
				this.measureToggles(el);
			} });
		this.chart(activity, model);
		// The calendar beside goals over records; then projects beside averages (averages alone for a project).
		const top = page.createDiv({ cls: 'saga-ps-grid-2 saga-wh-top' });
		const weeks = model.calendar.mode === 'days' && model.calendar.range.from > model.range.from ? ` · last ${CALENDAR_WEEKS} weeks of the period` : '';
		const calendar = this.ui.panel(top, 'Writing calendar', `Net ${model.state.unit} per day${weeks}. Choose a day to show it.`);
		this.calendar(calendar, model);
		const side = top.createDiv({ cls: 'saga-wh-side' });
		const goals = this.ui.panel(side, 'Goals and progress', `Goals for ${model.scopeLabel}`, { control: el => this.ui.action(el, 'Manage goals', 'Set daily, weekly and monthly goals for this selection', () => this.openGoals()) });
		this.goals(goals, model);
		const records = this.ui.panel(side, 'Records and milestones', `${UNIT_LABEL[model.state.unit]} added, all time`);
		this.records(records, model);
		const grid = model.projects ? page.createDiv({ cls: 'saga-ps-grid-2' }) : page;
		if (model.projects) {
			const projects = this.ui.panel(grid, 'Projects', `${UNIT_LABEL[model.state.unit]} in this period by project. Choose a project to show it.`);
			this.ui.table(projects, ['Project', 'Series', 'Added', 'Removed', 'Net', 'Writing days'], model.projects.map(row => [
				{ text: row.name, build: cell => { this.ui.action(cell, row.name, `Show ${row.name}`, () => this.drill({ scope: projectScope(row.id) })); } },
				row.series || '—', num(row.added), num(row.removed), num(row.net), num(row.activeDays)]), 'No writing in this period.', { bar: model.projects.map(row => row.added) });
		}
		const averages = this.ui.panel(grid, 'Averages', model.summary.observedDays ? `Across ${plural(model.summary.observedDays, 'recorded calendar day')} of this period` : 'Nothing was recorded in this period', { wide: !model.projects });
		this.averages(averages, model);
		const breakdown = this.ui.panel(page, `${BREAKDOWN_TITLE[model.grouping]} breakdown · ${rangeTitle(model.state.period, model.range)}`, `Each ${model.grouping} of the period. Choose one to show it.`, { wide: true });
		this.breakdown(breakdown, model);
	}

	private cards(page: HTMLElement, model: Model): void {
		const { summary, state } = model, unit = state.unit;
		const trend = (kind: WritingMeasure) => {
			const comparison = summary.comparison;
			if (!comparison) return undefined;
			const value = change(measure(summary.counts, unit, kind), measure(comparison.counts, unit, kind));
			return value === null ? undefined : { text: `${value > 0 ? '↑' : value < 0 ? '↓' : ''} ${Math.abs(Math.round(value * 100))}% ${model.compareLabel}`.trim(), direction: Math.sign(value) };
		};
		const value = (kind: WritingMeasure) => measure(summary.counts, unit, kind);
		const daily = (kind: WritingMeasure) => summary.observedDays ? `${num(measure(summary.perDay, unit, kind))} per day` : 'nothing recorded';
		const goal = model.goals[0];
		this.ui.cards(page, [
			{ icon: 'pencil-line', label: `${UNIT_LABEL[unit]} added`, value: num(value('added')), detail: daily('added'), trend: trend('added') },
			{ icon: 'eraser', label: `${UNIT_LABEL[unit]} removed`, value: num(value('removed')), detail: daily('removed'), trend: trend('removed') },
			{ icon: 'sigma', label: 'Net change', value: signed(value('net')), detail: daily('net'), trend: trend('net') },
			{ icon: 'calendar-check', label: 'Writing days', value: `${num(summary.activeDays)} / ${num(summary.observedDays)}`,
				detail: summary.activeDays ? `${num(measure(summary.perActiveDay, unit, 'added'))} added per writing day` : 'no writing days', ring: share(summary.activeDays, summary.observedDays) },
			{ icon: 'flame', label: 'Current streak', value: plural(model.records.streaks.current, 'day'), detail: `longest ${plural(model.records.streaks.longest, 'day')}` },
			...(goal ? [{ icon: 'target', label: `${GOAL_PERIOD_LABEL[goal.goal.period]} (${goalMetricLabel(goal)})`, value: `${num(goal.current.value)} / ${num(goal.goal.target)}`,
				detail: goal.periods ? `met ${num(goal.met)} of ${plural(goal.periods, goal.goal.period)} shown` : `streak ${plural(goal.streak, goal.goal.period)}`,
				ring: share(Math.max(0, goal.current.value), goal.goal.target) }] : []),
		]);
	}

	private measureToggles(parent: HTMLElement): void {
		const group = parent.createDiv({ cls: 'saga-wh-measures', attr: { role: 'group', 'aria-label': 'Shown values' } });
		for (const item of MEASURES) {
			const shown = this.state.show.includes(item.id);
			const button = group.createEl('button', { cls: `saga-wh-measure is-${item.id}${shown ? ' is-active' : ''}`, attr: { type: 'button', 'aria-pressed': String(shown) } });
			button.createSpan({ cls: 'saga-wh-swatch', attr: { 'aria-hidden': 'true' } });
			button.createSpan({ text: item.label });
			button.addEventListener('click', () => {
				const show = shown ? this.state.show.filter(id => id !== item.id) : [...this.state.show, item.id];
				if (show.length) this.update({ show });
			});
		}
	}

	/** Diverging bars on one zero line: added above, removed below, net as a marker. Columns drill into their period. */
	private chart(parent: HTMLElement, model: Model): void {
		const { buckets, state, grouping } = model, unit = state.unit, show = new Set(state.show);
		const values = buckets.map(bucket => ({ added: measure(bucket.counts, unit, 'added'), removed: measure(bucket.counts, unit, 'removed'), net: measure(bucket.counts, unit, 'net') }));
		let top = 0, bottom = 0;
		for (const value of values) {
			if (show.has('added')) top = Math.max(top, value.added);
			if (show.has('removed')) bottom = Math.max(bottom, value.removed);
			if (show.has('net')) { top = Math.max(top, value.net); bottom = Math.max(bottom, -value.net); }
		}
		const step = niceStep(Math.max(top, bottom, 1), 3);
		top = Math.ceil(top / step) * step; bottom = Math.ceil(bottom / step) * step;
		if (!top && !bottom) top = step;
		const total = top + bottom;
		const chart = parent.createDiv({ cls: 'saga-wh-chart' });
		const axis = chart.createDiv({ cls: 'saga-wh-axis', attr: { 'aria-hidden': 'true' } });
		const plot = chart.createDiv({ cls: 'saga-wh-plot' });
		const columns = plot.createDiv({ cls: 'saga-wh-columns' });
		columns.setCssProps({ '--saga-ps-count': String(buckets.length) });
		for (let tick = -bottom; tick <= top; tick += step) {
			const y = String((top - tick) / total);
			axis.createDiv({ cls: 'saga-wh-tick', text: num(tick) }).setCssProps({ '--saga-wh-y': y });
			columns.createDiv({ cls: `saga-wh-grid${tick === 0 ? ' is-zero' : ''}` }).setCssProps({ '--saga-wh-y': y });
		}
		const years = new Set(buckets.map(bucket => bucket.from.slice(0, 4))).size > 1, months = new Set(buckets.map(bucket => bucket.from.slice(0, 7))).size > 1;
		const label = (bucket: WritingBucket) => grouping === 'day' ? months ? shortDate(bucket.from) : String(Number(bucket.from.slice(8)))
			: grouping === 'week' ? shortDate(bucket.from) : grouping === 'month' ? parseKey(bucket.from).toLocaleDateString(undefined, years ? { month: 'short', year: '2-digit' } : { month: 'short' }) : bucket.from.slice(0, 4);
		const every = Math.max(1, Math.ceil(buckets.length / 16));
		const zero = top / total;
		buckets.forEach((bucket, index) => {
			const value = values[index]!, title = bucketTitle(bucket, grouping);
			const tip = bucket.observedDays ? `${title}\n${num(value.added)} added · ${num(value.removed)} removed · ${signed(value.net)} net\n${plural(bucket.activeDays, 'writing day')}`
				: `${title}\nNot recorded`;
			const column = columns.createEl('button', { cls: `saga-wh-column${bucket.observedDays ? '' : ' is-unobserved'}${bucket.from <= model.today && model.today <= bucket.to ? ' is-current' : ''}`,
				attr: { type: 'button', 'aria-label': tip.replace(/\n/gu, ', ') } });
			const area = column.createDiv({ cls: 'saga-wh-area' });
			if (show.has('added') && value.added) area.createDiv({ cls: 'saga-wh-up' }).setCssProps({ '--saga-wh-value': String(value.added / total), '--saga-wh-zero': String(zero) });
			if (show.has('removed') && value.removed) area.createDiv({ cls: 'saga-wh-down' }).setCssProps({ '--saga-wh-value': String(value.removed / total), '--saga-wh-zero': String(zero) });
			if (show.has('net') && (value.added || value.removed)) area.createDiv({ cls: `saga-wh-net${value.net < 0 ? ' is-negative' : ''}` }).setCssProps({ '--saga-wh-y': String((top - value.net) / total) });
			column.createDiv({ cls: 'saga-wh-label', text: index % every ? '' : label(bucket) });
			setTooltip(column, tip, { placement: 'top' });
			column.addEventListener('click', () => this.show(bucket.from, grouping));
		});
		if (show.has('net')) this.netLine(columns, values.map((value, index) => buckets[index]!.observedDays ? (top - value.net) / total : null));
	}

	/**
	 * Connects the net markers across recorded buckets (a gap where nothing was recorded), above the bars and below
	 * the markers. Column centres are spaced evenly, which matches the equal-width columns to within a pixel.
	 */
	private netLine(columns: HTMLElement, ys: readonly (number | null)[]): void {
		const svg = columns.createSvg('svg', { cls: 'saga-wh-net-line', attr: { viewBox: `0 0 ${ys.length} 1`, preserveAspectRatio: 'none', 'aria-hidden': 'true' } });
		let run: [number, number][] = [];
		const flush = () => { if (run.length > 1) svg.createSvg('path', { attr: { d: smoothPath(run) } }); run = []; };
		ys.forEach((y, index) => { if (y === null) flush(); else run.push([index + 0.5, y]); });
		flush();
	}

	/** Shows one bucket or day as the period: a drill-down, so Back returns to the period it came from. */
	private show(from: string, grouping: WritingGrouping): void {
		const today = this.host.today(), range = periodRange(grouping, from);
		if (this.state.period === grouping && range.from === this.range(today).from) return;
		this.drill({ period: grouping, anchor: range.from <= today && today <= range.to ? null : from });
	}

	/**
	 * Always the same space: a month is six rows of seven days (days outside the shown period dimmed); longer periods
	 * are one continuous block of square days, first to last, left to right, wrapping to the next row, with as many
	 * columns as give the largest squares in the panel.
	 */
	private calendar(parent: HTMLElement, model: Model): void {
		const { calendar, state } = model, unit = state.unit, month = calendar.mode === 'month';
		const weeks = calendarWeeks(calendar.range);
		if (month) while (weeks.length < 6) weeks.push(Array.from({ length: 7 }, () => null));
		const dates = month ? weeks.flat() : Array.from({ length: rangeLength(calendar.range) }, (_, index) => addDays(calendar.range.from, index));
		const net = (date: string) => { const counts = calendar.days[date]; return counts ? measure(counts, unit, 'net') : null; };
		const max = Math.max(1, ...Object.keys(calendar.days).map(date => net(date) ?? 0));
		const frame = month ? parent : parent.createDiv({ cls: 'saga-wh-calendar-frame' });
		const grid = frame.createDiv({ cls: `saga-wh-calendar ${month ? 'is-month' : 'is-days'}`, attr: { role: 'grid', 'aria-label': 'Writing calendar' } });
		this.calendarLayout?.disconnect(); this.calendarLayout = null;
		if (!month) {
			// Only two CSS variables change on resize; nothing is rebuilt.
			const layout = () => {
				if (!frame.clientWidth || !frame.clientHeight) return;
				const { columns, cell } = calendarColumns(dates.length, frame.clientWidth, frame.clientHeight, CALENDAR_GAP);
				grid.setCssProps({ '--saga-wh-cols': String(columns), '--saga-wh-cell': `${cell}px` });
			};
			this.calendarLayout = new ResizeObserver(layout);
			this.calendarLayout.observe(frame);
			layout();
		}
		const monday = parseKey('2024-01-01');
		if (month) for (let index = 0; index < 7; index++)
			grid.createDiv({ cls: 'saga-wh-weekday', text: new Date(monday.getFullYear(), 0, 1 + index).toLocaleDateString(undefined, { weekday: 'short' }), attr: { role: 'columnheader' } });
		for (const date of dates) {
			if (!date) { grid.createDiv({ cls: 'saga-wh-day is-outside', attr: { 'aria-hidden': 'true' } }); continue; }
			const value = net(date), observed = date >= model.observed.from && date <= model.observed.to, shown = date >= model.range.from && date <= model.range.to;
			const counts = calendar.days[date];
			const tip = `${weekdayDate(date)}\n${counts ? `${num(measure(counts, unit, 'added'))} added · ${num(measure(counts, unit, 'removed'))} removed · ${signed(value!)} net` : observed ? 'No writing' : date > model.today ? 'Not yet' : 'Not recorded'}`;
			const cell = grid.createEl('button', { cls: `saga-wh-day${counts ? '' : ' is-empty'}${observed ? '' : ' is-unobserved'}${shown ? '' : ' is-dimmed'}${value !== null && value < 0 ? ' is-negative' : ''}${date === model.today ? ' is-today' : ''}`,
				text: month ? String(Number(date.slice(8))) : '', attr: { type: 'button', role: 'gridcell', 'aria-label': tip.replace(/\n/gu, ', ') } });
			if (value !== null && value > 0) {
				cell.setCssProps({ '--saga-ps-mix': `${Math.round(18 + share(value, max) * 72)}%` });
				if (share(value, max) > 0.55) cell.addClass('is-strong');
			}
			setTooltip(cell, tip);
			cell.addEventListener('click', () => this.show(date, 'day'));
		}
		const legend = parent.createDiv({ cls: 'saga-ps-legend', attr: { 'aria-hidden': 'true' } });
		legend.createSpan({ text: 'Less' });
		for (const value of [0.15, 0.4, 0.7, 1]) legend.createSpan({ cls: 'saga-wh-day is-swatch' }).setCssProps({ '--saga-ps-mix': `${Math.round(18 + value * 72)}%` });
		legend.createSpan({ text: 'More' });
	}

	/** Compact: one meter per goal, then one line each with periods met in the shown range and the streaks. */
	private goals(parent: HTMLElement, model: Model): void {
		if (!model.goals.length) { this.ui.note(parent, `No goals for ${model.scopeLabel} yet. Goals count words; each selection (all projects, a project or a Series) has its own.`); return; }
		goalMeters(this.ui, parent, model.goals);
		const lines = parent.createDiv({ cls: 'saga-wh-goal-lines' });
		for (const { goal, met, periods, streak, longestStreak } of model.goals)
			lines.createDiv({ cls: 'saga-ps-note', text: `${GOAL_PERIOD_LABEL[goal.period]}: ${periods ? `met ${num(met)} of ${plural(periods, goal.period)} shown` : 'nothing to count in this period'} · streak ${plural(streak, goal.period)} · best ${plural(longestStreak, goal.period)}` });
	}

	private averages(parent: HTMLElement, model: Model): void {
		const { summary, state } = model, unit = state.unit;
		if (!summary.observedDays) { this.ui.note(parent, 'No recorded days in this period.'); return; }
		const row = (label: string, counts: WritingCounts) => [label, num(measure(counts, unit, 'added')), num(measure(counts, unit, 'removed')), signed(measure(counts, unit, 'net'))];
		const rate = (days: number) => ({ wordsAdded: summary.perDay.wordsAdded * days, wordsRemoved: summary.perDay.wordsRemoved * days,
			charactersAdded: summary.perDay.charactersAdded * days, charactersRemoved: summary.perDay.charactersRemoved * days });
		const rows = [row('Per calendar day', summary.perDay), row('Per writing day', summary.perActiveDay)];
		if (summary.observedDays >= 7) rows.push(row('Per week', rate(7)));
		if (summary.observedDays >= 28) rows.push(row('Per month', rate(365.25 / 12)));
		if (summary.observedDays >= 365) rows.push(row('Per year', rate(365.25)));
		this.ui.table(parent, ['Average', 'Added', 'Removed', 'Net'], rows);
		const comparison = summary.comparison;
		if (comparison) this.ui.note(parent, `Previous: ${rangeTitle('custom', comparison.range)} · ${num(measure(comparison.counts, unit, 'added'))} added, ${signed(measure(comparison.counts, unit, 'net'))} net, ${plural(comparison.activeDays, 'writing day')}.`);
		else this.ui.note(parent, 'No fully recorded previous period to compare with.');
	}

	private records(parent: HTMLElement, model: Model): void {
		const records = model.records;
		if (!records.activeDays) { this.ui.note(parent, `No writing recorded for ${model.scopeLabel} yet.`); return; }
		const facts = parent.createDiv({ cls: 'saga-ps-facts' });
		const fact = (label: string, value: string, detail: string, open?: () => void) => {
			const item = facts.createDiv({ cls: 'saga-ps-fact' });
			item.createDiv({ cls: 'saga-ps-card-label', text: label });
			item.createDiv({ cls: 'saga-ps-fact-value', text: value });
			if (open) this.ui.action(item, detail, `Show ${detail}`, open); else item.createDiv({ cls: 'saga-ps-muted', text: detail });
		};
		if (records.bestDay) fact('Best day', num(records.bestDay.value), longDate(records.bestDay.from), () => this.show(records.bestDay!.from, 'day'));
		if (records.bestWeek) fact('Best week', num(records.bestWeek.value), `week of ${shortDate(records.bestWeek.from)}`, () => this.show(records.bestWeek!.from, 'week'));
		if (records.bestMonth) fact('Best month', num(records.bestMonth.value), monthName(records.bestMonth.from), () => this.show(records.bestMonth!.from, 'month'));
		const streak = records.streaks;
		fact('Longest streak', plural(streak.longest, 'day'), streak.longestFrom ? `${shortDate(streak.longestFrom)} – ${longDate(streak.longestTo!)}` : '—');
		fact('Added in total', num(measure(records.total, model.state.unit, 'added')), `${plural(records.activeDays, 'writing day')}`);
		this.ui.table(parent, ['Milestone', 'Reached'], [...records.milestones].reverse().map(item => [`${num(item.value)} ${model.state.unit} added`,
			{ text: longDate(item.date), build: cell => { this.ui.action(cell, longDate(item.date), 'Show this day', () => this.show(item.date, 'day')); } }]), 'No milestone reached yet.');
	}

	/** One row per bucket: added, removed (red), net (green, red when negative), daily average, writing days and goal progress. */
	private breakdown(parent: HTMLElement, model: Model): void {
		const unit = model.state.unit;
		const goal = model.goals.find(progress => progress.goal.period === model.grouping);
		const rows = model.buckets.filter(bucket => bucket.observedDays || bucket.activeDays);
		if (!rows.length) { this.ui.note(parent, 'No recorded days in this period.'); return; }
		const table = parent.createDiv({ cls: `saga-wh-breakdown${goal ? ' has-goal' : ''}`, attr: { role: 'table' } });
		const header = table.createDiv({ cls: 'saga-wh-breakdown-row is-header', attr: { role: 'row' } });
		for (const label of ['Period', 'Added', 'Removed', 'Net', 'Daily avg.', 'Writing days', ...(goal ? [`${GOAL_PERIOD_LABEL[goal.goal.period]} progress`] : [])])
			header.createDiv({ text: label, attr: { role: 'columnheader' } });
		for (const bucket of rows) {
			const title = bucketTitle(bucket, model.grouping), net = measure(bucket.counts, unit, 'net');
			const row = table.createDiv({ cls: 'saga-wh-breakdown-row', attr: { role: 'row' } });
			const period = row.createDiv({ attr: { role: 'cell' } }).createEl('button', { cls: 'saga-wh-period', attr: { type: 'button', 'aria-label': `Show ${title}` } });
			setIcon(period.createSpan({ cls: 'saga-wh-period-icon', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
			period.createSpan({ text: title });
			period.addEventListener('click', () => this.show(bucket.from, model.grouping));
			row.createDiv({ text: num(measure(bucket.counts, unit, 'added')), attr: { role: 'cell' } });
			row.createDiv({ cls: 'is-removed', text: num(measure(bucket.counts, unit, 'removed')), attr: { role: 'cell' } });
			row.createDiv({ cls: net < 0 ? 'is-removed' : 'is-net', text: signed(net), attr: { role: 'cell' } });
			row.createDiv({ text: bucket.observedDays ? num(net / bucket.observedDays) : '—', attr: { role: 'cell' } });
			row.createDiv({ text: `${num(bucket.activeDays)} / ${num(bucket.observedDays)}`, attr: { role: 'cell' } });
			if (goal) {
				const value = share(Math.max(0, goalValue(bucket.counts, goal.goal.metric)), goal.goal.target);
				const cell = row.createDiv({ cls: 'saga-wh-goal-cell', attr: { role: 'cell' } });
				cell.createDiv({ cls: 'saga-ps-track' }).createDiv({ cls: 'saga-ps-fill' }).setCssProps({ '--saga-ps-value': String(Math.min(1, value)) });
				cell.createSpan({ text: pct(value) });
			}
		}
	}

	// ── Goals ─────────────────────────────────────────────────────────

	private openGoals(): void {
		const scope = this.state.scope, store = this.host.tracker().store;
		const label = this.scopeLabel(writingScopeOptions(this.host.settings(), store.state === 'ready' ? store.live : null));
		new WritingGoalsModal(this.app, label, goalsFor(this.host.goals.goals, scope), goals => this.host.goals.replace(scope, goals)).open();
	}
}

/** Daily, weekly and monthly word goals for one scope; an empty target removes that goal. */
class WritingGoalsModal extends Modal {
	constructor(app: WritingHistoryView['app'], private readonly label: string, private readonly current: readonly WritingGoal[],
		private readonly save: (goals: Omit<WritingGoal, 'scope'>[]) => Promise<void>) { super(app); }

	onOpen(): void {
		this.setTitle('Writing goals');
		const { contentEl } = this;
		contentEl.addClass('saga-wh-goals-modal');
		contentEl.createEl('p', { cls: 'setting-item-description', text: `Goals for ${this.label}. Leave a target empty for no goal. A goal is met when the calendar day, week (Monday to Sunday) or month reaches it.` });
		const drafts = WRITING_GOAL_PERIODS.map((period): { period: WritingGoalPeriod; target: string; metric: WritingGoalMetric } => {
			const goal = this.current.find(item => item.period === period);
			return { period, target: goal ? String(goal.target) : '', metric: goal?.metric ?? 'net' };
		});
		for (const draft of drafts) {
			new Setting(contentEl).setName(GOAL_PERIOD_LABEL[draft.period]).addText(text => {
				text.setPlaceholder('No goal').setValue(draft.target).onChange(value => { draft.target = value; });
				text.inputEl.type = 'number'; text.inputEl.min = '1'; text.inputEl.max = String(WRITING_GOAL_MAX); text.inputEl.setAttribute('aria-label', `${GOAL_PERIOD_LABEL[draft.period]} in words`);
			}).addDropdown(dropdown => dropdown.addOption('net', 'Net words').addOption('added', 'Words added').setValue(draft.metric)
				.onChange(value => { draft.metric = value === 'added' ? 'added' : 'net'; }));
		}
		const error = contentEl.createDiv({ cls: 'saga-wh-goal-error mod-warning' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		buttons.createEl('button', { text: 'Cancel', attr: { type: 'button' } }).addEventListener('click', () => this.close());
		const save = buttons.createEl('button', { cls: 'mod-cta', text: 'Save', attr: { type: 'button' } });
		save.addEventListener('click', () => {
			const goals: Omit<WritingGoal, 'scope'>[] = [];
			for (const draft of drafts) {
				const text = draft.target.trim();
				if (!text) continue;
				const target = Number(text);
				if (!/^\d+$/u.test(text) || target < 1 || target > WRITING_GOAL_MAX) { error.setText(`${GOAL_PERIOD_LABEL[draft.period]} must be a whole number of words from 1 to ${num(WRITING_GOAL_MAX)}.`); return; }
				goals.push({ period: draft.period, target, metric: draft.metric });
			}
			save.disabled = true;
			void this.save(goals).then(() => this.close(), cause => { save.disabled = false; error.setText(`Could not save the goals: ${cause instanceof Error ? cause.message : String(cause)}`); });
		});
	}

	onClose(): void { this.contentEl.empty(); }
}

/** Shows the main-area Writing History view, reusing an open one; a scope switches it to that selection. */
export async function openWritingHistoryView(leafFor: { getLeavesOfType(type: string): WorkspaceLeaf[]; getLeaf(kind: 'tab'): WorkspaceLeaf; revealLeaf(leaf: WorkspaceLeaf): Promise<void> },
	scope?: WritingScopeKey): Promise<void> {
	const existing = leafFor.getLeavesOfType(VIEW_TYPE_WRITING_HISTORY)[0];
	const leaf = existing ?? leafFor.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_WRITING_HISTORY, active: true, state: scope ? { scope } : {} });
	else if (scope) await leaf.setViewState({ type: VIEW_TYPE_WRITING_HISTORY, active: true, state: { ...leaf.view.getState(), scope } });
	await leafFor.revealLeaf(leaf);
}

