import { setIcon } from 'obsidian';

/** Footer action of the search dropdown, rendered last (e.g. + New plotline). */
export interface SearchDropdownFooter { label: string; action: () => void }

/** Compact icon shown on the right of a candidate's option, with its tooltip (e.g. Mentioned in this scene). */
export interface SearchDropdownIndicator { icon: string; label: string }

/**
 * Identity marker shown before a candidate's label: a Lucide icon tinted when it has a color (e.g. a Timeline category),
 * or `dot`, a Plotline/Thread color dot (hollow without a color, like Plot's storyline dots).
 */
export type SearchDropdownIcon = { icon: string; color?: string } | { dot: true; color?: string };
/** Results listed at once; typing narrows the rest. */
const RESULT_LIMIT = 50;
export interface SearchDropdownBinding { (): void; refresh(): void; close(): void; dispose(): void; }

/**
 * The anchored search dropdown shared by the Plot panel's lore and Plotline pickers and the Add timeline event
 * dialog: a combobox input over a filtered candidate list (title or path), duplicates disambiguated by path, an
 * optional footer action last. Candidates keep the given order; an optional `indicator` adds a right-hand icon,
 * an optional `icon` a leading identity icon, an optional `detail` a muted second line (e.g. a scene's Chapter folder),
 * which also tells same-titled candidates apart instead of the path.
 * A candidate provider is read each time the list opens, so it reflects the current state rather than bind time.
 * Returns an opener with refresh/close/dispose hooks. Optional floating placement uses the owning window's
 * top layer for Maps; `{ anchor }` floats it aligned to that element (the Narrative lens pickers align it to the whole
 * Plot-style control rather than its inner field). Established callers retain the anchored list. Arrow keys focus options; Escape closes.
 * Focus opens the list, unless `openOnFocus` is false for a field something else focuses, such as the first field
 * of an Obsidian dialog: the list then waits for a click, typing or an arrow key.
 * An optional queryText reads a completion query from within a value; null leaves ordinary field keys alone and
 * suppresses the dropdown without loading candidates (used for property wikilinks).
 * An optional `more` words the line shown when the results are cut at `RESULT_LIMIT`.
 */
