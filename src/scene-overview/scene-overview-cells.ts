import { setIcon } from 'obsidian';
import { sceneCount, sceneOverviewProgress, type SceneOverviewValue, type SceneOverviewWordSummary } from './scene-overview';
import { PLANNING_COLORS } from '../planning/canvas/planning-colors';
import { marker } from './scene-overview-dialogs';

// Cells the Scene overview and the Chapter overview render alike.

/** Chips shown per scene cell before a "+N" pill that lists the rest in its tooltip. */
const CELL_CHIP_LIMIT = 3;

const STATE_ICONS = { resolved: 'circle-check', open: 'circle', attention: 'alert-triangle' } as const;

/**
 * Leading marker telling a Promise pill from a Payoff pill (owner choice: planted, then grown), in the Canvas card
 * colour of its type.
 */
const PROMISE_MARKERS: Record<string, { icon: string; color: string }> = {
	Promise: { icon: 'sprout', color: PLANNING_COLORS.promise },
	Payoff: { icon: 'tree-deciduous', color: PLANNING_COLORS.payoff },
};

const goalBalance = (words: number, goal: number) => `${Math.abs(goal - words).toLocaleString()} ${words > goal ? 'over goal' : 'remaining'}`;

/** Body words; a folder adds its descendant scenes. "…" until counted. */
export function wordsCell(cell: HTMLElement, words: number | null, folder: boolean): void {
	cell.createSpan({ cls: `saga-so-number${folder ? ' is-total' : ''}${words === null ? ' saga-so-empty' : ''}`, text: words === null ? '…' : words.toLocaleString() });
}

/**
 * Goal, progress bar and percentage. A scene's goal is a quiet button that opens the goal dialog for that scene
 * ("—" without one); a folder uses its own target or the aggregate of goal-bearing scenes.
 */
export function goalCell(cell: HTMLElement, title: string, explicit: number | null | undefined, sceneWords: number | null, folder: SceneOverviewWordSummary | null): void {
	const wrap = cell.createDiv({ cls: 'saga-so-goal' });
	const goal = explicit ?? folder?.goal ?? null;
	const words = folder ? (explicit || !goal ? folder.words : folder.goalWords) : sceneWords;
	const button = wrap.createEl('button', { cls: 'saga-so-goal-button',
		attr: { type: 'button', 'aria-label': `Edit ${folder ? 'folder' : 'scene'} goal of ${title}` } });
	if (folder && goal) setIcon(button.createSpan({ cls: 'saga-so-goal-icon', attr: { 'aria-hidden': 'true' } }), explicit ? 'target' : 'sigma');
	button.createSpan({ text: goal?.toLocaleString() ?? (folder ? 'Set goal' : '—') });
	button.toggleClass('is-empty', !goal);
	if (folder) {
		button.toggleClass('is-aggregate', !explicit && !!goal);
		const detail = [
			`${title} — Word goal`,
			`Explicit folder goal: ${explicit?.toLocaleString() ?? 'Unset'}`,
			`Aggregate scene goals: ${folder.goal?.toLocaleString() ?? 'None'}`,
			`Scene goal coverage: ${folder.goaled} of ${sceneCount(folder.scenes)}`,
			`${goal && !explicit ? 'Words in scenes with goals' : 'Folder words'}: ${words?.toLocaleString() ?? 'Counting…'}`,
			...(goal && words !== null ? [`${words > goal ? 'Words over goal' : 'Remaining words'}: ${Math.abs(goal - words).toLocaleString()}`] : []),
		].join('\n');
		wrap.title = detail;
		button.setAttribute('aria-description', detail);
	} else if (goal && words !== null) wrap.title = `${words.toLocaleString()} words · ${goalBalance(words, goal)}`;
	const progress = sceneOverviewProgress(words, goal);
	if (!progress) return;
	const bar = wrap.createDiv({ cls: `saga-so-progress${progress.over ? ' is-over' : ''}`, attr: { role: 'progressbar', 'aria-valuemin': '0', 'aria-valuemax': '100',
		'aria-valuenow': String(Math.round(progress.fill)), 'aria-label': `${progress.percent}% of the word goal` } });
	bar.createDiv({ cls: 'saga-so-progress-fill' }).setCssProps({ width: `${progress.fill}%` });
	wrap.createSpan({ cls: 'saga-so-percent', text: `${progress.percent}%` });
}

