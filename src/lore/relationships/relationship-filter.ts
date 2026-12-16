import { setIcon } from 'obsidian';
import { isDomInstance } from '../../shared/dom-instance';
import { LORE_SCOPE_LABELS, type LoreScopeClass } from '../explorer/lore-explorer';
import type { RelationshipRole, RelationshipType } from './relationship-model';

/**
 * What an exploration follows and shows. `null` is everything. Relationship types decide which connections are
 * followed (and drawn); Lore types and applicability decide which notes are shown. The focus note is always shown.
 */
export interface RelationshipFilter {
	types: string[] | null; loreTypes: string[] | null; scopes: LoreScopeClass[] | null;
	/** Series members only: member books (project IDs) a note must apply to, as `loreAppliesToBook`; Series-wide notes apply to all. */
	books?: string[] | null;
	/** Former relationships (Ended at the point): hidden by default, or shown muted. Session state, never saved in a map. */
	former?: boolean;
}
/** Applicability classes offered in a project, in Lore explorer's order. */
export const RELATIONSHIP_SCOPES: readonly LoreScopeClass[] = ['applies', 'unclassified', 'other', 'correction'];
const same = (a: readonly string[] | null, b: readonly string[] | null) => a === b || !!a && !!b && a.length === b.length && a.every(item => b.includes(item));
/** How many of the filter's sections differ from the defaults, for the Filter button's applied state. */
export function filterChanges(filter: RelationshipFilter, defaults: RelationshipFilter): number {
	return Number(!same(filter.types, defaults.types)) + Number(!same(filter.loreTypes, defaults.loreTypes)) + Number(!same(filter.scopes, defaults.scopes))
		+ Number(!same(filter.books ?? null, defaults.books ?? null)) + Number(!!filter.former !== !!defaults.former);
}

export interface RelationshipFilterOptions {
	anchor: HTMLElement; host: HTMLElement;
	applied: RelationshipFilter; defaults: RelationshipFilter;
	types: readonly { type: RelationshipType; count: number }[];
	/** The owner's Lore types; `''` is Unclassified. */
	loreTypes: readonly string[];
	/** Applicability classes, or null when the owner has no book applicability to filter. */
	scopes: readonly LoreScopeClass[] | null;
	/** The Series' member books in Series order, or null outside a Series. */
	books: readonly { id: string; name: string }[] | null;
	hidden: readonly { key: string; title: string }[];
	/** The hidden section's heading: notes hidden from an exploration, or relationships hidden in a map. */
	hiddenTitle?: string;
	/** The filter's description under the dialog title. */
	description?: string;
	unhide: (key: string | null) => void;
	/** Notes the draft would show. */
	count: (filter: RelationshipFilter) => number;
	apply: (filter: RelationshipFilter) => void; close: (focus: boolean) => void;
}
const FAMILY: readonly RelationshipRole[] = ['parentage', 'partnership'];

/**
 * **Filter relationships**: the narrative lens dialog's layout and classes (header, one card per section, a live count,
 * Clear and Apply filter), anchored under the Filter button in the top layer so the workspace never moves. Relationship
 * types double as the legend, with shortcuts for family (Parentage and Partnership roles) and hierarchy. Returns its
 * disposer.
 */
