import { setIcon } from 'obsidian';
import { goalValue, measure, RECENT_ACTIVITY_DAYS, type WritingActivitySummary, type WritingGoalProgress, type WritingProjectRow } from '../writing-history/writing-history-statistics';
import { num, plural, type Renderer, type TableCell } from './statistics-renderer';

/**
 * Writing History's compact productivity panel in Project and Series statistics: recent activity, streaks and goal
 * progress for one scope, derived from the same authoritative records as the Writing History view. Detailed
 * exploration and goal management stay in that view, which the panel's header link opens.
 */

const parseKey = (key: string) => new Date(Number(key.slice(0, 4)), Number(key.slice(5, 7)) - 1, Number(key.slice(8, 10)));
export const shortDate = (key: string) => parseKey(key).toLocaleDateString(undefined, { day: 'numeric', month: 'short' });
export const longDate = (key: string) => parseKey(key).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
export const signed = (value: number) => `${value > 0 ? '+' : ''}${num(value)}`;
export const GOAL_PERIOD_LABEL = { day: 'Daily goal', week: 'Weekly goal', month: 'Monthly goal' } as const;
const GOAL_PERIOD_UNIT = { day: 'day', week: 'week', month: 'month' } as const;
export const goalMetricLabel = (progress: WritingGoalProgress) => progress.goal.metric === 'net' ? 'net words' : 'words added';

/** Goal meters (this period's value against the target) with the current and best streak. */
export function goalMeters<P extends string>(ui: Renderer<P>, parent: HTMLElement, goals: readonly WritingGoalProgress[]): void {
	ui.meters(parent, goals.map(progress => ({
		label: `${GOAL_PERIOD_LABEL[progress.goal.period]} · ${num(progress.goal.target)} ${goalMetricLabel(progress)}`,
		value: Math.max(0, progress.current.value), total: progress.goal.target, text: `${num(progress.current.value)} / ${num(progress.goal.target)}`,
		tip: `This ${GOAL_PERIOD_UNIT[progress.goal.period]}: ${num(progress.current.value)} ${goalMetricLabel(progress)}\nStreak: ${plural(progress.streak, GOAL_PERIOD_UNIT[progress.goal.period])} met · best ${num(progress.longestStreak)}`,
	})));
}

export interface WritingActivityPanelOptions {
	/** The scope's name in sentences ("this project", "this Series"). */
	subject: string;
	/** Opens the Writing History view on this scope. */
	open: () => void;
	/** Per-book rows (Series statistics), in Series order; omitted for a project. */
	books?: readonly { cell: TableCell; recent: WritingProjectRow | null; total: WritingProjectRow | null }[];
}

export function writingActivityPanel<P extends string>(ui: Renderer<P>, parent: HTMLElement, summary: WritingActivitySummary | null, options: WritingActivityPanelOptions): void {
	const panel = ui.panel(parent, 'Writing activity', `Recorded by Writing History · last ${RECENT_ACTIVITY_DAYS} days`, { wide: true, control: el => {
		const button = el.createEl('button', { cls: 'saga-ps-more', attr: { type: 'button', 'aria-label': 'Open writing history' } });
		button.createSpan({ text: 'Writing history' }); setIcon(button.createSpan(), 'chevron-right');
		button.addEventListener('click', options.open);
	} });
	if (!summary) { ui.note(panel, 'Writing History is not loaded yet.'); return; }
	if (!summary.activeDays && !summary.goals.length) {
		ui.note(panel, `No writing recorded for ${options.subject} yet. Writing History records manuscript writing from ${longDate(summary.observed.from)}; set goals in the Writing History view.`);
		return;
	}
	const last30 = summary.last30, net = (counts: typeof summary.week) => measure(counts, 'words', 'net');
	const facts = panel.createDiv({ cls: 'saga-ps-facts' });
	const fact = (label: string, value: string, detail?: string) => {
		const item = facts.createDiv({ cls: 'saga-ps-fact' });
		item.createDiv({ cls: 'saga-ps-card-label', text: label });
		item.createDiv({ cls: 'saga-ps-fact-value', text: value });
		if (detail) item.createDiv({ cls: 'saga-ps-muted', text: detail });
	};
	fact('This week', signed(net(summary.week)), `${num(summary.week.wordsAdded)} added`);
	fact('This month', signed(net(summary.month)), `${num(summary.month.wordsAdded)} added`);
	fact(`Last ${RECENT_ACTIVITY_DAYS} days`, num(last30.counts.wordsAdded), `added · ${num(last30.counts.wordsRemoved)} removed`);
	fact('Per writing day', num(last30.perActiveDay.wordsAdded), `added · ${plural(last30.activeDays, 'writing day')}`);
	fact('Current streak', plural(summary.streaks.current, 'day'), `longest ${num(summary.streaks.longest)}`);
	fact('Recorded in total', num(summary.total.wordsAdded), summary.lastActive ? `added · last ${shortDate(summary.lastActive)}` : 'added');
	ui.bars(panel, summary.recent.map(day => ({
		label: shortDate(day.date), value: day.counts.wordsAdded,
		tip: `${longDate(day.date)}\n${day.observed ? `${num(day.counts.wordsAdded)} added · ${num(day.counts.wordsRemoved)} removed · ${signed(net(day.counts))} net` : 'Before writing history began'}`,
	})), { values: false });
	if (summary.goals.length) goalMeters(ui, panel, summary.goals);
	if (options.books) ui.table(panel, ['Book', `Added (${RECENT_ACTIVITY_DAYS} days)`, 'Net', 'Writing days', 'Added in total'], options.books.map(book => [
		book.cell, num(book.recent?.counts.wordsAdded ?? 0), num(book.recent ? goalValue(book.recent.counts, 'net') : 0), num(book.recent?.activeDays ?? 0),
		num(book.total?.counts.wordsAdded ?? 0)]), 'No books yet.', { bar: options.books.map(book => book.recent?.counts.wordsAdded ?? 0) });
	ui.note(panel, `Words written in Saga's editors since ${longDate(summary.observed.from)}${options.books ? ', while each book belonged to this Series' : ''}. Base filters do not apply to writing activity.`);
}
