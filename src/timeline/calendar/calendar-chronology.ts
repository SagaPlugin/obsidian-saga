import { orderedSeriesProjects } from '../../core/projects';
import {
	formatTimelineDate, parseTimelineDate, parseTimelineTime, timelineRangeLabel, timelineStandardDate, TIMELINE_RANGE_REPAIR,
	type TimelineCalendarPlacement, type TimelineCalendarPlacer, type TimelineWorldDate,
} from '../timeline-view-model';
import { CALENDAR_EVENT_PROPERTIES, calendarRefKey, type CalendarRef, type CompiledCalendar } from './calendar-model';
import { formatCalendarDate, parseCalendarDateTokens, parseCalendarTime } from './calendar-arithmetic';
import { UNREADABLE_TIMELINE_DATE, type TimelineDateReading, type TimelineDateSource } from '../timeline-date-range';
import { convertCalendarSpan, customCalendarScale, ratDiv, ratEq, ratInt, ratSub, STANDARD_GREGORIAN_SCALE, type CalendarScale } from './calendar-conversion';
import { calendarDefinitionIndex, ownerCalendarConversions, resolveCalendarAuthoring, type CalendarSettingsState } from './calendar-settings';
import { eventCalendarState, type EventCalendarState } from './calendar-event-facts';

/**
 * One World view's display calendar: which calendars its Events use, the selected calendar, and a placer that puts
 * each Event on it through the owner's conversions (or leaves it off with the reason). Pure and per derivation:
 * built from settings and the Events' frontmatter the view already has, no vault access, nothing stored. The
 * Timeline model keeps its existing shapes; only Events read through this context carry `date.calendar`.
 * See docs/custom-calendars.md#timeline-and-event-details.
 */

export interface TimelineCalendarOwner { kind: 'project' | 'series'; id: string; }

export interface TimelineCalendarOption {
	key: string;
	name: string;
	/** Dated Events in this calendar. */
	count: number;
}

export interface TimelineCalendarView {
	placer: TimelineCalendarPlacer;
	selected: CalendarScale;
	/** The display-calendar choices; empty (dropdown hidden) unless the Events span calendars a valid conversion connects. */
	options: readonly TimelineCalendarOption[];
	/** Everything about the choice that can change rendering, for the view's re-render signature. */
	signature: string;
	/** Reads a stated date of any calendar on the selected one, by the same conversions as the Events (filter ranges). */
	dates: TimelineDateSource;
}

type Frontmatter = Record<string, unknown> | null | undefined;
const MARKERS: readonly string[] = Object.values(CALENDAR_EVENT_PROPERTIES);

function property(frontmatter: Frontmatter, name: string): unknown {
	if (!frontmatter) return undefined;
	if (name in frontmatter) return frontmatter[name];
	const wanted = name.toLocaleLowerCase();
	const key = Object.keys(frontmatter).find(candidate => candidate.trim().toLocaleLowerCase() === wanted);
	return key === undefined ? undefined : frontmatter[key];
}

const displayText = (value: unknown): string => value instanceof Date ? value.toISOString().slice(0, 10)
	: typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

/**
 * Whether a view needs the calendar context at all: its owner (or a member) has calendar settings or conversions,
 * or an Event carries custom date markers. Otherwise the Standard reading runs unchanged with no extra work.
 */
export function timelineCalendarsRelevant(state: CalendarSettingsState, owner: TimelineCalendarOwner, frontmatters: readonly Frontmatter[]): boolean {
	const project = owner.kind === 'project' ? state.projects.find(record => record.id === owner.id) : undefined;
	const seriesId = owner.kind === 'series' ? owner.id : project?.seriesId ?? null;
	const series = seriesId ? state.series.find(record => record.id === seriesId) : undefined;
	const members = seriesId ? state.projects.filter(record => record.seriesId === seriesId) : project ? [project] : [];
	if (series && (series.calendarConfiguration !== undefined || series.calendarConversions !== undefined)) return true;
	if (members.some(record => record.calendarConfiguration !== undefined || record.calendarConversions !== undefined)) return true;
	return frontmatters.some(frontmatter => !!frontmatter && MARKERS.some(key => key in frontmatter));
}

