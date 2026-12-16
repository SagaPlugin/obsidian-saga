import { setIcon } from 'obsidian';
import { bindSearchDropdown, type SearchDropdownBinding, type SearchDropdownIcon } from '../../shared/search-dropdown';
import { isDomInstance } from '../../shared/dom-instance';
import type { KnowledgeItem } from './knowledge-model';
import type { KnowledgeState } from './knowledge-resolver';
import type { StorylineInventory } from './knowledge-consumer';

export type KnowledgeConditionKind = 'character' | 'event' | 'plotline' | 'thread' | 'unassociated';
/**
 * One condition. A learner (`character`) condition matches that learner's recorded history, whatever its time: `knows`
 * (the default) when their records net to knowing the item, `forgot` when they net to having forgotten it, `unknown`
 * when the item records nothing for them.
 */
export interface KnowledgeCondition { kind: KnowledgeConditionKind; value: string; state?: LearnerFilterState }
export type LearnerFilterState = 'knows' | 'unknown' | 'forgot';
export interface KnowledgeFilter { match: 'all' | 'any'; conditions: KnowledgeCondition[] }

export const KNOWLEDGE_CONDITION_KINDS: readonly { kind: KnowledgeConditionKind; label: string; icon: string }[] = [
	{ kind: 'character', label: 'Learner', icon: 'user' },
	{ kind: 'event', label: 'Event', icon: 'calendar' },
	{ kind: 'plotline', label: 'Plotline', icon: 'git-branch' },
	{ kind: 'thread', label: 'Thread', icon: 'route' },
	{ kind: 'unassociated', label: 'Unassociated', icon: 'unlink' },
];
export function knowledgeConditionComplete(condition: KnowledgeCondition) { return condition.kind === 'unassociated' || !!condition.value; }

/** What a filter needs from one workspace read; resolved paths are the read's own. */
export interface KnowledgeFilterFacts {
	stories?: StorylineInventory;
	path: (item: KnowledgeItem, groupId?: string) => string | null;
	storylineItems: (path: string) => ReadonlySet<string>;
	/**
	 * Comparison with a chosen point: a learner's state there (owner decision, 2026-12-06). Learner conditions then match
	 * that state, so someone who forgot and later learned again is Forgot at a point between; without it they match the
	 * recorded history.
	 */
	state?: (item: KnowledgeItem, path: string) => KnowledgeState;
}
/**
 * Whether an item meets the filter. Learner conditions concern recorded acquisitions, whatever their time: knowing
 * at a World point is the Comparison view's. Unassociated cannot be proved while storyline notes need attention.
 */
export function knowledgeMatches(filter: KnowledgeFilter | null, item: KnowledgeItem, facts: KnowledgeFilterFacts) {
	const conditions = filter?.conditions.filter(knowledgeConditionComplete) ?? [];
	if (!filter || !conditions.length) return true;
	const test = (condition: KnowledgeCondition) => {
		switch (condition.kind) {
			case 'character': {
				const path = condition.value.toLowerCase();
				if (facts.state) {
					// At a point: Knows and Forgot are those states; Doesn't know is learned later or not recorded. An open or
					// broken state matches none, since it cannot be told.
					const at = facts.state(item, condition.value);
					const state: LearnerFilterState | null = at === 'knows' ? 'knows' : at === 'forgot' ? 'forgot' : at === 'learns-later' || at === 'not-recorded' ? 'unknown' : null;
					return state !== null && state === (condition.state ?? 'knows');
				}
				const records = item.acquisitions.filter(group => group.characters.some(ref => ref.path.toLowerCase() === path));
				const balance = records.reduce((n, group) => n + (group.change === 'learns' ? 1 : -1), 0);
				const state: LearnerFilterState = !records.length ? 'unknown' : balance === 1 ? 'knows' : 'forgot';
				return state === (condition.state ?? 'knows');
			}
			case 'event': return item.acquisitions.some(group => group.anchor.kind === 'event' && facts.path(item, group.id) === condition.value);
			case 'plotline': case 'thread': return facts.storylineItems(condition.value).has(item.id);
			case 'unassociated': return !!facts.stories && !facts.stories.issues.length && !(facts.stories.reverse.get(item.id)?.length);
		}
	};
	return filter.match === 'all' ? conditions.every(test) : conditions.some(test);
}