/** Binder statuses with the Binder's own status icons in their set colours. */
export function statusCell(cell: HTMLElement, values: readonly SceneOverviewValue[]): void {
	if (!values.length) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
	const list = cell.createDiv({ cls: 'saga-so-statuses' });
	for (const value of values) {
		const item = list.createSpan({ cls: 'saga-so-status', attr: { title: value.label } });
		marker(item, value.icon ? { icon: value.icon, ...(value.color ? { color: value.color } : {}) } : undefined);
		item.createSpan({ cls: 'saga-so-status-label', text: value.label });
	}
}

/** The project's word line beside **Project goal**: active words, the goal, its progress and what is cut. */
export function projectGoalDetail(words: number | null, goal: number | undefined, cutScenes: number): string[] {
	const progress = sceneOverviewProgress(words, goal ?? null);
	return [`${words?.toLocaleString() ?? '…'} words in full manuscript`, goal ? `Goal ${goal.toLocaleString()}` : 'Goal unset',
		...(goal && progress && words !== null ? [`${progress.percent}% · ${goalBalance(words, goal)}`] : []),
		...(cutScenes ? [`${sceneCount(cutScenes)} cut`] : [])];
}

/** POV, Characters, Locations and Lore are accent-tinted lore pills; Plotline pills stay neutral behind their colour dot. */
export function chipCell(cell: HTMLElement, values: readonly SceneOverviewValue[], dots: boolean, beats = false, limit = CELL_CHIP_LIMIT): void {
	if (!values.length) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
	const chips = cell.createDiv({ cls: 'saga-so-chips' });
	for (const value of beats ? values : values.slice(0, limit)) {
		const chip = beats ? chips.createEl('button', { cls: `saga-so-chip saga-so-beat${value.inherited ? ' is-inherited' : ''}`, attr: { type: 'button', 'aria-label': `Open ${value.label} in Beat Sheet` } })
			: chips.createSpan({ cls: `saga-so-chip${dots ? '' : ' is-lore'}` });
		if (beats && value.key) chip.setAttribute('data-beat-node', value.key);
		if (dots && value.key) marker(chip, value.color ? { dot: true, color: value.color } : { dot: true });
		chip.createSpan({ cls: 'saga-so-chip-label', text: value.label });
		const tooltip = [value.detail, value.label].filter(Boolean).join(': ');
		if (!value.key) { chip.addClass('is-unresolved'); chip.setAttribute('title', value.title ?? `Unresolved link: ${value.label}`); }
		else chip.setAttribute('title', value.title ?? tooltip);
	}
	if (!beats) morePill(chips, values, limit);
}

/**
 * Threads ("name · roles" behind the colour dot, as Plot's Thread pills) and Promises/Payoffs ("name · Promise" /
 * "name · Payoff" behind a sprout or tree icon in the Promise or Payoff card colour), each followed by Plot's
 * resolution icon: resolved, unresolved or needs attention, with the state as its tooltip.
 */
export function storylineCell(cell: HTMLElement, values: readonly SceneOverviewValue[], threads: boolean, limit = CELL_CHIP_LIMIT): void {
	if (!values.length) { cell.createSpan({ cls: 'saga-so-empty', text: '—' }); return; }
	const chips = cell.createDiv({ cls: 'saga-so-chips' });
	for (const value of values.slice(0, limit)) {
		const chip = chips.createSpan({ cls: 'saga-so-chip' });
		if (threads) marker(chip, { dot: true, ...(value.color ? { color: value.color } : {}) });
		else {
			const kind = PROMISE_MARKERS[value.detail ?? ''];
			if (kind) { marker(chip, kind); chip.addClass(`is-${(value.detail ?? '').toLocaleLowerCase()}`); }
		}
		chip.createSpan({ cls: 'saga-so-chip-label', text: value.detail ? `${value.label} · ${value.detail}` : value.label });
		if (value.state) {
			const state = chip.createSpan({ cls: `saga-so-state is-${value.state.tone}`, attr: { 'aria-label': value.state.label, role: 'img' } });
			setIcon(state, STATE_ICONS[value.state.tone]);
		}
		chip.setAttribute('title', value.title ?? [threads ? `${value.label} · ${value.detail ?? ''}` : `${value.detail ?? ''}: ${value.label}`, value.state?.label].filter(Boolean).join(' — '));
	}
	morePill(chips, values, limit);
}

function morePill(chips: HTMLElement, values: readonly SceneOverviewValue[], limit: number): void {
	if (values.length <= limit) return;
	chips.createSpan({ cls: 'saga-so-chip is-more', text: `+${values.length - limit}`,
		attr: { title: values.slice(limit).map(value => value.detail && value.detail !== value.label ? `${value.label} · ${value.detail}` : value.label).join(', ') } });
}