/** The calendars new Events of the owner use, in priority order (the default display calendar comes first). */
function authoringKeys(state: CalendarSettingsState, owner: TimelineCalendarOwner): string[] {
	const keyOf = (projectId: string): string | null => {
		const authoring = resolveCalendarAuthoring(state, projectId);
		return authoring.status === 'custom' ? calendarRefKey(authoring.calendar.ref) : authoring.status === 'standard' ? STANDARD_GREGORIAN_SCALE.key : null;
	};
	if (owner.kind === 'project') return [keyOf(owner.id)].filter((key): key is string => key !== null);
	const members = orderedSeriesProjects([...state.projects], owner.id);
	// The shared calendar when members use it, then each member's own in Series order.
	const shared = members.filter(member => member.useSeriesCalendar === true).map(member => keyOf(member.id));
	return [...shared, ...members.map(member => keyOf(member.id))].filter((key): key is string => key !== null);
}

/**
 * Builds the display calendar for one World view. `choice` is the view's remembered selection (a scale key); it
 * wins while the Events still use that calendar. Otherwise the default is the calendar the owner uses for new
 * Events when its Events use it, else the calendar most of them use (then Standard first, then by name).
 */
export function timelineCalendarView(state: CalendarSettingsState, owner: TimelineCalendarOwner, frontmatters: readonly Frontmatter[],
	choice: string | null = null): TimelineCalendarView {
	const index = calendarDefinitionIndex(state);
	const states = new Map<object, EventCalendarState>();
	const stateOf = (frontmatter: Frontmatter): EventCalendarState => {
		if (!frontmatter) return { kind: 'standard' };
		let found = states.get(frontmatter);
		if (!found) { found = eventCalendarState(frontmatter, index); states.set(frontmatter, found); }
		return found;
	};
	const used = new Map<string, number>(), extra = new Map<string, CompiledCalendar>();
	for (const frontmatter of frontmatters) {
		const read = stateOf(frontmatter);
		let key: string | null = null;
		if (read.kind === 'standard') key = parseTimelineDate(property(frontmatter, 'Date')) ? STANDARD_GREGORIAN_SCALE.key : null;
		else if (read.kind === 'custom' && read.interval) { key = calendarRefKey(read.calendar.ref); extra.set(key, read.calendar); }
		if (key) used.set(key, (used.get(key) ?? 0) + 1);
	}
	const { scales, conversions } = ownerCalendarConversions(state, owner, [...extra.values()]);
	const byKey = new Map(scales.map(scale => [scale.key, scale] as const));
	const usedKeys = [...used.keys()].filter(key => byKey.has(key));
	const connected = (a: string, b: string) => conversions.transform(byKey.get(a)!.ref, byKey.get(b)!.ref).ok;
	const applicable = usedKeys.some((a, i) => usedKeys.slice(i + 1).some(b => connected(a, b)));

	const named = new Map<string, number>();
	for (const key of usedKeys) { const id = byKey.get(key)!.ref.id; named.set(id, (named.get(id) ?? 0) + 1); }
	const nameOf = (scale: CalendarScale) => (named.get(scale.ref.id) ?? 0) > 1 ? `${scale.name} (revision ${scale.ref.revision})` : scale.name;
	const ranked = usedKeys.map(key => ({ key, name: nameOf(byKey.get(key)!), count: used.get(key)! }))
		.sort((a, b) => Number(b.key === STANDARD_GREGORIAN_SCALE.key) - Number(a.key === STANDARD_GREGORIAN_SCALE.key)
			|| a.name.localeCompare(b.name) || a.key.localeCompare(b.key));
	const preferred = authoringKeys(state, owner);
	const fallback = preferred.find(key => used.has(key) && byKey.has(key))
		?? [...ranked].sort((a, b) => b.count - a.count)[0]?.key
		?? preferred.find(key => byKey.has(key)) ?? STANDARD_GREGORIAN_SCALE.key;
	const selectedKey = choice && used.has(choice) && byKey.has(choice) ? choice : fallback;
	const selected = byKey.get(selectedKey) ?? STANDARD_GREGORIAN_SCALE;
	const options = applicable ? ranked : [];

	const place = (sourceRef: CalendarRef, sourceKey: string, startTicks: number, endTicks: number,
		facts: { full: boolean; fraction: number | null; timeKind?: 'exact' | 'phase'; dateText: string; timeText: string; label: string; original: string; key: string;
			/** A duration: its stated ends' labels and where its start's own period ends (source ticks). */
			period?: { from: string; to: string; startEndTicks: number; endText: string } }): TimelineCalendarPlacement => {
		let start: number, end: number, label: string, atomic: boolean, startEnd: number | null = null;
		const ending = facts.period ? { endText: facts.period.endText } : {};
		if (sourceKey === selected.key) {
			start = startTicks / selected.ticksPerBase; end = endTicks / selected.ticksPerBase; label = facts.label; atomic = facts.full;
			if (facts.period) startEnd = facts.period.startEndTicks / selected.ticksPerBase;
		} else {
			const transform = conversions.transform(sourceRef, selected.ref);
			if (!transform.ok) return { kind: 'excluded', dateText: facts.dateText, timeText: facts.timeText, reason: transform.message, ...ending };
			const converted = convertCalendarSpan(transform.transform, selected, startTicks, endTicks);
			if (!converted.ok) return { kind: 'excluded', dateText: facts.dateText, timeText: facts.timeText, reason: converted.message, ...ending };
			const base = ratInt(selected.ticksPerBase), first = ratDiv(converted.startTicks, base), last = ratDiv(converted.endTicks, base);
			// One whole unit of the selected calendar, exactly: Time keeps its place inside it. Anything else is a span.
			atomic = first.d === 1n && ratEq(ratSub(last, first), ratInt(1));
			start = converted.start; end = converted.end; label = converted.description.label;
			if (facts.period) {
				// Inside the converted whole span, so it converts too.
				const opening = convertCalendarSpan(transform.transform, selected, startTicks, facts.period.startEndTicks);
				startEnd = opening.ok ? opening.end : end;
			}
		}
		// A duration stays a duration on any calendar: a span whose Time never positions it.
		if (facts.period) {
			const date: TimelineWorldDate = { year: 0, month: null, day: null, precision: 'period', start, end,
				calendar: { label, original: facts.original, key: facts.key }, period: { from: facts.period.from, to: facts.period.to, startEnd: startEnd ?? end } };
			return { kind: 'placed', date, dateText: facts.dateText, timeText: facts.timeText, dayPart: null, ...ending };
		}
		const day = atomic && facts.full;
		const date: TimelineWorldDate = { year: 0, month: null, day: null, precision: atomic ? 'day' : 'year', start, end,
			calendar: { label, original: facts.original, key: facts.key } };
		return { kind: 'placed', date, dateText: facts.dateText, timeText: facts.timeText,
			dayPart: day ? facts.fraction : null, ...day && facts.fraction !== null && facts.timeKind ? { timeKind: facts.timeKind } : {} };
	};

	const placer: TimelineCalendarPlacer = {
		place(frontmatter) {
			const read = stateOf(frontmatter);
			const rawTime = property(frontmatter, 'Time');
			if (read.kind === 'standard') {
				if (selected.key === STANDARD_GREGORIAN_SCALE.key) return { kind: 'native' };
				const rawDate = property(frontmatter, 'Date'), standard = timelineStandardDate(frontmatter), date = standard.date;
				// Undated, unreadable or a range needing repair: the Standard reading discloses it unchanged.
				if (!date) return { kind: 'native' };
				const time = parseTimelineTime(rawTime), stated = formatTimelineDate(date);
				if (date.period) return place(STANDARD_GREGORIAN_SCALE.ref, STANDARD_GREGORIAN_SCALE.key, date.start * 1440, date.end * 1440, {
					full: false, fraction: null, dateText: standard.dateText, timeText: time.text, label: stated, original: `${stated} · ${STANDARD_GREGORIAN_SCALE.name}`,
					key: `standard:period:${date.start}:${date.end}`,
					period: { from: date.period.from, to: date.period.to, startEndTicks: date.period.startEnd * 1440, endText: standard.endText ?? '' } });
				return place(STANDARD_GREGORIAN_SCALE.ref, STANDARD_GREGORIAN_SCALE.key, date.start * 1440, date.end * 1440, {
					full: date.precision === 'day', fraction: date.precision === 'day' ? time.dayPart : null,
					dateText: displayText(rawDate), timeText: time.text, label: stated, original: `${stated} · ${STANDARD_GREGORIAN_SCALE.name}`,
					key: `standard:${date.precision}:${date.start}:${date.end}` });
			}
			const timeText = typeof rawTime === 'string' ? rawTime.trim() : typeof rawTime === 'number' && Number.isFinite(rawTime) ? String(rawTime) : '';
			if (read.kind === 'invalid') return { kind: 'unplaced', dateText: 'Calendar date needs repair', timeText };
			const calendar = read.calendar, time = parseCalendarTime(calendar, rawTime);
			const shownTime = time.kind === 'phase' ? calendar.phases[time.phase]!.name : time.text;
			// A duration whose stated end can't form a range with its start is unplaced for repair, never swapped or clamped.
			if (read.rangeIssue) return { kind: 'unplaced', dateText: TIMELINE_RANGE_REPAIR, timeText: shownTime, endText: read.endLabel ?? '' };
			if (!read.interval) return { kind: 'unplaced', dateText: '', timeText: shownTime };
			if (read.end) {
				const range = timelineRangeLabel(read.label, read.endLabel ?? '');
				return place(calendar.ref, calendarRefKey(calendar.ref), read.interval.startTicks, read.end.endTicks, {
					full: false, fraction: null, dateText: range, timeText: shownTime, label: range, original: `${range} · ${calendar.name}`,
					key: `${read.interval.key}~${read.end.key}`,
					period: { from: read.label, to: read.endLabel ?? '', startEndTicks: read.interval.endTicks, endText: read.endLabel ?? '' } });
			}
			const full = read.interval.precision === calendar.levels.length;
			const fraction = full && (time.kind === 'clock' || time.kind === 'phase') ? time.fraction : null;
			return place(calendar.ref, calendarRefKey(calendar.ref), read.interval.startTicks, read.interval.endTicks, {
				full, fraction, timeKind: time.kind === 'clock' ? 'exact' : time.kind === 'phase' ? 'phase' : undefined,
				dateText: read.label, timeText: shownTime, label: read.label, original: `${read.label} · ${calendar.name}`, key: read.interval.key });
		},
	};
	const dates: TimelineDateSource = {
		current: selected.calendar ? selected.ref : null,
		scale(ref) {
			if (!ref) return STANDARD_GREGORIAN_SCALE;
			const found = index.resolve(ref);
			return found.ok ? customCalendarScale(found.entry.calendar) : null;
		},
		read(ref, tokens): TimelineDateReading {
			const unread = (message: string): TimelineDateReading => ({ label: '', own: null, span: null, message });
			let own: readonly [number, number], label: string, source: CalendarScale, joined = conversions;
			if (!ref) {
				const date = tokens.length === 1 ? parseTimelineDate(tokens[0]) : null;
				if (!date) return unread(UNREADABLE_TIMELINE_DATE);
				own = [date.start * 1440, date.end * 1440]; label = formatTimelineDate(date); source = STANDARD_GREGORIAN_SCALE;
			} else {
				const found = index.resolve(ref);
				if (!found.ok) return unread(found.message);
				const { calendar } = found.entry, parsed = parseCalendarDateTokens(calendar, tokens);
				if (!parsed.ok || !parsed.interval) return unread(UNREADABLE_TIMELINE_DATE);
				own = [parsed.interval.startTicks, parsed.interval.endTicks]; label = formatCalendarDate(calendar, parsed.interval.parts); source = customCalendarScale(calendar);
				// A calendar no Event here uses any more still converts, if the owner joins it to the shown one.
				if (!byKey.has(source.key)) joined = ownerCalendarConversions(state, owner, [...extra.values(), calendar]).conversions;
			}
			if (source.key === selected.key) return { label, own, span: [own[0] / selected.ticksPerBase, own[1] / selected.ticksPerBase], message: null };
			const transform = joined.transform(source.ref, selected.ref);
			const converted = transform.ok ? convertCalendarSpan(transform.transform, selected, own[0], own[1]) : transform;
			return converted.ok ? { label, own, span: [converted.start, converted.end], message: null } : { label, own, span: null, message: converted.message };
		},
	};
	return { placer, selected, options, signature: JSON.stringify([selected.key, options]), dates };
}