/**
 * Whether an item concerns a project in a project-focused presentation of a Series ledger: it references that project
 * (an anchor, its reader Scene or a storyline note), it has initial knowledge, or it references no project at all.
 * A presentation scope only; the item and its Series knowledge stay as they are.
 */
export function knowledgeConcernsProject(item: KnowledgeItem, links: readonly { projectId: string }[], projectId: string) {
	const projectIds = [...links.map(link => link.projectId), ...item.acquisitions.flatMap(group => 'projectId' in group.anchor ? [group.anchor.projectId] : []),
		...item.revelation ? [item.revelation.projectId] : []];
	return !projectIds.length || projectIds.includes(projectId) || item.acquisitions.some(group => group.anchor.kind === 'initial');
}

export interface KnowledgeFilterChoice { title: string; path: string; detail?: string; icon?: SearchDropdownIcon }
export interface KnowledgeFilterDialogOptions {
	anchor: HTMLElement; host: HTMLElement; applied: KnowledgeFilter | null;
	/** Choices per condition kind, read once per opening. */
	choices: Record<Exclude<KnowledgeConditionKind, 'unassociated'>, readonly KnowledgeFilterChoice[]>;
	total: number; count: (filter: KnowledgeFilter) => number;
	apply: (filter: KnowledgeFilter | null) => void; close: (focus: boolean) => void;
}

/**
 * The Knowledge workspace's **Filter knowledge** dialog: the narrative lens dialog's layout and classes (header,
 * Conditions card with Match all / Match any, one row per condition, Add condition, a live count, Clear and Apply
 * filter), anchored under the Filter button in the top layer, so the workspace never moves. Returns its disposer.
 */