export function openRelationshipFilter(options: RelationshipFilterOptions): () => void {
	const { anchor, host } = options, doc = anchor.ownerDocument, view = doc.defaultView ?? window;
	const draft: RelationshipFilter = { types: options.applied.types && [...options.applied.types], loreTypes: options.applied.loreTypes && [...options.applied.loreTypes],
		scopes: options.applied.scopes && [...options.applied.scopes], books: options.applied.books ? [...options.applied.books] : null, former: !!options.applied.former };
	const panel = host.createDiv({ cls: 'saga-lens-dialog saga-relationship-filter-dialog', attr: { popover: 'manual', role: 'dialog', 'aria-label': 'Filter relationships', tabindex: '-1' } });
	const icon = (parent: HTMLElement, name: string, cls: string) => setIcon(parent.createSpan({ cls, attr: { 'aria-hidden': 'true' } }), name);
	const head = panel.createDiv('saga-lens-head');
	icon(head, 'filter', 'saga-lens-head-icon');
	const text = head.createDiv('saga-lens-head-text');
	text.createDiv({ cls: 'saga-lens-title', text: 'Filter relationships' });
	text.createDiv({ cls: 'saga-lens-description', text: options.description ?? 'Choose which connections the layers follow and which notes they show. The centre note always shows.' });
	const closeButton = head.createEl('button', { cls: 'clickable-icon saga-lens-close', attr: { type: 'button', 'aria-label': 'Close', title: 'Close' } });
	setIcon(closeButton, 'x'); closeButton.addEventListener('click', () => options.close(true));
	const body = panel.createDiv('saga-relationship-filter-body'), footer = panel.createDiv('saga-lens-footer');
	const count = footer.createSpan({ cls: 'saga-lens-count', attr: { role: 'status' } });
	const clear = footer.createEl('button', { cls: 'saga-lens-clear', text: 'Clear', attr: { type: 'button', title: 'Back to the default filter' } });
	const apply = footer.createEl('button', { cls: 'mod-cta saga-lens-apply', text: 'Apply filter', attr: { type: 'button' } });
	const update = () => {
		count.empty(); icon(count, 'waypoints', 'saga-lens-count-icon');
		const n = options.count(draft);
		count.createSpan({ text: n + (n === 1 ? ' note shown' : ' notes shown') });
		const empty = [draft.types, draft.loreTypes, draft.scopes, draft.books ?? null].some(values => !!values && !values.length);
		apply.disabled = empty; apply.title = empty ? 'Choose at least one item in each section' : 'Apply filter';
	};
	/** One checklist card. `values` null means every item is chosen. */
	const section = (title: string, iconName: string, items: readonly { value: string; label: string; detail?: string; color?: string; dot?: boolean }[],
		get: () => string[] | null, set: (values: string[] | null) => void, shortcuts: readonly { label: string; values: string[] | null; hint: string }[] = []) => {
		const card = body.createDiv('saga-lens-section');
		const sectionHead = card.createDiv('saga-lens-section-head');
		const heading = sectionHead.createSpan('saga-lens-section-title'); icon(heading, iconName, 'saga-lens-section-icon'); heading.createSpan({ text: title });
		const segmented = sectionHead.createDiv({ cls: 'saga-lens-segmented', attr: { role: 'group', 'aria-label': title + ' shortcuts' } });
		const all = [{ label: 'All', values: null, hint: 'Every ' + title.toLowerCase() }, ...shortcuts];
		const buttons = all.map(shortcut => {
			const button = segmented.createEl('button', { text: shortcut.label, attr: { type: 'button', title: shortcut.hint } });
			button.addEventListener('click', () => { set(shortcut.values && [...shortcut.values]); sync(); });
			return { button, shortcut };
		});
		const list = card.createDiv('saga-relationship-filter-list');
		const boxes = items.map(item => {
			const row = list.createEl('label', { cls: 'saga-relationship-filter-row' });
			const box = row.createEl('input', { type: 'checkbox' });
			if (item.dot) {
				const dot = row.createSpan({ cls: 'saga-relationship-dot' + (item.color ? '' : ' is-uncolored'), attr: { 'aria-hidden': 'true' } });
				if (item.color) dot.setCssProps({ '--saga-relationship-color': item.color });
			}
			row.createSpan({ cls: 'saga-relationship-filter-label', text: item.label });
			if (item.detail) row.createSpan({ cls: 'saga-relationship-filter-detail', text: item.detail });
			box.addEventListener('change', () => {
				const current = get() ?? items.map(entry => entry.value);
				const next = box.checked ? [...new Set([...current, item.value])] : current.filter(value => value !== item.value);
				set(next.length === items.length ? null : next); sync();
			});
			return { box, item };
		});
		const sync = () => {
			const values = get();
			for (const { box, item } of boxes) box.checked = !values || values.includes(item.value);
			for (const { button, shortcut } of buttons) {
				const active = same(values, shortcut.values);
				button.toggleClass('is-active', active); button.setAttribute('aria-pressed', String(active));
			}
			update();
		};
		sync();
	};
	const typeValues = (roles: readonly RelationshipRole[]) => options.types.filter(entry => roles.includes(entry.type.role)).map(entry => entry.type.id);
	section('Relationship types', 'waypoints', options.types.map(({ type, count }) => ({
		value: type.id, label: type.label + (type.reverseLabel ? ' / ' + type.reverseLabel : ''), detail: String(count), color: type.color, dot: true,
	})), () => draft.types, values => { draft.types = values; }, [
		...typeValues(FAMILY).length ? [{ label: 'Family', values: typeValues(FAMILY), hint: 'Parentage and Partnership roles' }] : [],
		...typeValues(['hierarchy']).length ? [{ label: 'Hierarchy', values: typeValues(['hierarchy']), hint: 'The Hierarchy role' }] : [],
	]);
	section('Lore types', 'shapes', options.loreTypes.map(value => ({ value, label: value || 'Unclassified' })), () => draft.loreTypes, values => { draft.loreTypes = values; });
	if (options.scopes) section('Applicability', 'book-open', options.scopes.map(value => ({ value, label: LORE_SCOPE_LABELS[value] })),
		() => draft.scopes, values => { draft.scopes = values as LoreScopeClass[] | null; },
		options.defaults.scopes ? [{ label: 'This book', values: [...options.defaults.scopes], hint: 'Notes that apply to this book' }] : []);
	if (options.books?.length) section('Books', 'library', options.books.map(book => ({ value: book.id, label: book.name, detail: '' })),
		() => draft.books ?? null, values => { draft.books = values; });
	{
		// Former relationships: one choice, as the lens dialog's segmented control; hidden by default (owner decision D5).
		const card = body.createDiv('saga-lens-section');
		const sectionHead = card.createDiv('saga-lens-section-head');
		const heading = sectionHead.createSpan('saga-lens-section-title'); icon(heading, 'history', 'saga-lens-section-icon'); heading.createSpan({ text: 'Former relationships' });
		const segmented = sectionHead.createDiv({ cls: 'saga-lens-segmented', attr: { role: 'group', 'aria-label': 'Former relationships' } });
		const choices = [{ label: 'Hide', value: false, hint: 'Relationships ended at this point are not shown' }, { label: 'Show muted', value: true, hint: 'Relationships ended at this point are drawn muted' }];
		const buttons = choices.map(choice => {
			const button = segmented.createEl('button', { text: choice.label, attr: { type: 'button', title: choice.hint } });
			button.addEventListener('click', () => { draft.former = choice.value; sync(); });
			return { button, choice };
		});
		const sync = () => { for (const { button, choice } of buttons) { const active = !!draft.former === choice.value; button.toggleClass('is-active', active); button.setAttribute('aria-pressed', String(active)); } update(); };
		sync();
	}
	if (options.hidden.length) {
		const card = body.createDiv('saga-lens-section');
		const sectionHead = card.createDiv('saga-lens-section-head');
		const heading = sectionHead.createSpan('saga-lens-section-title'); icon(heading, 'eye-off', 'saga-lens-section-icon'); heading.createSpan({ text: options.hiddenTitle ?? 'Hidden from view' });
		const showAll = sectionHead.createEl('button', { cls: 'saga-lens-clear', text: 'Show all', attr: { type: 'button' } });
		showAll.addEventListener('click', () => { options.unhide(null); card.remove(); update(); });
		for (const note of options.hidden) {
			const row = card.createDiv('saga-relationship-filter-row');
			row.createSpan({ cls: 'saga-relationship-filter-label', text: note.title });
			const show = row.createEl('button', { cls: 'saga-lens-clear', text: 'Show', attr: { type: 'button', 'aria-label': 'Show ' + note.title } });
			show.addEventListener('click', () => { options.unhide(note.key); row.remove(); update(); });
		}
	}
	clear.addEventListener('click', () => { options.apply({ ...options.defaults }); options.close(true); });
	apply.addEventListener('click', () => { if (!apply.disabled) { options.apply(draft); options.close(false); } });
	panel.addEventListener('keydown', event => {
		if (event.key !== 'Escape') return;
		event.preventDefault(); event.stopPropagation(); options.close(true);
	});
	const position = () => {
		const bounds = anchor.getBoundingClientRect(), width = Math.min(440, view.innerWidth - 16);
		const left = Math.max(8, Math.min(bounds.left - 12, view.innerWidth - width - 8)), top = Math.min(bounds.bottom + 6, view.innerHeight - 160);
		panel.setCssProps({ '--saga-lens-left': `${left}px`, '--saga-lens-top': `${top}px`, '--saga-lens-width': `${width}px`,
			'--saga-lens-max-height': `${Math.max(160, view.innerHeight - top - 8)}px`,
			'--saga-lens-arrow': `${Math.max(14, Math.min(width - 24, bounds.left + bounds.width / 2 - left))}px` });
	};
	const outside = (event: PointerEvent) => {
		const target = event.target;
		if (isDomInstance(target, Node) && !panel.contains(target) && !anchor.contains(target)) options.close(false);
	};
	update();
	panel.showPopover?.();
	const shown = typeof panel.showPopover === 'function';
	position();
	panel.focus({ preventScroll: true });
	doc.addEventListener('pointerdown', outside, true);
	view.addEventListener('resize', position);
	return () => {
		doc.removeEventListener('pointerdown', outside, true);
		view.removeEventListener('resize', position);
		if (shown) panel.hidePopover();
		panel.remove();
	};
}