/**
 * What a shared chronology consumer (History, Lore explorer, Maps) asks for: the settings it reads and the owner's
 * session display choice. Without it, or for a Standard-only owner, those acquisitions keep the Standard reading.
 */
export interface ChronologyCalendarRequest { settings: CalendarSettingsState; choice: string | null; }

/** One dated Event the selected display calendar leaves out, and why. */
export interface ChronologyCalendarExclusion { path: string; title: string; reason: string; }

/**
 * The display calendar a shared chronology was read on (calendar context only). World positions (`at`, stops,
 * cursors) are in `scale`'s smallest units: a consumer that sees another `scale` resets or re-derives its cursor.
 */
export interface ChronologyCalendar {
	scale: string;
	name: string;
	/** The choice menu's entries; empty (no control) unless the Events span calendars a valid conversion connects. */
	options: readonly TimelineCalendarOption[];
	excluded: readonly ChronologyCalendarExclusion[];
	/** Everything about the display calendar that can change a consumer's output. */
	signature: string;
}

/** The display calendar for one acquisition, or null when calendars play no part (then the Standard path runs). */
export function chronologyCalendarView(request: ChronologyCalendarRequest | null | undefined, owner: TimelineCalendarOwner,
	frontmatters: readonly Frontmatter[]): TimelineCalendarView | null {
	if (!request || !timelineCalendarsRelevant(request.settings, owner, frontmatters)) return null;
	return timelineCalendarView(request.settings, owner, frontmatters, request.choice);
}

