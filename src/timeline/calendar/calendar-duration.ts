import { orderedSeriesProjects } from '../../core/projects';
import { calendarAverageTicks } from './calendar-arithmetic';
import { chronologyCalendarView, type ChronologyCalendarRequest, type TimelineCalendarOwner, type TimelineCalendarView } from './calendar-chronology';
import { customCalendarScale, ratToNumber, STANDARD_GREGORIAN_REF, type CalendarScale } from './calendar-conversion';
import { ownerCalendarConversions, resolveCalendarAuthoring, type CalendarSettingsState } from './calendar-settings';

/**
 * Durations in an owner's calendar. The result is plain JSON, so signatures and statistics data can hold it.
 * A duration uses a conversion's ratio only: never its meeting point.
 */
export interface DurationUnit { name: string; hours: number; fixed: boolean; }
export interface TravelUnits {
	calendar: string;
	/** Why Standard units are shown although a custom calendar was meant. */
	reason: string;
	/** The traveller's day in Standard hours. */
	dayHours: number;
	/** Largest first; null = Standard units. */
	units: readonly DurationUnit[] | null;
	clock: boolean;
}
export const STANDARD_TRAVEL_UNITS: TravelUnits = { calendar: 'Standard Gregorian', reason: '', dayHours: 24, units: null, clock: true };

function authoringScale(state: CalendarSettingsState, owner: TimelineCalendarOwner): { scale: CalendarScale | null; unavailable: string } {
	const members = owner.kind === 'series' ? orderedSeriesProjects([...state.projects], owner.id) : state.projects.filter(project => project.id === owner.id);
	const ordered = owner.kind === 'series' ? [...members.filter(member => member.useSeriesCalendar === true), ...members] : members;
	let unavailable = '';
	for (const member of ordered) {
		const authoring = resolveCalendarAuthoring(state, member.id);
		if (authoring.status === 'custom') return { scale: customCalendarScale(authoring.calendar), unavailable };
		if (authoring.status === 'unavailable') unavailable ||= authoring.message;
	}
	return { scale: null, unavailable };
}

export function travelUnits(request: ChronologyCalendarRequest | null | undefined, owner: TimelineCalendarOwner,
	frontmatters: readonly (Record<string, unknown> | null | undefined)[],
	/** The view the caller already built from the same three inputs. */
	built?: TimelineCalendarView): TravelUnits {
	if (!request) return STANDARD_TRAVEL_UNITS;
	const view = built ?? chronologyCalendarView(request, owner, frontmatters);
	if (!view) return STANDARD_TRAVEL_UNITS;
	const { settings, choice } = request;
	const chosen = choice !== null && choice === view.selected.key;
	const authoring = chosen ? null : authoringScale(settings, owner);
	const scale = authoring?.scale ?? view.selected, calendar = scale.calendar;
	if (!calendar) return authoring?.unavailable ? { ...STANDARD_TRAVEL_UNITS, reason: authoring.unavailable } : STANDARD_TRAVEL_UNITS;
	const converted = ownerCalendarConversions(settings, owner, [calendar]).conversions.transform(STANDARD_GREGORIAN_REF, scale.ref);
	if (!converted.ok) return { ...STANDARD_TRAVEL_UNITS, reason: converted.message };

	const ticksPerHour = 60 * ratToNumber(converted.transform.scale), baseHours = calendar.ticksPerBase / ticksPerHour;
	const averages = calendarAverageTicks(calendar);
	const all: DurationUnit[] = [
		...calendar.levels.map((level, i) => ({ name: level.name, hours: averages[i]! / ticksPerHour, fixed: level.fixedTicks !== null })),
		...calendar.clock.map(unit => ({ name: unit.name, hours: unit.ticks / ticksPerHour, fixed: true })),
	];
	// A division with one child per parent is the same length as its child: keep the smaller name.
	const units = all.filter((unit, i) => i === all.length - 1 || unit.hours > all[i + 1]!.hours * (1 + 1e-9));
	const dayLike = baseHours >= 18 - 1e-9 && baseHours <= 36 + 1e-9;
	// Trimmed, so that a converted 24-hour day compares equal to 24 hours of travel.
	return { calendar: scale.name, reason: '', dayHours: dayLike ? Number(baseHours.toPrecision(12)) : 24, units, clock: calendar.clock.length > 0 };
}

const plural = (name: string, count: number): string => count === 1 || /s$/iu.test(name) ? name : `${name}s`;
const amount = (count: number, unit: DurationUnit): string => `${count.toLocaleString()} ${plural(unit.name, count)}`;
const EPSILON = 1e-9;

/** The whole major units and rounded minor units of a length, carried. */
function pair(hours: number, major: number, minor: number): { big: number; small: number; rounded: number } {
	let big = Math.floor(hours / major + EPSILON), small = Math.max(0, Math.round((hours - big * major) / minor));
	if (small >= Math.round(major / minor)) { big++; small = 0; }
	return { big, small, rounded: big * major + small * minor };
}

const DAY = 24, WEEK = 7 * DAY, SIXTY_DAYS = 60 * DAY, YEAR = 365.2425 * DAY, MONTH = YEAR / 12;
function standardDuration(hours: number): string {
	const minutes = Math.round(hours * 60);
	if (minutes < 1) return '<1 min';
	if (minutes < 60) return `${minutes} min`;
	if (hours < 1) return '1 h';
	const [major, minor, next, bigName, smallName] = hours < DAY ? [1, 1 / 60, DAY, 'h', 'min'] as const
		: hours < WEEK ? [DAY, 1, WEEK, 'day', 'h'] as const
			: hours < SIXTY_DAYS ? [WEEK, DAY, SIXTY_DAYS, 'week', 'day'] as const
				: hours < YEAR ? [MONTH, DAY, YEAR, 'month', 'day'] as const
					: [YEAR, MONTH, Infinity, 'year', 'month'] as const;
	const { big, small, rounded } = pair(hours, major, minor);
	if (rounded >= next - EPSILON) return standardDuration(next);
	const word = (count: number, name: string) => `${count.toLocaleString()} ${name === 'h' || name === 'min' ? name : plural(name, count)}`;
	return `${hours >= SIXTY_DAYS ? 'about ' : ''}${word(big, bigName)}${small ? ` ${word(small, smallName)}` : ''}`;
}

export function formatTravelDuration(hours: number, context: TravelUnits): string {
	const units = context.units;
	if (!units?.length) return standardDuration(hours);
	const last = units.length - 1;
	// Half a minute short of one smallest division reads as that division, not as a Standard day.
	if (!context.clock && hours < units[last]!.hours - 1 / 120) return standardDuration(hours);
	const found = units.findIndex(unit => hours >= unit.hours * (1 - EPSILON)), index = found < 0 ? last : found;
	const major = units[index]!, about = major.fixed ? '' : 'about ';
	const above = index ? units[index - 1]! : null;
	if (index === last) {
		const precision = context.clock ? 1 : 10, count = Math.round(hours / major.hours * precision) / precision;
		if (!count) return `<1 ${major.name}`;
		if (above && count * major.hours >= above.hours * (1 - EPSILON)) return formatTravelDuration(above.hours, context);
		return `${about}${amount(count, major)}`;
	}
	const minor = units[index + 1]!, { big, small, rounded } = pair(hours, major.hours, minor.hours);
	if (above && rounded >= above.hours * (1 - EPSILON)) return formatTravelDuration(above.hours, context);
	return `${about || (small && !minor.fixed ? 'about ' : '')}${amount(big, major)}${small ? ` ${amount(small, minor)}` : ''}`;
}