export function bindSearchDropdown<T extends { title: string; path: string; detail?: string; indicator?: SearchDropdownIndicator; icon?: SearchDropdownIcon }>(parent: HTMLElement,
	input: HTMLInputElement | HTMLTextAreaElement, key: string, source: readonly T[] | (() => readonly T[]), choose: (candidate: T) => void,
	footer?: SearchDropdownFooter, floating: boolean | { anchor: HTMLElement } = false, openOnFocus = true, queryText?: () => string | null,
	more?: (shown: number, total: number) => string): SearchDropdownBinding {
	const listeners: (() => void)[] = [];
	let restoringFocus = false;
	const on = (element: HTMLElement, name: string, callback: EventListener) => { element.addEventListener(name, callback); listeners.push(() => element.removeEventListener(name, callback)); };
	parent.classList.add('saga-plot-search-host');
	const results = parent.createDiv('saga-plot-lore-results');
	const resultId = 'saga-plot-lore-results-' + key.replace(/[^a-z0-9]/giu, '-');
	results.id = resultId; results.setAttribute('role', 'listbox');
	results.hidden = true;
	if (floating) results.setAttribute('popover', 'manual');
	// HTMLElement exposes hidePopover even on ordinary elements; calling it without the attribute throws.
	// A floating list is placed once, so scrolling or resizing closes it; listened for only while it is open.
	let unfollow: (() => void) | null = null;
	const follow = () => {
		if (unfollow) return;
		const document = input.ownerDocument, view = document.defaultView;
		const dismiss = () => close(), scroll = (event: Event) => { if (!results.contains(event.target as Node)) close(); };
		document.addEventListener('scroll', scroll, true); view?.addEventListener('resize', dismiss);
		unfollow = () => { document.removeEventListener('scroll', scroll, true); view?.removeEventListener('resize', dismiss); unfollow = null; };
	};
	const close = () => { unfollow?.(); if (floating) results.hidePopover?.(); results.hidden = true; input.setAttribute('aria-expanded', 'false'); };
	let candidates: readonly T[] | null = null;
	const titleCounts = new Map<string, number>();
	const titleKey = (candidate: T) => candidate.detail === undefined ? candidate.title : `${candidate.title}\u0000${candidate.detail}`;
	const load = () => {
		const loaded = typeof source === 'function' ? source() : source;
		titleCounts.clear();
		for (const candidate of loaded) titleCounts.set(titleKey(candidate), (titleCounts.get(titleKey(candidate)) ?? 0) + 1);
		return candidates = loaded;
	};
	const option = (text: string, title: string, action: () => void, cls = 'saga-plot-lore-option', indicator?: SearchDropdownIndicator,
		leading?: SearchDropdownIcon, detail?: string) => {
		const plain = !indicator && !leading && detail === undefined;
		const button = results.createEl('button', { cls, ...(plain ? { text } : {}), attr: { type: 'button', title, role: 'option' } });
		if (leading) {
			button.classList.add('has-icon');
			const icon = button.createSpan({ cls: 'saga-plot-lore-option-icon', attr: { 'aria-hidden': 'true' } });
			if ('dot' in leading) icon.classList.add('is-dot', ...(leading.color ? [] : ['is-uncolored']));
			else setIcon(icon, leading.icon);
			if (leading.color) { icon.classList.add('has-color'); icon.style.setProperty('--saga-option-icon-color', leading.color); }
		}
		if (detail !== undefined) {
			// Title above a muted detail line; the row grows to fit rather than clipping a wrapped label.
			button.classList.add('has-detail');
			const lines = button.createSpan({ cls: 'saga-plot-lore-option-text' });
			lines.createSpan({ cls: 'saga-plot-lore-option-label', text });
			lines.createSpan({ cls: 'saga-plot-lore-option-detail', text: detail });
		} else if (!plain) button.createSpan({ cls: 'saga-plot-lore-option-label', text });
		if (indicator) {
			button.classList.add('has-indicator');
			const icon = button.createSpan({ cls: 'saga-plot-lore-option-indicator', attr: { title: indicator.label, 'aria-label': indicator.label, role: 'img' } });
			setIcon(icon, indicator.icon);
		}
		button.addEventListener('mousedown', event => event.preventDefault());
		button.addEventListener('click', () => { close(); action(); });
	};
	const render = () => {
		const explicitQuery = queryText?.();
		if (explicitQuery === null) { close(); return; }
		results.empty();
		const query = (explicitQuery ?? (input.dataset.showAll === 'true' ? '' : input.value)).trim().toLocaleLowerCase();
		const matches = (candidates ?? load()).filter(candidate => !query || candidate.title.toLocaleLowerCase().includes(query)
			|| candidate.path.toLocaleLowerCase().includes(query));
		const shown = matches.slice(0, RESULT_LIMIT);
		for (const candidate of shown) {
			const duplicateTitle = (titleCounts.get(titleKey(candidate)) ?? 0) > 1;
			option(duplicateTitle ? candidate.title + ' — ' + candidate.path : candidate.title, candidate.path, () => choose(candidate),
				undefined, candidate.indicator, candidate.icon, candidate.detail);
		}
		if (more && shown.length < matches.length) results.createDiv({ cls: 'saga-plot-lore-more', text: more(shown.length, matches.length) });
		if (footer) option(`+ ${footer.label}`, footer.label, footer.action, 'saga-plot-lore-option saga-plot-lore-option-create');
		results.toggleClass('is-empty', matches.length === 0 && !footer);
		results.hidden = false; input.setAttribute('aria-expanded', 'true');
		if (floating) {
			follow();
			results.showPopover?.();
			const anchor = (floating === true ? input : floating.anchor).getBoundingClientRect(), view = input.ownerDocument.defaultView;
			const width = view?.innerWidth ?? 1000, height = view?.innerHeight ?? 800;
			results.setCssProps({ width: `${Math.min(Math.max(anchor.width, 200), width - 16)}px` });
			const box = results.getBoundingClientRect();
			results.setCssProps({ left: `${Math.max(8, Math.min(anchor.left, width - box.width - 8))}px`,
				top: `${anchor.top + anchor.height + box.height < height - 8 ? anchor.top + anchor.height : Math.max(8, anchor.top - box.height)}px` });
		}
	};
	input.setAttribute('role', 'combobox'); input.setAttribute('aria-autocomplete', 'list'); input.setAttribute('aria-expanded', 'false'); input.setAttribute('aria-controls', resultId);
	on(input, 'input', () => { input.dataset.showAll = 'false'; render(); });
	const showAll = () => { input.dataset.showAll = 'true'; candidates = null; render(); };
	if (openOnFocus) on(input, 'focus', () => { if (!restoringFocus) showAll(); });
	else on(input, 'click', () => { if (results.hidden) showAll(); });
	on(parent, 'focusout', event => {
		if (!(event as FocusEvent).relatedTarget || !parent.contains((event as FocusEvent).relatedTarget as Node)) {
			close();
		}
	});
	on(parent, 'keydown', raw => {
		const event = raw as KeyboardEvent;
		if (queryText && queryText() === null) return;
		if (queryText && event.target === input && !event.isComposing && !results.hidden && (event.key === 'Enter' || event.key === 'Tab')) {
			const first = results.querySelector<HTMLButtonElement>('button');
			if (first) { event.preventDefault(); event.stopPropagation(); first.click(); }
			return;
		}
		if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); restoringFocus = true; input.focus(); restoringFocus = false; return; }
		if (event.key !== 'ArrowDown' && event.key !== 'ArrowUp') return;
		event.preventDefault(); if (results.hidden) { load(); render(); }
		const options = Array.from(results.querySelectorAll<HTMLButtonElement>('button'));
		const index = options.indexOf(parent.ownerDocument.activeElement as HTMLButtonElement);
		const next = index < 0 ? event.key === 'ArrowDown' ? 0 : options.length - 1 : (index + (event.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length;
		options[next]?.focus();
	});
	const open = () => { input.dataset.showAll = 'true'; load(); render(); input.focus(); };
	return Object.assign(open, { close, refresh: () => { candidates = null; if (!results.hidden) { load(); render(); } },
		dispose: () => { close(); for (const remove of listeners) remove(); listeners.length = 0; results.remove(); } });
}
