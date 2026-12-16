import { setIcon, setTooltip } from 'obsidian';
import type { PromiseCardProblem, PromiseRef, PromiseRow } from '../planning/promises/planning-promises';
import { manuscriptName, niceStep, noteName, type HistoryStatistics, type StatisticsChapter } from '../statistics/project-statistics';
import { revisionPercent, type RevisionCounts } from '../scene-overview/revision';

/**
 * Presentation helpers shared by the Project and Series statistics Bases views: formatting and the small DOM
 * chart/table builders. Presentation only: every value arrives already derived. Both views render under the
 * `.saga-project-statistics` root, so the same scoped styles apply.
 */

export const num = (value: number) => Math.round(value).toLocaleString();
export const plural = (count: number, word: string, many = `${word}s`) => `${num(count)} ${count === 1 ? word : many}`;

/** Revision states in chart order, with their classes (donut arcs, stack segments, swatches) and legend wording. */
const REVISION_PARTS = [
	{ key: 'complete', cls: 'is-rev-complete', label: 'Complete' },
	{ key: 'modified', cls: 'is-rev-modified', label: 'Modified since review' },
	{ key: 'unavailable', cls: 'is-rev-unavailable', label: 'Comparison unavailable' },
	{ key: 'none', cls: 'is-rev-none', label: 'Not reviewed' },
] as const;

/** What the Revision chart shows: the totals the donut describes and labelled groups of stacked rows (passes, books). */
export interface RevisionChart {
	totals: RevisionCounts;
	scenes: number;
	completeScenes: number;
	unresolved: number;
	groups: readonly { title?: string; rows: readonly { label: string; counts: RevisionCounts; detail?: string }[] }[];
}
export const pct = (value: number) => `${Math.round(value * 100)}%`;
export const share = (part: number, total: number) => total ? part / total : 0;
export function duration(minutes: number): string {
	if (minutes < 60) return `${Math.max(1, Math.round(minutes))} min`;
	const hours = Math.floor(minutes / 60), rest = Math.round(minutes % 60);
	return rest ? `${hours} h ${rest} min` : `${hours} h`;
}
export function span(days: number): string {
	if (days < 60) return plural(days, 'day');
	if (days < 730) return plural(Math.round(days / 30.44), 'month');
	return `${(days / 365.25).toFixed(1)} years`;
}

/** A heatmap column: `index` addresses the rows' `cells`/`counts`; `size` is the column's scene total. */
export interface HeatmapColumn { index: number; name: string; size: number; header: (cell: HTMLElement) => void }

export interface HeatmapRow {
	label: string;
	path?: string | null;
	color?: string | null;
	cells: readonly number[];
	counts: readonly number[];
	/** Columns where the entity is present without counted scenes (a Series storyline segment with no linked scene). */
	outlined?: readonly boolean[];
}

export interface RendererHost<P extends string> {
	open: (path: string, newTab: boolean) => void;
	chapter: (folder: string) => void;
	node: (id: string) => void;
	page: (page: P) => void;
	pageLabel: (page: P) => string;
}

export type TableCell = string | { text: string; path?: string | null; node?: string; build?: (cell: HTMLElement) => void };

/** A row of `expandableTable`; `detail` builds its full-width content the first time it opens. */
export interface ExpandableRow { cells: readonly TableCell[]; label: string; open: boolean; toggle: (open: boolean) => void; detail?: (parent: HTMLElement) => void }

/** The Promises circle's input: arcs are Promises only; `cardProblems` adds to Needs attention without an arc or a share. */
export interface PromiseChart {
	promises: number; resolved: number; unresolved: number; withIssues: number; cardProblems: number;
	/** Shows the resolved rate in the middle of the circle. */
	rate?: boolean;
	/** Makes the Unresolved legend row a link. */
	showUnresolved?: { tip: string; run: () => void };
	facts?: readonly { label: string; value: string; tip?: string }[];
}

export class Renderer<P extends string> {
	constructor(private readonly view: RendererHost<P>) {}