export function openKnowledgeFilter(options: KnowledgeFilterDialogOptions): () => void {
	const { anchor, host } = options, doc = anchor.ownerDocument, view = doc.defaultView ?? window;
	let match = options.applied?.match ?? 'all', choosing = false;
	let rows: KnowledgeCondition[] = (options.applied?.conditions ?? []).map(condition => ({ ...condition }));
	const bindings: SearchDropdownBinding[] = [];
	const panel = host.createDiv({ cls: 'saga-lens-dialog saga-knowledge-filter-dialog', attr: { popover: 'manual', role: 'dialog', 'aria-label': 'Filter knowledge', tabindex: '-1' } });
	const icon = (parent: HTMLElement, name: string, cls: string) => setIcon(parent.createSpan({ cls, attr: { 'aria-hidden': 'true' } }), name);
	const head = panel.createDiv('saga-lens-head');
	icon(head, 'filter', 'saga-lens-head-icon');
	const text = head.createDiv('saga-lens-head-text');
	text.createDiv({ cls: 'saga-lens-title', text: 'Filter knowledge' });
	text.createDiv({ cls: 'saga-lens-description', text: 'Show only matching items in the Knowledge workspace.' });
	const closeButton = head.createEl('button', { cls: 'clickable-icon saga-lens-close', attr: { type: 'button', 'aria-label': 'Close', title: 'Close' } });
	setIcon(closeButton, 'x'); closeButton.addEventListener('click', () => options.close(true));
	const section = panel.createDiv('saga-lens-section'), footer = panel.createDiv('saga-lens-footer');
	const count = footer.createSpan({ cls: 'saga-lens-count', attr: { role: 'status' } });
	const clear = footer.createEl('button', { cls: 'saga-lens-clear', text: 'Clear', attr: { type: 'button' } });
	const apply = footer.createEl('button', { cls: 'mod-cta saga-lens-apply', text: 'Apply filter', attr: { type: 'button' } });

	const filter = (): KnowledgeFilter => ({ match, conditions: rows.map(row => ({ ...row })) });
	const update = () => {
		const complete = rows.every(knowledgeConditionComplete);
		count.empty(); icon(count, 'book-key', 'saga-lens-count-icon');
		const n = options.total, matches = rows.some(knowledgeConditionComplete) ? options.count(filter()) : null;
		count.createSpan({ text: matches === null ? n + (n === 1 ? ' item' : ' items') : matches + ' of ' + n + (n === 1 ? ' item matches' : ' items match') });
		apply.disabled = !rows.length || !complete;
		apply.title = !rows.length ? 'Add a condition first' : complete ? 'Apply filter' : 'Complete every condition first';
		clear.disabled = !rows.length && !options.applied;
		section.querySelectorAll('.saga-lens-condition').forEach((element, index) => element.toggleClass('is-incomplete', !knowledgeConditionComplete(rows[index]!)));
	};
	const draw = () => {
		bindings.splice(0).forEach(binding => binding.dispose());
		section.empty();
		const sectionHead = section.createDiv('saga-lens-section-head');
		const title = sectionHead.createSpan('saga-lens-section-title'); icon(title, 'filter', 'saga-lens-section-icon'); title.createSpan({ text: 'Conditions' });
		const segmented = sectionHead.createDiv({ cls: 'saga-lens-segmented', attr: { role: 'group', 'aria-label': 'Combine conditions' } });
		for (const [value, label, hint] of [['all', 'Match all', 'Items must match every condition'], ['any', 'Match any', 'Items may match any condition']] as const) {
			const button = segmented.createEl('button', { text: label, cls: match === value ? 'is-active' : '', attr: { type: 'button', title: hint, 'aria-pressed': String(match === value) } });
			button.addEventListener('click', () => { match = value; draw(); });
		}
		for (const [index, condition] of rows.entries()) {
			const kind = KNOWLEDGE_CONDITION_KINDS.find(entry => entry.kind === condition.kind)!;
			const row = section.createDiv('saga-lens-condition');
			const label = row.createSpan('saga-lens-condition-label'); icon(label, kind.icon, 'saga-lens-condition-icon'); label.createSpan({ text: kind.label });
			const control = row.createDiv('saga-lens-condition-control');
			if (condition.kind === 'unassociated') control.createSpan({ cls: 'saga-lens-description', text: 'No Plotline or Thread' });
			else {
				// The Plot picker: field, clear and chevron in one control over Saga's searchable dropdown.
				const choices = options.choices[condition.kind], chosen = choices.find(choice => choice.path === condition.value);
				const picker = control.createDiv('saga-plot-pov-values saga-lens-picker'), box = picker.createDiv('saga-plot-pov-control');
				const marker = chosen?.icon;
				if (marker && 'dot' in marker) {
					const dot = box.createSpan({ cls: 'saga-lens-picker-icon is-dot' + (marker.color ? ' has-color' : ' is-uncolored'), attr: { 'aria-hidden': 'true' } });
					if (marker.color) dot.setCssProps({ '--saga-option-icon-color': marker.color });
				}
				const input = box.createEl('input', { type: 'search', cls: 'saga-plot-control', value: chosen?.title ?? '',
					attr: { placeholder: choices.length ? 'Choose ' + kind.label.toLowerCase() : 'No ' + kind.label.toLowerCase() + ' to choose', 'aria-label': kind.label, autocomplete: 'off' } });
				input.disabled = !choices.length;
				if (condition.value) {
					const reset = box.createEl('button', { cls: 'saga-plot-icon-button saga-plot-quiet-icon', attr: { type: 'button', 'aria-label': 'Clear ' + kind.label.toLowerCase(), title: 'Clear ' + kind.label.toLowerCase() } });
					setIcon(reset, 'x'); reset.addEventListener('click', () => { condition.value = ''; draw(); });
				}
				const chevron = box.createEl('button', { cls: 'saga-plot-icon-button saga-plot-quiet-icon saga-lens-picker-open', attr: { type: 'button', 'aria-label': 'Choose ' + kind.label.toLowerCase(), title: 'Choose ' + kind.label.toLowerCase() } });
				setIcon(chevron, 'chevron-down'); chevron.disabled = !choices.length;
				const binding = bindSearchDropdown(picker, input, 'knowledge-filter-' + index, () => choices, choice => { condition.value = choice.path; draw(); }, undefined, { anchor: box }, false);
				chevron.addEventListener('click', () => { if (!input.disabled) binding(); });
				bindings.push(binding);
				if (condition.kind === 'character') {
					const select = control.createEl('select', { cls: 'dropdown saga-lens-select', attr: { 'aria-label': 'Recorded knowledge' } });
					select.createEl('option', { value: 'knows', text: 'Knows' }); select.createEl('option', { value: 'unknown', text: 'Doesn’t know' });
					select.createEl('option', { value: 'forgot', text: 'Forgot' });
					select.value = condition.state ?? 'knows';
					select.addEventListener('change', () => { condition.state = select.value as LearnerFilterState; update(); });
				}
			}
			const remove = row.createEl('button', { cls: 'clickable-icon saga-lens-remove', attr: { type: 'button', 'aria-label': 'Remove ' + kind.label + ' condition', title: 'Remove condition' } });
			setIcon(remove, 'x'); remove.addEventListener('click', () => { rows.splice(index, 1); draw(); });
		}
		if (choosing) {
			const kinds = section.createDiv({ cls: 'saga-lens-kinds', attr: { role: 'group', 'aria-label': 'Condition type' } });
			for (const option of KNOWLEDGE_CONDITION_KINDS) {
				const available = option.kind === 'unassociated' ? !rows.some(row => row.kind === 'unassociated') : options.choices[option.kind].length > 0;
				const button = kinds.createEl('button', { cls: 'saga-lens-kind', attr: { type: 'button',
					title: available ? 'Add a ' + option.label + ' condition' : option.kind === 'unassociated' ? 'Already a condition' : 'No ' + option.label.toLowerCase() + ' to choose' } });
				icon(button, option.icon, 'saga-lens-kind-icon'); button.createSpan({ text: option.label }); button.disabled = !available;
				button.addEventListener('click', () => {
					rows.push(option.kind === 'character' ? { kind: 'character', value: '', state: 'knows' } : { kind: option.kind, value: '' });
					choosing = false; draw();
				});
			}
		} else {
			const add = section.createEl('button', { cls: 'saga-lens-add', attr: { type: 'button' } });
			icon(add, 'plus', 'saga-lens-add-icon'); add.createSpan({ text: 'Add condition' });
			add.addEventListener('click', () => { choosing = true; draw(); });
		}
		update();
	};
	clear.addEventListener('click', () => { rows = []; match = 'all'; choosing = false; options.apply(null); draw(); });
	apply.addEventListener('click', () => { if (!apply.disabled) { options.apply(filter()); options.close(false); } });
	panel.addEventListener('keydown', event => {
		if (event.key !== 'Escape') return;
		event.preventDefault(); event.stopPropagation();
		if (choosing) { choosing = false; draw(); } else options.close(true);
	});
	const position = () => {
		const bounds = anchor.getBoundingClientRect(), width = Math.min(440, view.innerWidth - 16);
		const left = Math.max(8, Math.min(bounds.left - 12, view.innerWidth - width - 8)), top = Math.min(bounds.bottom + 6, view.innerHeight - 160);
		panel.setCssProps({ '--saga-lens-left': `${left}px`, '--saga-lens-top': `${top}px`, '--saga-lens-width': `${width}px`,
			'--saga-lens-max-height': `${Math.max(160, view.innerHeight - top - 8)}px`,
			'--saga-lens-arrow': `${Math.max(14, Math.min(width - 24, bounds.left + bounds.width / 2 - left))}px` });
	};
	// An outside press closes it in place; the Filter button toggles it itself.
	const outside = (event: PointerEvent) => {
		const target = event.target;
		if (isDomInstance(target, Node) && !panel.contains(target) && !anchor.contains(target)) options.close(false);
	};
	draw();
	panel.showPopover?.();
	const shown = typeof panel.showPopover === 'function';
	position();
	panel.focus({ preventScroll: true });
	doc.addEventListener('pointerdown', outside, true);
	view.addEventListener('resize', position);
	return () => {
		bindings.splice(0).forEach(binding => binding.dispose());
		doc.removeEventListener('pointerdown', outside, true);
		view.removeEventListener('resize', position);
		if (shown) panel.hidePopover();
		panel.remove();
	};
}
