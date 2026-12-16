import { setIcon } from 'obsidian';
import type SagaPlugin from '../../main';
import { actionIconButton } from '../../shared/action-button';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { configuredPathKey } from '../../core/projects';
import { chronologyDateText, confirmedOrder, type ChronologyEvent } from '../../timeline/timeline-chronology';
import type { SearchDropdownBinding } from '../../shared/search-dropdown';
import type { KnowledgeReadout } from './knowledge-consumer';
import { chooser, entityPill, pillControl, textLink, titleOf } from './knowledge-controls';
import type { Acquisition, KnowledgeItem } from './knowledge-model';
import { characterKnowledge, knowledgeManuscriptPosition, type KnowledgeState, type WorldCursor } from './knowledge-resolver';
import { knowledgeEventAt, knowledgePlacement, type KnowledgeTrayGroup } from './knowledge-timeline-model';
import { formatTimelineDate, parseTimelineDate, timelineCivilDate } from '../../timeline/timeline-view-model';
import { renderCalendarDateFields } from '../../timeline/calendar/calendar-date-fields';
import { formatCalendarDate, parseCalendarDateTokens } from '../../timeline/calendar/calendar-arithmetic';
import { STANDARD_GREGORIAN_SCALE } from '../../timeline/calendar/calendar-conversion';

export type KnowledgePage = 'items' | 'comparison' | 'reader';
export const KNOWLEDGE_PAGES: readonly { key: KnowledgePage; label: string; icon: string }[] = [
	{ key: 'items', label: 'Knowledge items', icon: 'list' },
	{ key: 'comparison', label: 'Comparison', icon: 'columns-3' },
	{ key: 'reader', label: 'Reader', icon: 'glasses' },
];

/** Comparison's view state, kept by the workspace while it lives. */
export type ComparisonPoint =
	| { kind: 'event'; path: string }
	/** A chosen date: the end of that day or stated period, in the display calendar's units. */
	| { kind: 'date'; at: number; label: string; tokens: string[] };
export interface ComparisonState {
	point: ComparisonPoint | null; characters: string[];
	cell: { item: string; character: string } | null;
	/** The Knowledge owner (`kind:id`) the characters belong to. */
	owner: string | null;
}
export const emptyComparison = (): ComparisonState => ({ point: null, characters: [], cell: null, owner: null });
/**
 * The characters last compared, per Knowledge owner: the author's own choice, never a suggestion. Kept for the session
 * and in the workspace leaf's saved state, so reopening Comparison shows them again.
 */
export const comparisonMemory = new Map<string, string[]>();

const STATES: Record<Exclude<KnowledgeState, 'uncertain'>, { icon: string; label: string }> = {
	knows: { icon: 'check', label: 'Knows' },
	'learns-later': { icon: 'x', label: 'Doesn’t know' },
	forgot: { icon: 'eraser', label: 'Forgot' },
	'not-recorded': { icon: 'minus', label: 'Not recorded' },
	'needs-attention': { icon: 'alert-triangle', label: 'Needs attention' },
};
/** Why a state cannot be told, in a cell's words: the tray's reasons, named for what the author can do about them. */
const OPEN: Record<KnowledgeTrayGroup, string> = {
	initial: 'Initial', unassigned: 'Not placed', scene: 'In a Scene', undated: 'Undated Event', calendar: 'Other calendar',
	order: 'Order unclear', unplaced: 'Not placed', unavailable: 'No World time', attention: 'Needs attention',
};
const plural = (count: number, noun: string) => `${count} ${noun}${count === 1 ? '' : 's'}`;
/** Standard periods a cell names (`Learns that month`, `Forgets that day`); any other is `that period`. */
const PERIODS = new Set(['day', 'month', 'year']);
/** A point inside the chosen day or period: its last moment, so everything earlier that day counts as before it. */
const END = 1e-6;

/** The owner's Events that have a World position, in World order (supported order first, then position). */
/** Comparison's World point: the end of the chosen date or period, or just after the chosen Event; null without one. */
export function comparisonCursor(data: KnowledgeReadout, point: ComparisonPoint | null): WorldCursor | null {
	if (point?.kind === 'date') return { kind: 'point', at: point.at };
	const chosen = point?.kind === 'event' ? comparisonEvents(data).find(event => event.event.path === point.path) : undefined;
	return chosen?.event.project ? { kind: 'event', projectId: chosen.event.project.id, path: chosen.event.path, side: 'after' } : null;
}
export function comparisonEvents(data: KnowledgeReadout): ChronologyEvent[] {
	const source = data.source;
	if (!source?.worldComplete) return [];
	return [...source.events.values()].filter(event => event.world && !event.event.calendarExclusion)
		.sort((a, b) => confirmedOrder(a, b, 'world') ?? (knowledgeEventAt(a, 'world')! - knowledgeEventAt(b, 'world')! || a.event.title.localeCompare(b.event.title)));
}