	/** Click opens; middle-click opens in a new tab, as everywhere in Saga. */
	link(parent: HTMLElement, label: string, path: string | null, cls = 'saga-ps-link'): HTMLElement {
		if (!path) return parent.createSpan({ cls: `${cls} is-plain`, text: label });
		const button = parent.createEl('button', { cls, text: label, attr: { type: 'button' } });
		setTooltip(button, path.endsWith('.md') ? noteName(path) === label ? 'Open note' : `Open ${noteName(path)}` : 'Open');
		this.opens(button, path);
		return button;
	}
	opens(element: HTMLElement, path: string): void {
		element.addEventListener('click', () => this.view.open(path, false));
		element.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); this.view.open(path, true); } });
		element.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
	}
	chapterLink(parent: HTMLElement, chapter: StatisticsChapter, label = chapter.name): HTMLElement {
		if (!chapter.folder) return parent.createSpan({ cls: 'saga-ps-link is-plain', text: label });
		const folder = chapter.folder;
		const button = parent.createEl('button', { cls: 'saga-ps-link', text: label, attr: { type: 'button' } });
		setTooltip(button, 'Show chapter in manuscript');
		button.addEventListener('click', () => this.view.chapter(folder));
		return button;
	}
	/** A quiet text button with its own action and tooltip. */
	action(parent: HTMLElement, label: string, tip: string, run: () => void): HTMLElement {
		const button = parent.createEl('button', { cls: 'saga-ps-link', text: label, attr: { type: 'button' } });
		setTooltip(button, tip);
		button.addEventListener('click', run);
		return button;
	}

	/** A quiet link that reveals a Canvas card, with the card's full text in its tooltip. */
	nodeLink(parent: HTMLElement, label: string, tooltip: string, nodeId: string): HTMLElement {
		return this.action(parent, label, tooltip ? `${tooltip}\n\nShow on canvas` : 'Show on canvas', () => this.view.node(nodeId));
	}

	panel(parent: HTMLElement, title: string, subtitle: string, options: { wide?: boolean; page?: P; control?: (el: HTMLElement) => void } = {}): HTMLElement {
		const panel = parent.createDiv({ cls: `saga-ps-panel${options.wide ? ' is-wide' : ''}` });
		const header = panel.createDiv({ cls: 'saga-ps-panel-header' });
		const heading = header.createDiv({ cls: 'saga-ps-panel-heading' });
		heading.createEl('h3', { text: title });
		if (subtitle) heading.createDiv({ cls: 'saga-ps-subtitle', text: subtitle });
		if (options.control) options.control(header.createDiv({ cls: 'saga-ps-panel-control' }));
		if (options.page) {
			const page = options.page, label = this.view.pageLabel(page);
			const button = header.createEl('button', { cls: 'saga-ps-more', attr: { type: 'button', 'aria-label': `Open ${label}` } });
			button.createSpan({ text: label }); setIcon(button.createSpan(), 'chevron-right');
			button.addEventListener('click', () => this.view.page(page));
		}
		return panel.createDiv({ cls: 'saga-ps-panel-body' });
	}

	note(parent: HTMLElement, text: string): void { parent.createDiv({ cls: 'saga-ps-note', text }); }

	/** Summary cards; `trend` adds a comparison line with its direction (Writing History). */
	cards(parent: HTMLElement, items: readonly { icon: string; label: string; value: string; detail?: string; trend?: { text: string; direction: number }; ring?: number; page?: P }[]): void {
		const row = parent.createDiv({ cls: 'saga-ps-cards' });
		for (const item of items) {
			const card = item.page ? row.createEl('button', { cls: 'saga-ps-card is-link', attr: { type: 'button' } }) : row.createDiv({ cls: 'saga-ps-card' });
			if (item.page) { const page = item.page; card.addEventListener('click', () => this.view.page(page)); }
			setIcon(card.createDiv({ cls: 'saga-ps-card-icon' }), item.icon);
			const body = card.createDiv({ cls: 'saga-ps-card-body' });
			body.createDiv({ cls: 'saga-ps-card-label', text: item.label });
			body.createDiv({ cls: 'saga-ps-card-value', text: item.value });
			if (item.detail) body.createDiv({ cls: 'saga-ps-card-detail', text: item.detail });
			if (item.trend) body.createDiv({ cls: `saga-ps-card-detail saga-ps-trend${item.trend.direction > 0 ? ' is-up' : item.trend.direction < 0 ? ' is-down' : ''}`, text: item.trend.text });
			if (item.ring !== undefined) this.ring(card, item.ring);
		}
	}

	ring(parent: HTMLElement, value: number): void {
		const ring = parent.createDiv({ cls: 'saga-ps-ring', attr: { 'aria-hidden': 'true' } });
		const svg = ring.createSvg('svg', { attr: { viewBox: '0 0 36 36' } });
		svg.createSvg('circle', { cls: 'saga-ps-ring-track', attr: { cx: '18', cy: '18', r: '15.9' } });
		svg.createSvg('circle', { cls: 'saga-ps-ring-value', attr: { cx: '18', cy: '18', r: '15.9', pathLength: '100',
			'stroke-dasharray': `${Math.max(0, Math.min(100, value * 100))} 100` } });
		ring.createSpan({ text: pct(value) });
	}

	/** Vertical bars on a shared baseline with a recessive grid; per-bar tooltip, optional navigation. */
	bars(parent: HTMLElement, items: readonly { label: string; value: number; tip: string; open?: () => void }[], options: { values?: boolean; unit?: string } = {}): void {
		if (!items.length) { this.note(parent, 'Nothing to chart yet.'); return; }
		const max = Math.max(1, ...items.map(item => item.value)), step = niceStep(max, 4), top = Math.ceil(max / step) * step;
		const chart = parent.createDiv({ cls: 'saga-ps-bars' });
		const axis = chart.createDiv({ cls: 'saga-ps-axis', attr: { 'aria-hidden': 'true' } });
		const plot = chart.createDiv({ cls: 'saga-ps-plot' });
		const columns = plot.createDiv({ cls: 'saga-ps-columns' });
		columns.setCssProps({ '--saga-ps-count': String(items.length) });
		// Grid lines live in the scrolling columns so they span every bar; fractions of the plot height.
		for (let tick = 0; tick <= top; tick += step) {
			const y = String(1 - tick / top);
			axis.createDiv({ cls: 'saga-ps-tick', text: num(tick) }).setCssProps({ '--saga-ps-y': y });
			columns.createDiv({ cls: 'saga-ps-grid' }).setCssProps({ '--saga-ps-y': y });
		}
		const labelEvery = Math.max(1, Math.ceil(items.length / 24));
		const showValues = options.values ?? items.length <= 16;
		items.forEach((item, index) => {
			const column = columns.createDiv({ cls: 'saga-ps-column' });
			const bar = column.createEl(item.open ? 'button' : 'div', { cls: 'saga-ps-bar', attr: item.open ? { type: 'button', 'aria-label': item.tip } : {} });
			bar.setCssProps({ '--saga-ps-value': String(item.value / top) });
			if (showValues && item.value) bar.createSpan({ cls: 'saga-ps-bar-value', text: num(item.value) });
			setTooltip(bar, item.tip, { placement: 'top' });
			if (item.open) bar.addEventListener('click', item.open);
			column.createDiv({ cls: 'saga-ps-bar-label', text: index % labelEvery ? '' : item.label });
		});
	}

	/**
	 * Horizontal meters: label, value, track with fill, share. One grid for the whole list, so every track starts
	 * at the same x however wide the values are. Fill is the accent unless an identity color is given; an icon
	 * takes that color too (Timeline categories), else a color shows as a dot.
	 */
	meters(parent: HTMLElement, rows: readonly { label: string; icon?: string; color?: string | null; value: number; total: number; text?: string; path?: string | null; tip?: string }[]): void {
		const list = parent.createDiv({ cls: 'saga-ps-meters' });
		for (const row of rows) {
			const item = list.createDiv({ cls: 'saga-ps-meter' });
			const name = item.createDiv({ cls: 'saga-ps-meter-name' });
			if (row.icon) {
				const icon = name.createSpan({ cls: `saga-ps-meter-icon${row.color ? ' is-colored' : ''}` });
				setIcon(icon, row.icon);
				if (row.color) icon.setCssProps({ '--saga-ps-color': row.color });
			} else if (row.color) name.createSpan({ cls: 'saga-ps-dot' }).setCssProps({ '--saga-ps-color': row.color });
			this.link(name, row.label, row.path ?? null);
			item.createDiv({ cls: 'saga-ps-meter-count', text: row.text ?? `${num(row.value)} / ${num(row.total)}` });
			const track = item.createDiv({ cls: 'saga-ps-track' });
			const fill = track.createDiv({ cls: 'saga-ps-fill' });
			fill.setCssProps({ '--saga-ps-value': String(share(row.value, row.total)), ...(row.color ? { '--saga-ps-color': row.color } : {}) });
			if (row.tip) setTooltip(track, row.tip);
			item.createDiv({ cls: 'saga-ps-meter-share', text: row.total ? pct(share(row.value, row.total)) : '—' });
		}
	}

	/** A project's Chapters as heatmap columns (only those with shown scenes), headed by their number. */
	chapterColumns(chapters: readonly StatisticsChapter[]): HeatmapColumn[] {
		return chapters.flatMap((chapter, index) => chapter.scenes.length ? [{ index, name: chapter.name, size: chapter.scenes.length,
			header: (cell: HTMLElement) => { this.chapterLink(cell, chapter, chapter.number === null ? '–' : String(chapter.number)); } }] : []);
	}

	/** Rows × columns heatmap: one hue (or the row's identity color), intensity = share of the column's scenes. */
	heatmap(parent: HTMLElement, columns: readonly HeatmapColumn[], rows: readonly HeatmapRow[], noun: string): void {
		if (!rows.length || !columns.length) { this.note(parent, `No ${noun} in the shown scenes yet.`); return; }
		const legend = parent.createDiv({ cls: 'saga-ps-legend', attr: { 'aria-hidden': 'true' } });
		legend.createSpan({ text: 'Low' });
		for (const value of [0.2, 0.45, 0.7, 1]) legend.createSpan({ cls: 'saga-ps-cell is-swatch' }).setCssProps({ '--saga-ps-mix': `${Math.round(12 + value * 78)}%` });
		legend.createSpan({ text: 'High' });
		if (rows.some(row => row.outlined?.some(Boolean))) {
			legend.createSpan({ cls: 'saga-ps-cell is-swatch is-outlined saga-ps-legend-gap' });
			legend.createSpan({ text: 'Continues, no linked scenes' });
		}
		const scroll = parent.createDiv({ cls: 'saga-ps-heatmap-scroll' });
		const grid = scroll.createDiv({ cls: 'saga-ps-heatmap', attr: { role: 'table' } });
		grid.setCssProps({ '--saga-ps-count': String(columns.length) });
		const header = grid.createDiv({ cls: 'saga-ps-heatmap-row is-header', attr: { role: 'row' } });
		header.createDiv({ attr: { role: 'columnheader' } });
		for (const column of columns) column.header(header.createDiv({ cls: 'saga-ps-heatmap-column', attr: { role: 'columnheader' } }));
		for (const row of rows) {
			const line = grid.createDiv({ cls: 'saga-ps-heatmap-row', attr: { role: 'row' } });
			const name = line.createDiv({ cls: 'saga-ps-heatmap-name', attr: { role: 'rowheader' } });
			if (row.color !== undefined) name.createSpan({ cls: 'saga-ps-dot' }).setCssProps(row.color ? { '--saga-ps-color': row.color } : {});
			this.link(name, row.label, row.path ?? null);
			for (const column of columns) {
				const value = row.cells[column.index] ?? 0, count = row.counts[column.index] ?? 0, outlined = !count && !!row.outlined?.[column.index];
				const cell = line.createDiv({ cls: `saga-ps-cell${count ? '' : outlined ? ' is-outlined' : ' is-empty'}`,
					attr: { role: 'cell', 'aria-label': `${row.label}, ${column.name}: ${plural(count, 'scene')}` } });
				if (count) cell.setCssProps({ '--saga-ps-mix': `${Math.round(12 + value * 78)}%`, ...(row.color ? { '--saga-ps-color': row.color } : {}) });
				else if (outlined && row.color) cell.setCssProps({ '--saga-ps-color': row.color });
				setTooltip(cell, outlined ? `${row.label} · ${column.name}\nContinues here; no scene links to it`
					: `${row.label} · ${column.name}\n${plural(count, 'scene')} of ${column.size} (${pct(value)})`);
			}
		}
	}

	/**
	 * A compact table spanning its panel; a cell is text, a link to a path, or a custom builder. Value columns stay
	 * as narrow as their content (numeric ones right-aligned) and the free width goes to the name column, or, when
	 * `bar` gives each row a measure, to a slim accent bar after the name, so the width shows the ranking instead of
	 * staying empty.
	 */
	table(parent: HTMLElement, headers: readonly string[], rows: readonly (readonly TableCell[])[], empty = 'None yet.', options: { bar?: readonly number[] } = {}): void {
		if (!rows.length) { this.note(parent, empty); return; }
		const max = options.bar?.length === rows.length ? Math.max(0, ...options.bar) : 0;
		const numeric = this.numericColumns(headers, rows);
		const table = parent.createDiv({ cls: `saga-ps-table${max ? ' has-bar' : ''}`, attr: { role: 'table' } });
		table.setCssProps({ '--saga-ps-rest': String(headers.length - 1) });
		const header = table.createDiv({ cls: 'saga-ps-table-row is-header', attr: { role: 'row' } });
		headers.forEach((label, column) => {
			header.createDiv({ cls: numeric[column] ? 'is-number' : '', text: label, attr: { role: 'columnheader' } });
			if (column === 0 && max) header.createDiv({ attr: { 'aria-hidden': 'true' } });
		});
		rows.forEach((row, index) => {
			const line = table.createDiv({ cls: 'saga-ps-table-row', attr: { role: 'row' } });
			row.forEach((value, column) => {
				if (column === 1 && max) line.createDiv({ cls: 'saga-ps-table-bar', attr: { 'aria-hidden': 'true' } })
					.createSpan().setCssProps({ '--saga-ps-value': String((options.bar![index] ?? 0) / max) });
				this.tableCell(line.createDiv({ cls: numeric[column] ? 'is-number' : '', attr: { role: 'cell' } }), value);
			});
		});
	}

	private numericColumns(headers: readonly string[], rows: readonly (readonly TableCell[])[]): boolean[] {
		return headers.map((_, column) => column > 0 && rows.every(row => { const value = row[column]; return typeof value === 'string' && /^[\d.,%()+\s—–-]*$/u.test(value); }));
	}

	private tableCell(cell: HTMLElement, value: TableCell): void {
		if (typeof value === 'string') { cell.setText(value); return; }
		if (value.build) value.build(cell);
		else if (value.node) {
			const node = value.node, button = cell.createEl('button', { cls: 'saga-ps-link', text: value.text, attr: { type: 'button' } });
			setTooltip(button, 'Show on canvas'); button.addEventListener('click', () => this.view.node(node));
		} else this.link(cell, value.text, value.path ?? null);
	}

	/** The table's look, with a chevron on rows that have `detail`. Toggling only shows or hides that row's content. */
	expandableTable(parent: HTMLElement, headers: readonly string[], rows: readonly ExpandableRow[]): void {
		const numeric = this.numericColumns(headers, rows.map(row => row.cells));
		const table = parent.createDiv({ cls: 'saga-ps-table saga-ps-expandable', attr: { role: 'table' } });
		table.setCssProps({ '--saga-ps-rest': String(headers.length - 1) });
		const header = table.createDiv({ cls: 'saga-ps-table-row is-header', attr: { role: 'row' } });
		headers.forEach((label, column) => { header.createDiv({ cls: numeric[column] ? 'is-number' : '', text: label, attr: { role: 'columnheader' } }); });
		for (const row of rows) {
			const line = table.createDiv({ cls: 'saga-ps-table-row', attr: { role: 'row' } });
			let chevron: HTMLElement | null = null;
			row.cells.forEach((value, column) => {
				const cell = line.createDiv({ cls: numeric[column] ? 'is-number' : '', attr: { role: 'cell' } });
				if (column === 0) chevron = row.detail
					? cell.createEl('button', { cls: 'saga-ps-expand clickable-icon', attr: { type: 'button' } })
					: cell.createSpan({ cls: 'saga-ps-expand is-empty', attr: { 'aria-hidden': 'true' } });
				this.tableCell(cell, value);
			});
			if (!row.detail || !chevron) continue;
			const toggle = chevron as HTMLElement, build = row.detail;
			setIcon(toggle, 'chevron-right');
			const detail = table.createDiv({ cls: 'saga-ps-expand-detail' });
			let open = false, built = false;
			const apply = (next: boolean) => {
				open = next;
				if (open && !built) { built = true; build(detail); }
				detail.hidden = !open;
				toggle.toggleClass('is-open', open);
				toggle.setAttribute('aria-expanded', String(open));
				toggle.setAttribute('aria-label', `${open ? 'Collapse' : 'Expand'} ${row.label}`);
			};
			apply(row.open);
			toggle.addEventListener('click', () => { apply(!open); row.toggle(open); });
		}
	}

	/** Table on the left, circle and legend on the right; `.saga-ps-promises` stacks them in a narrow view. */
	promiseLayout(parent: HTMLElement): { main: HTMLElement; side: HTMLElement } {
		const layout = parent.createDiv({ cls: 'saga-ps-promises' });
		return { main: layout.createDiv({ cls: 'saga-ps-promises-main' }), side: layout.createDiv({ cls: 'saga-ps-promises-side' }) };
	}

	private promiseCard(parent: HTMLElement, ref: PromiseRef, reveal: boolean): void {
		if (reveal) { this.nodeLink(parent, ref.name, ref.tooltip, ref.nodeId); return; }
		const label = this.link(parent, ref.name, null);
		if (ref.tooltip) setTooltip(label, ref.tooltip);
	}

	/** The first scene as a link; any others stay one quiet `+N` with their names as its tooltip. */
	private promiseScenes(parent: HTMLElement, refs: readonly PromiseRef[], cls = 'saga-ps-link'): void {
		const [first, ...rest] = refs;
		if (!first) return;
		this.link(parent, first.name, first.path, cls);
		if (rest.length) setTooltip(parent.createSpan({ cls: 'saga-ps-muted saga-ps-promise-more', text: `+${rest.length}` }), rest.map(ref => ref.name).join('\n'));
	}

	/** Promise, Introduced, Payoff with its scene, Status. `reveal` is false for a book whose Canvas isn't the active one. */
	promiseTable(parent: HTMLElement, rows: readonly PromiseRow[], reveal: boolean): void {
		const inner = (cell: HTMLElement) => cell.createDiv({ cls: 'saga-ps-promise-cell' });
		const box = parent.createDiv({ cls: 'saga-ps-promise-table' });
		this.table(box, ['Promise', 'Introduced', '', 'Payoff', 'Status'], rows.map(row => {
			const state = row.status === 'resolved' ? 'Resolved' : row.status === 'unresolved' ? 'Unresolved' : 'Needs attention';
			const kind = row.status === 'resolved' ? 'is-resolved' : row.status === 'unresolved' ? 'is-unresolved' : 'is-attention';
			return [
				{ text: row.name, build: cell => {
					const content = inner(cell);
					setIcon(content.createSpan({ cls: `saga-ps-status-icon ${kind}`, attr: { 'aria-hidden': 'true' } }), row.status === 'resolved' ? 'circle-check' : row.status === 'unresolved' ? 'circle' : 'alert-triangle');
					this.promiseCard(content, row, reveal);
				} },
				{ text: '', build: cell => {
					const content = inner(cell);
					if (row.introductions.length) this.promiseScenes(content, row.introductions);
					else content.createSpan({ cls: 'saga-ps-muted', text: 'No scene' });
				} },
				{ text: '', build: cell => { cell.addClass('saga-ps-promise-arrow'); setIcon(cell.createSpan({ attr: { 'aria-hidden': 'true' } }), 'arrow-right'); } },
				{ text: '', build: cell => {
					const content = inner(cell);
					for (const payoff of row.payoffs) this.promiseCard(content, payoff, reveal);
					if (!row.payoffs.length) content.createSpan({ cls: 'saga-ps-muted saga-ps-promise-none', text: row.status === 'unresolved' ? 'No payoff yet' : 'No payoff card' });
					this.promiseScenes(content, row.payoffScenes, 'saga-ps-link is-scene');
				} },
				{ text: '', build: cell => {
					const reason = row.problems.length ? `${state}: ${row.problems.join(', ')}` : state;
					setTooltip(cell.createSpan({ cls: `saga-ps-status ${kind}`, text: state, attr: { 'aria-label': reason } }), reason);
				} },
			];
		}), 'No Promise cards on the Canvas.');
	}

	/** Cards the graph can't relate to a Promise, as one wrapping line each so a long reason never clips. */
	promiseCardProblems(parent: HTMLElement, problems: readonly PromiseCardProblem[], reveal: boolean): void {
		if (!problems.length) return;
		const list = parent.createDiv({ cls: 'saga-ps-promise-problems' });
		for (const item of problems) {
			const row = list.createDiv({ cls: 'saga-ps-promise-problem' });
			setIcon(row.createSpan({ cls: 'saga-ps-status-icon is-attention', attr: { 'aria-hidden': 'true' } }), 'alert-triangle');
			this.promiseCard(row, item, reveal);
			row.createSpan({ cls: 'saga-ps-promise-problem-reason', text: item.problem });
		}
	}

	/** One part-to-whole circle with a 2px surface gap between states, its legend, then optional facts. */
	promiseChart(parent: HTMLElement, chart: PromiseChart): void {
		const { promises, resolved, unresolved, withIssues, cardProblems } = chart;
		const rate = share(resolved, promises);
		const summary = `${plural(promises, 'promise')}: ${num(resolved)} resolved, ${num(unresolved)} unresolved, ${num(withIssues)} needing attention`;
		const donut = parent.createDiv({ cls: 'saga-ps-donut', attr: { role: 'img', 'aria-label': summary } });
		const svg = donut.createSvg('svg', { attr: { viewBox: '0 0 36 36' } });
		svg.createSvg('circle', { cls: 'saga-ps-donut-track', attr: { cx: '18', cy: '18', r: '15.9' } });
		const arcs = ([['is-resolved', resolved, 'Resolved'], ['is-unresolved', unresolved, 'Unresolved'], ['is-attention', withIssues, 'Needs attention']] as const).filter(([, value]) => value > 0);
		const gap = arcs.length > 1 ? 1 : 0;
		let start = 0;
		for (const [cls, value, label] of arcs) {
			const length = value / promises * 100;
			// createSvg passes a class string to classList.add unchanged, so it takes one class at a time.
			const arc = svg.createSvg('circle', { cls: 'saga-ps-donut-arc', attr: { cx: '18', cy: '18', r: '15.9', pathLength: '100',
				'stroke-dasharray': `${Math.max(0.5, length - gap)} 100`, 'stroke-dashoffset': String(-(start + gap / 2)) } });
			arc.classList.add(cls);
			arc.createSvg('title').textContent = `${label}: ${num(value)} (${pct(value / promises)})`;
			start += length;
		}
		const center = donut.createDiv({ cls: 'saga-ps-donut-center' });
		center.createDiv({ cls: 'saga-ps-donut-value', text: num(promises) });
		center.createDiv({ cls: 'saga-ps-donut-label', text: promises === 1 ? 'promise' : 'promises' });
		if (chart.rate && promises) {
			center.createDiv({ cls: 'saga-ps-donut-rate', text: pct(rate) });
			center.createDiv({ cls: 'saga-ps-donut-label is-faint', text: 'resolved' });
		}
		const details = parent.createDiv({ cls: 'saga-ps-donut-details' });
		const legend = details.createDiv({ cls: 'saga-ps-donut-legend' });
		const entry = (cls: string, icon: string, label: string, count: number, part: string, action?: { tip: string; run: () => void }, tip?: string) => {
			const item = legend.createDiv({ cls: 'saga-ps-donut-entry' });
			setIcon(item.createSpan({ cls: `saga-ps-status-icon is-legend ${cls}`, attr: { 'aria-hidden': 'true' } }), icon);
			if (action) this.action(item, label, action.tip, action.run);
			else item.createSpan({ text: label });
			const value = item.createSpan({ cls: 'saga-ps-donut-count', text: num(count) });
			if (tip) setTooltip(value, tip);
			item.createSpan({ cls: 'saga-ps-donut-share', text: part });
		};
		const part = (value: number) => promises ? pct(value / promises) : '—';
		entry('is-resolved', 'circle-check', 'Resolved', resolved, part(resolved));
		entry('is-unresolved', 'circle', 'Unresolved', unresolved, part(unresolved), chart.showUnresolved);
		entry('is-attention', 'alert-triangle', 'Needs attention', withIssues + cardProblems, cardProblems ? '—' : part(withIssues), undefined,
			cardProblems ? `${plural(withIssues, 'promise')} · ${plural(cardProblems, 'other card')}` : undefined);
		if (!chart.facts?.length) return;
		const facts = details.createDiv({ cls: 'saga-ps-donut-facts' });
		for (const fact of chart.facts) {
			const item = facts.createDiv({ cls: 'saga-ps-donut-fact' });
			const label = item.createSpan({ text: fact.label });
			if (fact.tip) setTooltip(label, fact.tip);
			item.createSpan({ cls: 'saga-ps-donut-fact-value', text: fact.value });
		}
	}

	/**
	 * A collapsed list of notes (unreferenced Lore, scenes missing a field, …) as pills in the Plot panel's pill
	 * style: icon + name, opening the note (middle-click: new tab).
	 */
	paths(parent: HTMLElement, summary: string, paths: readonly string[], kind: 'scene' | 'lore' | 'location' | 'event' | 'storyline' = 'lore'): void {
		if (!paths.length) return;
		const details = parent.createEl('details', { cls: 'saga-ps-details' });
		details.createEl('summary', { text: summary });
		const list = details.createDiv({ cls: 'saga-ps-pills' });
		const icon = kind === 'scene' ? 'file-text' : kind === 'location' ? 'map-pin' : kind === 'event' ? 'calendar' : kind === 'storyline' ? 'git-branch' : 'bookmark';
		for (const path of paths) {
			const pill = list.createEl('button', { cls: 'saga-ps-pill', attr: { type: 'button' } });
			setIcon(pill.createSpan({ cls: 'saga-ps-pill-icon', attr: { 'aria-hidden': 'true' } }), icon);
			pill.createSpan({ cls: 'saga-ps-pill-label', text: kind === 'scene' ? manuscriptName(path) : noteName(path) });
			setTooltip(pill, path);
			this.opens(pill, path);
		}
	}

	segmented<T extends string>(parent: HTMLElement, options: readonly { id: T; label: string }[], current: T, choose: (id: T) => void): void {
		const group = parent.createDiv({ cls: 'saga-ps-segmented', attr: { role: 'group' } });
		for (const option of options) {
			const button = group.createEl('button', { cls: option.id === current ? 'is-active' : '', text: option.label, attr: { type: 'button', 'aria-pressed': String(option.id === current) } });
			button.addEventListener('click', () => { if (option.id !== current) choose(option.id); });
		}
	}

	/** A compact native select for a choice with many options (Lore types). */
	select(parent: HTMLElement, label: string, options: readonly { id: string; label: string }[], current: string, choose: (id: string) => void): void {
		const select = parent.createEl('select', { cls: 'dropdown saga-ps-select', attr: { 'aria-label': label } });
		for (const option of options) select.createEl('option', { text: option.label, attr: { value: option.id } });
		select.value = current;
		select.addEventListener('change', () => choose(select.value));
	}

	/** Stacked utilization rows: assigned / mentioned only / not referenced, with a legend. */
	utilization(parent: HTMLElement, rows: readonly { label: string; path?: string | null; assigned: number; mentioned: number; unreferenced: number }[]): void {
		const legend = parent.createDiv({ cls: 'saga-ps-legend' });
		for (const [cls, label] of [['is-assigned', 'Assigned'], ['is-mentioned', 'Mentioned only'], ['is-unreferenced', 'Not referenced']] as const) {
			const item = legend.createSpan({ cls: 'saga-ps-legend-item' }); item.createSpan({ cls: `saga-ps-swatch ${cls}` }); item.createSpan({ text: label });
		}
		const stacks = parent.createDiv({ cls: 'saga-ps-stacks' });
		for (const row of rows) {
			const line = stacks.createDiv({ cls: 'saga-ps-stack-row' });
			if (row.path === undefined) line.createDiv({ cls: 'saga-ps-meter-name', text: row.label });
			else this.link(line.createDiv({ cls: 'saga-ps-meter-name' }), row.label, row.path);
			const stack = line.createDiv({ cls: 'saga-ps-stack' });
			for (const [cls, value, label] of [['is-assigned', row.assigned, 'assigned'], ['is-mentioned', row.mentioned, 'only mentioned'], ['is-unreferenced', row.unreferenced, 'not referenced']] as const) {
				if (!value) continue;
				const segment = stack.createDiv({ cls: `saga-ps-segment ${cls}` });
				segment.setCssProps({ '--saga-ps-grow': String(value) });
				setTooltip(segment, `${row.label}: ${plural(value, 'note')} ${label}`);
			}
			line.createDiv({ cls: 'saga-ps-meter-count', text: `${num(row.assigned + row.mentioned)} / ${num(row.assigned + row.mentioned + row.unreferenced)}` });
		}
	}

	/**
	 * Revision progress: a donut of the applicable scene/pass pairs (complete in the accent, modified since review in
	 * warning, comparison unavailable faint, not reviewed as the bare track) with the floored share complete at its
	 * centre and a legend, beside stacked bars per pass or book in the same colours. Modified and unavailable pairs are
	 * their own segments, never part of complete; no pairs is a note, never 100%.
	 */
	revisionChart(parent: HTMLElement, chart: RevisionChart): void {
		const { totals } = chart, percent = revisionPercent(totals);
		if (percent === null) { this.note(parent, 'No scenes to review yet.'); return; }
		const layout = parent.createDiv({ cls: 'saga-ps-revision' });
		const side = layout.createDiv({ cls: 'saga-ps-revision-side' });
		const summary = `${percent}% complete: ${num(totals.complete)} of ${plural(totals.pairs, 'scene pass', 'scene passes')}`
			+ REVISION_PARTS.slice(1).map(part => `, ${num(totals[part.key])} ${part.label.toLocaleLowerCase()}`).join('');
		const donut = side.createDiv({ cls: 'saga-ps-donut', attr: { role: 'img', 'aria-label': summary } });
		const svg = donut.createSvg('svg', { attr: { viewBox: '0 0 36 36' } });
		svg.createSvg('circle', { cls: 'saga-ps-donut-track', attr: { cx: '18', cy: '18', r: '15.9' } });
		const arcs = REVISION_PARTS.slice(0, 3).filter(part => totals[part.key] > 0);
		const gap = arcs.length > 1 || totals.none ? 1 : 0;
		let start = 0;
		for (const part of arcs) {
			const length = totals[part.key] / totals.pairs * 100;
			// createSvg passes a class string to classList.add unchanged, so it takes one class at a time.
			const arc = svg.createSvg('circle', { cls: 'saga-ps-donut-arc', attr: { cx: '18', cy: '18', r: '15.9', pathLength: '100',
				'stroke-dasharray': `${Math.max(0.5, length - gap)} 100`, 'stroke-dashoffset': String(-(start + gap / 2)) } });
			arc.classList.add(part.cls);
			arc.createSvg('title').textContent = `${part.label}: ${num(totals[part.key])} (${pct(totals[part.key] / totals.pairs)})`;
			start += length;
		}
		const center = donut.createDiv({ cls: 'saga-ps-donut-center' });
		center.createDiv({ cls: 'saga-ps-donut-value', text: `${percent}%` });
		center.createDiv({ cls: 'saga-ps-donut-label', text: 'complete' });
		center.createDiv({ cls: 'saga-ps-donut-label is-faint', text: `${num(totals.complete)} / ${num(totals.pairs)}` });
		const details = side.createDiv({ cls: 'saga-ps-donut-details' });
		const legend = details.createDiv({ cls: 'saga-ps-donut-legend' });
		for (const part of REVISION_PARTS) {
			const item = legend.createDiv({ cls: 'saga-ps-donut-entry' });
			item.createSpan({ cls: `saga-ps-swatch ${part.cls}`, attr: { 'aria-hidden': 'true' } });
			item.createSpan({ text: part.label });
			item.createSpan({ cls: 'saga-ps-donut-count', text: num(totals[part.key]) });
			item.createSpan({ cls: 'saga-ps-donut-share', text: pct(totals[part.key] / totals.pairs) });
		}
		const facts = details.createDiv({ cls: 'saga-ps-donut-facts' });
		const fact = (label: string, value: string, tip?: string) => {
			const item = facts.createDiv({ cls: 'saga-ps-donut-fact' });
			const name = item.createSpan({ text: label });
			if (tip) setTooltip(name, tip);
			item.createSpan({ cls: 'saga-ps-donut-fact-value', text: value });
		};
		fact('Scenes fully reviewed', `${num(chart.completeScenes)} of ${num(chart.scenes)}`, 'Scenes whose every applicable pass is currently complete');
		if (chart.unresolved) fact('Unresolved scene IDs', num(chart.unresolved), 'Scenes whose earlier reviews are not counted until their identity is resolved in Scene overview');
		const main = layout.createDiv({ cls: 'saga-ps-revision-main' });
		const key = main.createDiv({ cls: 'saga-ps-legend' });
		for (const part of REVISION_PARTS) {
			const item = key.createSpan({ cls: 'saga-ps-legend-item' }); item.createSpan({ cls: `saga-ps-swatch ${part.cls}` }); item.createSpan({ text: part.label });
		}
		for (const group of chart.groups) {
			if (!group.rows.length) continue;
			if (group.title) main.createDiv({ cls: 'saga-ps-revision-group', text: group.title });
			const stacks = main.createDiv({ cls: 'saga-ps-stacks' });
			for (const row of group.rows) {
				const line = stacks.createDiv({ cls: 'saga-ps-stack-row' });
				const name = line.createDiv({ cls: 'saga-ps-meter-name' });
				name.createSpan({ text: row.label });
				if (row.detail) name.createSpan({ cls: 'saga-ps-revision-detail', text: row.detail });
				const stack = line.createDiv({ cls: 'saga-ps-stack' });
				if (!row.counts.pairs) stack.createDiv({ cls: 'saga-ps-segment is-rev-none' }).setCssProps({ '--saga-ps-grow': '1' });
				for (const part of REVISION_PARTS) {
					const value = row.counts[part.key];
					if (!value) continue;
					const segment = stack.createDiv({ cls: `saga-ps-segment ${part.cls}` });
					segment.setCssProps({ '--saga-ps-grow': String(value) });
					setTooltip(segment, `${row.label} · ${part.label}: ${num(value)} of ${num(row.counts.pairs)} (${pct(value / row.counts.pairs)})`);
				}
				const share = revisionPercent(row.counts);
				line.createDiv({ cls: 'saga-ps-meter-count', text: share === null ? '—' : `${num(row.counts.complete)} / ${num(row.counts.pairs)} · ${share}%` });
			}
		}
	}

	/** Recorded Historical Lore states: one summary sentence, an unreadable note, and the busiest notes. */
	history(parent: HTMLElement, history: HistoryStatistics, empty: string): void {
		if (!history.notes && !history.unreadable) { this.note(parent, empty); return; }
		this.note(parent, `${plural(history.states, 'state')} in ${plural(history.notes, 'note')}: ${num(history.byKind.baseline)} baseline, ${num(history.byKind.transition)} transition, ${num(history.byKind.checkpoint)} checkpoint. Anchored to ${num(history.byAnchor.event)} events, ${num(history.byAnchor.scene)} scenes, ${num(history.byAnchor.chapter)} chapters.`);
		if (history.unreadable) this.note(parent, `${plural(history.unreadable, 'history', 'histories')} could not be read and ${history.unreadable === 1 ? 'is' : 'are'} not counted. Open the note's History to review.`);
		this.table(parent, ['Note', 'States'], history.perNote.slice(0, 10).map(row => [{ text: row.title, path: row.path }, num(row.states)]), undefined,
			{ bar: history.perNote.slice(0, 10).map(row => row.states) });
	}
}
