import { setIcon } from 'obsidian';
import type { CalendarScale } from './calendar-conversion';
import { calendarUnits, type CalendarUnits, type DateParts } from './calendar-units';

/**
 * A date range as two fields over one calendar: click the first day, then the last. Each field also takes a typed date
 * (`1200`, `Jan 1200`, `5 Jan 1200`, or the custom calendar's own form), as coarse as wanted, and may stay empty for an
 * open end. The calendar works on any definition: its title climbs to the larger division, a cell opens the smaller one,
 * and a whole month, year or period can be taken as it is. It floats below the fields, closed until it is asked for.
 */
export interface CalendarRangeOptions {
	from: readonly string[];
	to: readonly string[];
	/** The present events' span in this calendar's ticks: where an empty range opens, instead of today. */
	home?: readonly [number, number] | null;
	/** Whether any event lies in a span of ticks; those cells carry a dot. */
	marked?: (start: number, end: number) => boolean;
	change: (from: string[], to: string[]) => void;
}

type Side = 'from' | 'to';
const PAGE = 12;

export function renderCalendarRange(host: HTMLElement, scale: CalendarScale, options: CalendarRangeOptions): { dispose(): void } {
	const units = calendarUnits(scale), depth = units.names.length;
	const range: Record<Side, DateParts> = { from: units.parse(options.from), to: units.parse(options.to) };
	let side: Side = 'from', view: DateParts = [], page = 0, unfollow: (() => void) | null = null;

	const root = host.createDiv({ cls: 'saga-date-range' }), fields = root.createDiv({ cls: 'saga-date-range-fields' });
	const popup = root.createDiv({ cls: 'saga-date-calendar', attr: { popover: 'manual', role: 'group', 'aria-label': `${scale.name} calendar` } });
	popup.hidden = true;
	const iconButton = (parent: HTMLElement, icon: string, label: string, cls: string, run: () => void) => {
		const button = parent.createEl('button', { cls: `clickable-icon ${cls}`, attr: { type: 'button', 'aria-label': label, title: label } });
		setIcon(button, icon);
		button.addEventListener('click', run);
		return button;
	};
	const field = (key: Side, name: string, empty: string) => {
		const box = fields.createDiv({ cls: 'saga-date-field' });
		box.createSpan({ cls: 'saga-date-field-name', text: name, attr: { 'aria-hidden': 'true' } });
		const input = box.createEl('input', { type: 'text', attr: { 'aria-label': name, placeholder: empty, autocomplete: 'off', spellcheck: 'false' } });
		const clear = iconButton(box, 'x', `Clear ${name.toLocaleLowerCase()}`, 'saga-date-field-clear', () => { set(key, []); input.focus(); });
		input.addEventListener('click', () => open(key));
		input.addEventListener('input', () => {
			// What is typed moves the calendar along; it is taken once it is a date, or cleared.
			const typed = input.value.trim(), parts = typed ? units.read(typed) : [];
			box.toggleClass('is-invalid', !parts);
			input.title = parts ? '' : `Type a date such as ${example(units, range, options.home)}.`;
			if (!parts) return;
			range[key] = parts; clear.hidden = !parts.length; side = key;
			if (parts.length) show(parts);
			emit(); draw();
		});
		input.addEventListener('keydown', event => {
			if (event.key === 'Enter') { event.preventDefault(); sync(); close(); }
			else if (event.key === 'ArrowDown') { event.preventDefault(); open(key); popup.querySelector<HTMLElement>('.saga-date-cell.is-chosen, .saga-date-cell')?.focus(); }
		});
		// An unreadable date stays to be corrected; a readable one is rewritten as the calendar names it.
		input.addEventListener('blur', () => { if (!box.hasClass('is-invalid')) sync(); });
		return { box, input, clear };
	};
	const parts = { from: field('from', 'From', 'No start'), to: field('to', 'To', 'No end') };
	iconButton(fields, 'calendar-days', 'Open the calendar', 'saga-date-range-open', () => { if (popup.hidden) open(side); else close(); });

	const emit = () => options.change(units.tokens(range.from), units.tokens(range.to));
	const sync = () => {
		for (const key of ['from', 'to'] as const) {
			const { box, input, clear } = parts[key];
			input.value = units.label(range[key]); input.title = ''; clear.hidden = !range[key].length;
			box.removeClass('is-invalid');
			box.toggleClass('is-current', !popup.hidden && side === key);
		}
	};
	const set = (key: Side, value: DateParts) => { range[key] = value; emit(); sync(); draw(); };

	/** The first day picks From and moves on to To; a day before From starts the range again there. Never swapped. */
	const choose = (value: DateParts) => {
		const span = units.span(value), from = units.span(range.from), to = units.span(range.to);
		if (!span) return;
		if (side === 'to' && from && span[1] <= from[0]) { range.from = value; range.to = []; }
		else if (side === 'to') { range.to = value; emit(); close(); parts.to.input.focus(); return; }
		else { range.from = value; if (to && to[1] <= span[0]) range.to = []; side = 'to'; }
		emit(); sync(); draw();
	};

	const firstPage = (top: number) => Math.floor(top / PAGE) * PAGE;
	const show = (date: DateParts) => { view = date.slice(0, depth - 1); page = firstPage(date[0] ?? page); };

	const open = (key: Side) => {
		side = key;
		const other = key === 'from' ? range.to : range.from, home = options.home;
		// At this end's date, else the other end's, else the events', so a story in 1200 never starts from today.
		const near = range[key].length ? range[key] : other.length ? other : (home ? units.at(key === 'from' ? home[0] : home[1] - 1) : null) ?? (units.weeks ? today() : units.at(0)) ?? [];
		if (popup.hidden || range[key].length) show(near);
		popup.hidden = false;
		draw(); follow(); popup.showPopover?.(); place(); sync();
	};
	const close = () => { unfollow?.(); if (popup.hidden) return; popup.hidePopover?.(); popup.hidden = true; sync(); };
	const place = () => {
		const win = host.ownerDocument.defaultView, at = fields.getBoundingClientRect(), box = popup.getBoundingClientRect();
		const width = win?.innerWidth ?? 1000, height = win?.innerHeight ?? 800;
		popup.setCssProps({ left: `${Math.max(8, Math.min(at.left, width - box.width - 8))}px`,
			top: `${at.bottom + 4 + box.height < height - 8 ? at.bottom + 4 : Math.max(8, at.top - box.height - 4)}px` });
	};
	const follow = () => {
		if (unfollow) return;
		const doc = host.ownerDocument, win = doc.defaultView;
		const outside = (event: Event) => { if (!root.contains(event.target as Node)) close(); }, away = (event: Event) => { if (!popup.contains(event.target as Node)) close(); };
		doc.addEventListener('pointerdown', outside, true); doc.addEventListener('scroll', away, true); win?.addEventListener('resize', close);
		unfollow = () => { doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('scroll', away, true); win?.removeEventListener('resize', close); unfollow = null; };
	};

	/** The unit before or after the shown one, across its parents; the top division pages. */
	const step = (by: 1 | -1) => {
		if (!view.length) { page += by * PAGE; draw(); return; }
		const span = units.span(view), next = span && units.at(by > 0 ? span[1] : span[0] - 1);
		if (next) { show(next.slice(0, view.length)); draw(); }
	};

	const draw = () => {
		if (popup.hidden) return;
		popup.empty();
		const level = view.length, name = units.names[level]!, title = level ? units.label(view) : `${name}s`;
		const head = popup.createDiv({ cls: 'saga-date-calendar-head' });
		iconButton(head, 'chevron-left', `Previous ${level ? units.names[level - 1]!.toLocaleLowerCase() : `${PAGE} ${name.toLocaleLowerCase()}s`}`, 'saga-date-step', () => step(-1));
		const up = head.createEl('button', { cls: 'saga-date-title', text: title, attr: { type: 'button', ...level ? { title: `Choose another ${units.names[level - 1]!.toLocaleLowerCase()}` } : {} } });
		up.disabled = !level;
		up.addEventListener('click', () => { show(view.slice(0, -1)); draw(); popup.querySelector<HTMLElement>('.saga-date-title')?.focus(); });
		iconButton(head, 'chevron-right', `Next ${level ? units.names[level - 1]!.toLocaleLowerCase() : `${PAGE} ${name.toLocaleLowerCase()}s`}`, 'saga-date-step', () => step(1));

		const cells = level ? units.children(view) : Array.from({ length: PAGE }, (_, index) => page + index)
			.filter(value => value >= units.top.min && value <= units.top.max && !(units.top.skipZero && value === 0)).map(value => ({ value, label: String(value) }));
		const days = level === depth - 1, weeks = days && units.weeks, short = cells.every(cell => cell.label.length <= 3);
		const grid = popup.createDiv({ cls: `saga-date-grid${days && short ? ' is-days' : ''}`, attr: { role: 'group', 'aria-label': title } });
		const columns = days && short ? 7 : cells.some(cell => cell.label.length > 9) ? 2 : level ? 3 : 4;
		grid.setCssProps({ '--saga-date-columns': String(columns) });
		if (weeks) {
			for (const weekday of ['Mo', 'Tu', 'We', 'Th', 'Fr', 'Sa', 'Su']) grid.createSpan({ cls: 'saga-date-weekday', text: weekday, attr: { 'aria-hidden': 'true' } });
			// Day 0 (1 Jan 1970) was a Thursday.
			const first = Math.floor(units.span(view)![0] / 1440), blanks = ((first + 3) % 7 + 7) % 7;
			for (let index = 0; index < blanks; index++) grid.createSpan({ attr: { 'aria-hidden': 'true' } });
		}
		const from = units.span(range.from), to = units.span(range.to);
		for (const { value, label } of cells) {
			const date = [...view, value], span = units.span(date);
			if (!span) continue;
			const holds = (end: readonly [number, number] | null) => !!end && span[0] < end[1] && span[1] > end[0];
			const chosen = [range.from, range.to].some(end => end.length && date.every((part, index) => end[index] === part));
			const inside = (from || to) && span[1] > (from?.[0] ?? -Infinity) && span[0] < (to?.[1] ?? (side === 'to' ? from![1] : Infinity));
			const cell = grid.createEl('button', { cls: `saga-date-cell${inside ? ' is-inside' : ''}${chosen && (holds(from) || holds(to)) ? ' is-chosen' : ''}${options.marked?.(span[0], span[1]) ? ' is-marked' : ''}`,
				text: label, attr: { type: 'button', 'aria-label': units.label(date), 'aria-pressed': String(chosen) } });
			cell.addEventListener('click', () => {
				if (days) { choose(date); return; }
				show(date); draw(); popup.querySelector<HTMLElement>('.saga-date-cell')?.focus();
			});
		}
		grid.addEventListener('keydown', event => {
			const by = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -columns, ArrowDown: columns }[event.key];
			const all = Array.from(grid.querySelectorAll<HTMLElement>('.saga-date-cell')), at = all.indexOf(event.target as HTMLElement);
			if (by === undefined || at < 0) return;
			event.preventDefault();
			all[Math.max(0, Math.min(all.length - 1, at + by))]?.focus();
		});
		const foot = popup.createDiv({ cls: 'saga-date-calendar-foot' });
		foot.createSpan({ cls: 'saga-date-hint', text: side === 'from' ? 'Choose the start' : 'Choose the end' });
		if (level) {
			const whole = foot.createEl('button', { cls: 'saga-date-whole', text: `All of ${title}`, attr: { type: 'button' } });
			whole.addEventListener('click', () => choose(view));
		}
		place();
	};
	root.addEventListener('keydown', event => {
		if (event.key !== 'Escape' || popup.hidden) return;
		event.preventDefault(); event.stopPropagation();
		close(); parts[side].input.focus();
	});
	sync();
	return { dispose: () => { close(); root.remove(); } };
}

function today(): DateParts { const now = new Date(); return [now.getFullYear(), now.getMonth() + 1, now.getDate()]; }

/** A date in the calendar's own form, for the hint on an unreadable one. */
function example(units: CalendarUnits, range: Record<Side, DateParts>, home: readonly [number, number] | null | undefined): string {
	const parts = (range.from.length ? range.from : range.to.length ? range.to : home ? units.at(home[0]) : units.weeks ? today() : units.at(0)) ?? [];
	return units.label(parts) || units.names.join(' ');
}