export interface PageOptions {
	plugin: SagaPlugin; data: KnowledgeReadout; items: readonly KnowledgeItem[];
	name: (path: string) => string; selectItem: (id: string) => void; redraw: () => void;
}

/**
 * **Comparison**: knowledge at one World point for a few chosen characters and the items the workspace's search,
 * filter and scope show. The point is a date (the end of that day or period) or an Event (just after it); Previous and
 * Next step through the owner's dated Events. Every cell is a resolver query over the read's prepared source, so a new
 * point reads nothing. Without a point no time-dependent state is claimed: cells name the recorded anchor instead.
 */
export function renderComparison(parent: HTMLElement, options: PageOptions & { state: ComparisonState; characters: () => readonly string[];
	remember: (characters: readonly string[]) => void; total: number }): SearchDropdownBinding[] {
	const { data, items, state, name, redraw } = options, bindings: SearchDropdownBinding[] = [];
	const owner = `${data.snapshot.scope.owner.kind}:${data.snapshot.scope.owner.id}`;
	if (state.owner !== owner) { state.owner = owner; state.characters = [...comparisonMemory.get(owner) ?? []]; state.cell = null; }
	const box = parent.createDiv('saga-knowledge-compare');
	const events = comparisonEvents(data), resolver = data.resolver, source = data.source;
	if (state.point?.kind === 'event' && !events.some(event => event.event.path === (state.point as { path: string }).path)) state.point = null;
	const chosen = state.point?.kind === 'event' ? events.find(event => event.event.path === (state.point as { path: string }).path) : undefined;
	const point = box.createDiv('saga-knowledge-compare-row');
	point.createSpan({ cls: 'saga-knowledge-compare-label', text: 'At' });
	// The date: the native date picker within the Events timeline's range for Standard dates it can show; otherwise
	// (a custom display calendar, years outside 1–9999) the shared calendar date fields, which stop at any division.
	const scale = source?.scale ?? null, calendar = scale?.calendar ?? null;
	const dated = events.flatMap(event => event.world ? [event.world] : []);
	const first = dated.length ? Math.min(...dated.map(world => world.start)) : null, last = dated.length ? Math.max(...dated.map(world => world.end - 1)) : null;
	const iso = (day: number) => { const date = timelineCivilDate(Math.floor(day)); return `${String(date.year).padStart(4, '0')}-${String(date.month).padStart(2, '0')}-${String(date.day).padStart(2, '0')}`; };
	const nativeOk = (day: number) => { const year = timelineCivilDate(Math.floor(day)).year; return year >= 1 && year <= 9999; };
	const dateBox = point.createDiv('saga-knowledge-compare-date');
	const setDate = (at: number, label: string, tokens: string[]) => { state.point = { kind: 'date', at: at - END, label, tokens }; state.cell = null; };
	if (!calendar && (first === null || nativeOk(first) && nativeOk(last!))) {
		const input = dateBox.createEl('input', { type: 'date', attr: { 'aria-label': 'Date', ...first !== null ? { min: iso(first), max: iso(last!) } : {} } });
		const shown = state.point?.kind === 'date' ? Math.floor(state.point.at) : chosen?.world?.precision === 'day' ? chosen.world.start : null;
		if (shown !== null) input.value = iso(shown);
		input.addEventListener('change', () => {
			const parsed = input.value ? parseTimelineDate(input.value) : null;
			if (!parsed) { state.point = null; redraw(); return; }
			setDate(parsed.end, formatTimelineDate(parsed), [input.value]);
			redraw();
		});
	} else {
		const initial = state.point?.kind === 'date' ? state.point.tokens : [];
		renderCalendarDateFields(dateBox, scale ?? STANDARD_GREGORIAN_SCALE, initial, tokens => {
			// Typing a division redraws only the grid, so the field keeps its focus.
			if (!tokens.length) state.point = null;
			else if (calendar) {
				const parsed = parseCalendarDateTokens(calendar, tokens);
				if (parsed.ok && parsed.interval) setDate(parsed.interval.end, formatCalendarDate(calendar, parsed.interval.parts), tokens);
			} else {
				const parsed = parseTimelineDate(tokens[0]);
				if (parsed) setDate(parsed.end, formatTimelineDate(parsed), tokens);
			}
			drawBody();
		}, { compact: true });
	}
	point.createSpan({ cls: 'saga-knowledge-caption', text: 'or' });
	const field = point.createDiv('saga-knowledge-compare-field');
	if (chosen) {
		const value = field.createDiv({ cls: 'saga-knowledge-chosen', attr: { title: chosen.event.path } });
		value.createSpan({ cls: 'saga-knowledge-anchor-prefix', text: 'After ' });
		value.createSpan({ text: chosen.event.title });
		value.createSpan({ cls: 'saga-knowledge-caption', text: ` · ${chronologyDateText(chosen.event)}` });
		pillControl(value, 'x', 'Clear the Event', () => { state.point = null; redraw(); });
	} else if (events.length) {
		bindings.push(chooser(field, 'Choose an Event', () => events.map(event => ({ title: event.event.title, path: event.event.path,
			detail: [chronologyDateText(event.event), event.event.project?.name].filter(Boolean).join(' · ') })), choice => { state.point = { kind: 'event', path: choice.path }; state.cell = null; redraw(); }));
	} else field.createSpan({ cls: 'saga-knowledge-caption', text: source?.worldComplete === false ? 'World time is unavailable for this owner.' : 'No dated Events yet.' });
	// Previous and Next step through the dated Events, from the chosen Event or date.
	const at = state.point?.kind === 'date' ? state.point.at : null, index = chosen ? events.indexOf(chosen) : -1;
	const neighbour = (delta: 1 | -1) => {
		if (index >= 0) return events[index + delta];
		if (at === null) return delta > 0 ? events[0] : events[events.length - 1];
		const ordered = delta > 0 ? events : [...events].reverse();
		return ordered.find(event => delta > 0 ? knowledgeEventAt(event, 'world')! > at : knowledgeEventAt(event, 'world')! < at);
	};
	for (const [delta, icon, label] of [[-1, 'chevron-left', 'Previous Event'], [1, 'chevron-right', 'Next Event']] as const) {
		const button = actionIconButton(point, icon, label), next = neighbour(delta);
		button.disabled = !next;
		button.addEventListener('click', () => { if (next) { state.point = { kind: 'event', path: next.event.path }; state.cell = null; redraw(); } });
	}

	const people = box.createDiv('saga-knowledge-compare-row');
	people.createSpan({ cls: 'saga-knowledge-compare-label', text: 'Learners' });
	// The search stays first and in place; the chosen characters wrap after it.
	const choose = (characters: string[]) => { state.characters = characters; options.remember(characters); redraw(); };
	const add = people.createDiv('saga-knowledge-compare-field saga-knowledge-compare-add');
	bindings.push(chooser(add, 'Add learner', () => options.characters().filter(path => !state.characters.includes(path))
		.map(path => ({ title: name(path), path })).sort((a, b) => a.title.localeCompare(b.title)), choice => choose([...state.characters, choice.path])));
	const pills = people.createDiv('saga-knowledge-pills saga-knowledge-compare-people');
	for (const path of state.characters) {
		const pill = entityPill(pills, name(path), { title: path, open: () => options.plugin.app.workspace.openLinkText(path, '', false) });
		pillControl(pill, 'x', `Remove ${name(path)} from the comparison`, () => choose(state.characters.filter(other => other !== path)));
	}
	const body = box.createDiv('saga-knowledge-compare-body');

	function drawBody() {
		body.empty();
		if (!items.length) { body.createEl('p', { cls: 'saga-knowledge-caption', text: 'No matching items.' }); return; }
		if (!state.characters.length) { body.createEl('p', { cls: 'saga-knowledge-caption', text: 'Add learners to compare what they know.' }); return; }
		const cursor = comparisonCursor(data, state.point);
		if (!cursor) body.createEl('p', { cls: 'saga-knowledge-caption', text: 'Choose a date or an Event to compare what each learner knows then. Until then each cell names where the knowledge is recorded.' });
		const scroller = body.createDiv('saga-knowledge-compare-scroll');
		const table = scroller.createEl('table', { cls: 'saga-knowledge-compare-table' });
		const head = table.createEl('thead').createEl('tr');
		head.createEl('th', { text: 'Item', attr: { scope: 'col' } });
		for (const path of state.characters) head.createEl('th', { text: name(path), attr: { scope: 'col', title: path } });
		const rows = table.createEl('tbody');
		for (const item of items) {
			const row = rows.createEl('tr');
			textLink(row.createEl('th', { attr: { scope: 'row' } }), item.title, () => options.selectItem(item.id));
			for (const path of state.characters) {
				const shown = cellFor(item, path, cursor);
				const pressed = state.cell?.item === item.id && state.cell.character === path;
				const cell = row.createEl('td').createEl('button', { cls: `saga-knowledge-cell is-${shown.key}`, attr: { type: 'button', 'aria-pressed': String(pressed),
					'aria-label': `${name(path)} · ${item.title}: ${shown.label}`, title: shown.detail } });
				setIcon(cell.createSpan({ cls: 'saga-knowledge-cell-icon', attr: { 'aria-hidden': 'true' } }), shown.icon);
				cell.createSpan({ cls: 'saga-knowledge-cell-label', text: shown.label });
				cell.addEventListener('click', () => { state.cell = pressed ? null : { item: item.id, character: path }; drawBody(); });
			}
		}
		// The rows follow the workspace's search, Filter and scope; the columns are the characters chosen above.
		body.createDiv({ cls: 'saga-knowledge-caption saga-knowledge-compare-note', text: `Showing ${items.length} of ${plural(options.total, 'knowledge item')}: the search, Filter and scope choose the rows; the learners are the ones chosen above.` });
		// The selected cell's establishing record: where it was learned, and why no state follows when none does.
		const cell = state.cell && items.find(item => item.id === state.cell!.item);
		if (cell && state.cell && state.characters.includes(state.cell.character)) {
			const learner = state.cell.character, line = body.createDiv('saga-knowledge-compare-detail');
			line.createSpan({ cls: 'saga-knowledge-entry-title', text: `${name(learner)} · ${cell.title}: ` });
			const records = historyOf(cell, learner);
			if (!records.length) line.createSpan({ text: 'No acquisition is recorded. That is not proof the learner does not know.' });
			// One record reads on the line; a history lists each record, learning and forgetting, beneath it.
			for (const group of records) recordLine(records.length === 1 ? line : line.createDiv('saga-knowledge-compare-record'), cell, group, records.length > 1);
			const issue = resolver?.history(cell.id, learner)?.issue;
			if (issue) line.createDiv({ cls: 'saga-knowledge-caption', text: issue.reason === 'forgets-first' ? 'Needs attention: a forgetting is proved earlier than every learning.'
				: 'Needs attention: two records of the same kind are proved in order with nothing between them.' });
			const shown = records.length ? cellFor(cell, learner, cursor) : null;
			if (shown?.key === 'uncertain') line.createDiv({ cls: 'saga-knowledge-caption', text: shown.detail });
		}
	}

	/** One record of a learner's history: its anchor as a link, with its date; `Forgets ·` before a forgetting. */
	function recordLine(line: HTMLElement, item: KnowledgeItem, group: Acquisition, history: boolean) {
		if (history) line.createSpan({ cls: 'saga-knowledge-anchor-prefix', text: group.change === 'forgets' ? 'Forgets · ' : 'Learns · ' });
		if (group.anchor.kind === 'initial') { line.createSpan({ text: 'Initial: known from the start of the tracked chronology.' }); return; }
		if (group.anchor.kind === 'unassigned') { line.createSpan({ text: `Unassigned: the ${group.change === 'forgets' ? 'forgetting' : 'acquisition'} has no Event or Scene yet.` }); return; }
		const path = data.path(item, group.id);
		line.createSpan({ cls: 'saga-knowledge-anchor-prefix', text: group.anchor.kind === 'event' ? 'Event: ' : 'Scene: ' });
		if (path) textLink(line, titleOf(path), () => options.plugin.app.workspace.openLinkText(path, '', false), path);
		else line.createSpan({ text: 'needs attention' });
		const event = path ? source?.events.get(path) : undefined;
		if (event) line.createSpan({ cls: 'saga-knowledge-caption', text: ` · ${chronologyDateText(event.event) || 'Undated'}` });
	}
	/** The learner's records of the item in ledger order: their history of learning and forgetting it. */
	function historyOf(item: KnowledgeItem, path: string) {
		return item.acquisitions.filter(candidate => candidate.characters.some(ref => ref.path.toLocaleLowerCase() === path.toLocaleLowerCase()));
	}
	/** The record a cell names without a point: the last learning while the records net to knowing, else the last forgetting. */
	function namedRecord(records: readonly Acquisition[]) {
		const knows = records.reduce((n, group) => n + (group.change === 'learns' ? 1 : -1), 0) === 1;
		return [...records].reverse().find(group => group.change === (knows ? 'learns' : 'forgets')) ?? records[0];
	}
	/** One cell: the resolver's state at the point, with the reason in words when it cannot be told; else the anchor. */
	function cellFor(item: KnowledgeItem, path: string, cursor: WorldCursor | null): { key: string; icon: string; label: string; detail: string } {
		const records = historyOf(item, path), named = records.length ? namedRecord(records) : undefined;
		if (!cursor || !resolver) {
			if (!named) return { key: 'not-recorded', ...STATES['not-recorded'], detail: 'No acquisition is recorded.' };
			const forgets = named.change === 'forgets', verb = forgets ? 'Forgets' : 'Learns';
			if (named.anchor.kind === 'initial') return { key: 'initial', icon: 'flag', label: 'Initial', detail: 'Known from the start of the tracked chronology.' };
			if (named.anchor.kind === 'unassigned') return { key: 'recorded', icon: forgets ? 'eraser' : 'circle-dashed', label: forgets ? 'Forgets · Not placed' : 'Not placed',
				detail: `The ${forgets ? 'forgetting' : 'acquisition'} has no Event or Scene yet.` };
			const target = data.path(item, named.id), kind = named.anchor.kind === 'event' ? 'Event' : 'Scene';
			return target ? { key: 'recorded', icon: forgets ? 'eraser' : named.anchor.kind === 'event' ? 'calendar' : 'file-text', label: (forgets ? 'Forgets · ' : '') + titleOf(target), detail: `${verb} at the ${kind} ${titleOf(target)}.` }
				: { key: 'needs-attention', ...STATES['needs-attention'], detail: `The ${kind} needs attention.` };
		}
		const state = resolver.state(item.id, path, cursor);
		if (state !== 'uncertain') return { key: state, ...STATES[state], detail: state === 'learns-later' ? 'Learns it after this point.'
			: state === 'forgot' ? 'Learned it, then forgot it by this point.' : STATES[state].label };
		const reason = { key: 'uncertain', icon: 'circle-help', label: 'Order unclear', detail: 'Its order against this point cannot be established.' };
		// The record that keeps the state open names why: the first whose order against the point cannot be established.
		const group = source ? records.find(record => characterKnowledge(source, record, cursor, true) === 'uncertain') ?? records[0] : undefined;
		if (!group || !source) return reason;
		const placement = knowledgePlacement({ source, path: data.path }, item, group, 'world');
		if (placement.kind === 'tray') return { ...reason, label: (group.change === 'forgets' ? 'Forgets · ' : '') + OPEN[placement.group], detail: placement.reason };
		if (placement.kind === 'placed' && cursor.kind === 'point' && cursor.at >= placement.from && cursor.at < placement.certain)
			return { ...reason, ...openPeriod(placement.event, group.change === 'forgets' ? 'Forgets' : 'Learns') };
		return reason;
	}
	/**
	 * The open period's words. A Standard date names its day, month or year. A date placed through a custom calendar,
	 * or converted onto the display calendar, is a span in that calendar's units, never a civil unit it is not: one
	 * smallest unit takes that division's name, anything longer is "that period", and the detail states the date.
	 */
	function openPeriod(event: ChronologyEvent | undefined, verb: 'Learns' | 'Forgets'): { label: string; detail: string } {
		const title = event?.event.title ?? 'its Event', date = event?.event.date, precision = event?.world?.precision ?? 'year';
		const ending = ': whether before or after this point is not known.';
		// A duration is read like a coarse period: some point during it.
		if (precision === 'period') return { label: `${verb} during ${title}`, detail: `${verb} at ${title}, some time during it (${date ? formatTimelineDate(date) : 'its dates'})${ending}` };
		if (!date?.calendar) return { label: PERIODS.has(precision) ? `${verb} that ${precision}` : `${verb} in that period`, detail: `${verb} at ${title}, some time in that ${precision}${ending}` };
		const levels = scale?.calendar?.levels, smallest = levels?.[levels.length - 1]?.name;
		const unit = precision !== 'day' ? null : smallest ?? 'day';
		return { label: unit ? `${verb} that ${unit}` : `${verb} in that period`, detail: `${verb} at ${title}, some time in that ${unit ?? 'period'} (${date.calendar.label})${ending}` };
	}
	drawBody();
	return bindings;
}

