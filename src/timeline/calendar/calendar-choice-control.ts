import { Menu, setIcon, setTooltip } from 'obsidian';
import { isDomInstance } from '../../shared/dom-instance';
import { chronologyExclusionText, type ChronologyCalendar } from './calendar-chronology';

/**
 * The display-calendar choice for History, Lore explorer and Maps, as on the Timeline: a small arrow joined to the
 * World time button (one segment), opening a menu only when clicked. Created only when the chronology offers
 * choices, so a Standard or single-calendar owner gets no control. The caller owns the click listener's lifetime.
 * See docs/custom-calendars.md#history-lore-explorer-and-maps.
 */
export function calendarChoiceButton(world: HTMLElement, calendar: ChronologyCalendar | null | undefined): HTMLButtonElement | null {
	if (!calendar?.options.length || !world.parentElement) return null;
	const name = calendar.options.find(option => option.key === calendar.scale)?.name ?? calendar.name;
	const button = world.parentElement.createEl('button', { cls: 'saga-calendar-choice', attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `Display calendar: ${name}` } });
	world.insertAdjacentElement('afterend', button);
	world.addClass('has-calendar-choice');
	setIcon(button, 'chevron-down');
	setTooltip(button, `World time on ${name}`);
	return button;
}

/**
 * The display-calendar choice where there is no World time button to join (Project and Series statistics): one
 * compact control naming the shown calendar and opening the same menu. Created only when the chronology offers
 * choices, so a Standard or single-calendar owner gets no control.
 */
export function calendarChoiceControl(parent: HTMLElement, calendar: ChronologyCalendar | null | undefined, choose: (key: string) => void): HTMLButtonElement | null {
	if (!calendar?.options.length) return null;
	const name = calendar.options.find(option => option.key === calendar.scale)?.name ?? calendar.name;
	const button = parent.createEl('button', { cls: 'saga-calendar-choice-control', attr: { type: 'button', 'aria-haspopup': 'menu', 'aria-label': `Display calendar: ${name}` } });
	button.createSpan({ cls: 'saga-calendar-choice-name', text: name });
	setIcon(button.createSpan({ cls: 'saga-calendar-choice-icon', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
	setTooltip(button, `World time on ${name}`);
	button.addEventListener('click', event => showCalendarChoiceMenu(event, calendar, choose));
	return button;
}

/**
 * The choice menu; choosing the shown calendar again does nothing. A keyboard activation (Enter or Space, no
 * pointer position) opens it below its button rather than at the window's corner.
 */
export function showCalendarChoiceMenu(event: MouseEvent, calendar: ChronologyCalendar, choose: (key: string) => void): void {
	const menu = new Menu();
	for (const option of calendar.options) menu.addItem(item => item.setTitle(option.name).setChecked(option.key === calendar.scale)
		.onClick(() => { if (option.key !== calendar.scale) choose(option.key); }));
	const anchor = event.currentTarget;
	if (event.detail === 0 && isDomInstance(anchor, HTMLElement)) {
		const rect = anchor.getBoundingClientRect();
		menu.showAtPosition({ x: rect.left, y: rect.bottom }, anchor.ownerDocument);
	} else menu.showAtMouseEvent(event);
}

/** A badge `n not on <calendar>` whose tooltip names the Events and reasons; nothing when none are excluded. */
export function calendarExclusionBadge(parent: HTMLElement, calendar: ChronologyCalendar | null | undefined, cls: string): HTMLElement | null {
	const text = chronologyExclusionText(calendar);
	if (!text) return null;
	const badge = parent.createSpan({ cls: `saga-calendar-excluded ${cls}`, text: text.short, attr: { 'aria-label': text.detail } });
	setTooltip(badge, text.detail);
	return badge;
}