/** The disclosure/invalidation summary of a placed acquisition. */
export function chronologyCalendar(view: TimelineCalendarView, events: readonly { path: string; title: string; calendarExclusion?: string }[]): ChronologyCalendar {
	const excluded = events.flatMap(event => event.calendarExclusion ? [{ path: event.path, title: event.title, reason: event.calendarExclusion }] : []);
	return { scale: view.selected.key, name: view.selected.name, options: view.options, excluded,
		signature: JSON.stringify([view.signature, view.selected.name, excluded]) };
}

/** `n not on <calendar>` with the first few Events and their reasons, for a consumer's existing disclosure. */
export function chronologyExclusionText(calendar: ChronologyCalendar | null | undefined): { short: string; detail: string } | null {
	const excluded = calendar?.excluded ?? [];
	if (!calendar || !excluded.length) return null;
	const shown = excluded.slice(0, 5).map(item => `${item.title}: ${item.reason}`);
	return { short: `${excluded.length.toLocaleString()} not on ${calendar.name}`,
		detail: `Not on ${calendar.name}, so left out of World time: ${shown.join('; ')}${excluded.length > 5 ? `; and ${excluded.length - 5} more` : ''}.` };
}

/**
 * The display calendar each owner's World views show, kept for the session only: presentation state, never written
 * to settings, Base files or notes. Shared by that owner's Timeline views and Event Details neighbours so they agree.
 */
export class TimelineCalendarChoices {
	private readonly choices = new Map<string, string>();
	private readonly listeners = new Set<() => void>();
	private static key(owner: TimelineCalendarOwner): string { return `${owner.kind}:${owner.id}`; }
	get(owner: TimelineCalendarOwner): string | null { return this.choices.get(TimelineCalendarChoices.key(owner)) ?? null; }
	/** Calls `listener` only when this owner's choice changes (other owners' choices leave it alone). */
	subscribeOwner(owner: () => TimelineCalendarOwner | null, listener: () => void): () => void {
		const key = () => { const current = owner(); return current ? TimelineCalendarChoices.key(current) : ''; };
		let last = this.choices.get(key()) ?? null;
		return this.subscribe(() => { const now = this.choices.get(key()) ?? null; if (now !== last) { last = now; listener(); } });
	}
	set(owner: TimelineCalendarOwner, scaleKey: string): void {
		const key = TimelineCalendarChoices.key(owner);
		if (this.choices.get(key) === scaleKey) return;
		this.choices.set(key, scaleKey);
		for (const listener of [...this.listeners]) listener();
	}
	subscribe(listener: () => void): () => void { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; }
	clear(): void { this.choices.clear(); this.listeners.clear(); }
}