/**
 * **Reader**: the items' first disclosures in current reading order (Series order, then each book's Binder order), in
 * the Beat Sheet's manuscript presentation: the book, the Chapter folder, then one bordered row per Scene with the
 * items it discloses as entity pills. Then unassigned and broken disclosures. Repeated disclosure is not tracked.
 */
export function renderReader(parent: HTMLElement, options: PageOptions & { openScene: (path: string) => void; edit: (item: KnowledgeItem) => void }): void {
	const { data, items, plugin } = options, source = data.source;
	const box = parent.createDiv('saga-knowledge-reader');
	const placed: { item: KnowledgeItem; path: string; at: number; projectId: string }[] = [], unassigned: KnowledgeItem[] = [], broken: KnowledgeItem[] = [];
	for (const item of items) {
		if (!item.revelation) { unassigned.push(item); continue; }
		const path = data.path(item), at = source ? knowledgeManuscriptPosition(source, item.revelation) : null;
		if (!path || !at) broken.push(item); else placed.push({ item, path, at: at.start, projectId: item.revelation.projectId });
	}
	placed.sort((a, b) => a.at - b.at || a.item.title.localeCompare(b.item.title));
	const series = (source?.parts.length ?? 0) > 1;
	if (!placed.length) box.createEl('p', { cls: 'saga-knowledge-caption', text: items.length ? 'No reader disclosures are assigned in the shown items.' : 'No matching items.' });
	const pill = (host: HTMLElement, item: KnowledgeItem, action: string) => {
		const shown = entityPill(host, item.title, { title: item.description || item.title, open: () => options.selectItem(item.id) });
		pillControl(shown, 'pencil', `${action}: ${item.title}`, () => options.edit(item));
	};
	let book = '', folderKey = '', group: HTMLElement | null = null, scene: { path: string; pills: HTMLElement; count: HTMLElement; n: number } | null = null;
	for (const entry of placed) {
		if (series && entry.projectId !== book) {
			book = entry.projectId; folderKey = '';
			box.createEl('h4', { cls: 'saga-knowledge-reader-book', text: source?.parts.find(part => part.project.id === entry.projectId)?.project.name ?? entry.projectId });
		}
		const folder = entry.path.split('/').slice(0, -1).join('/');
		if (folder !== folderKey || !group) {
			folderKey = folder;
			group = box.createDiv('saga-bs-assignment-group saga-knowledge-reader-chapter');
			const heading = group.createDiv('saga-bs-assignment is-folder');
			setIcon(heading.createSpan({ cls: 'node-icon is-folder-icon', attr: { 'aria-hidden': 'true' } }), 'folder');
			const root = plugin.settings.projects.find(project => project.id === entry.projectId)?.manuscriptRoot ?? '';
			heading.createSpan({ cls: 'saga-bs-assignment-name', text: configuredPathKey(folder || '/') === configuredPathKey(root) ? 'Manuscript' : stripBinderOrderPrefix(folder.split('/').pop() ?? folder) });
			scene = null;
		}
		if (scene?.path !== entry.path) {
			const row = group.createDiv('saga-knowledge-reader-scene');
			const head = row.createDiv('saga-knowledge-reader-scene-head');
			setIcon(head.createSpan({ cls: 'node-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
			const path: string = entry.path;
			const link = head.createEl('button', { cls: 'saga-bs-assignment-name saga-bs-link', text: titleOf(path), attr: { type: 'button', title: path } });
			link.addEventListener('click', () => options.openScene(path));
			scene = { path, count: head.createSpan({ cls: 'saga-knowledge-caption' }), pills: row.createDiv('saga-knowledge-pills'), n: 0 };
		}
		pill(scene.pills, entry.item, 'Change the disclosure');
		scene.n++;
		scene.count.setText(`${scene.n} first disclosed here`);
	}
	const list = (title: string, members: readonly KnowledgeItem[], action: string, reason?: string) => {
		if (!members.length) return;
		const section = box.createDiv('saga-knowledge-section');
		section.createEl('h4', { text: `${title} (${members.length})` });
		if (reason) section.createDiv({ cls: 'saga-knowledge-issue', text: reason });
		const pills = section.createDiv('saga-knowledge-pills');
		for (const item of members) pill(pills, item, action);
	};
	list('Unassigned', unassigned, 'Assign disclosure');
	list('Needs attention', broken, 'Change disclosure', 'The disclosure Scene is missing or outside the manuscript.');
}
