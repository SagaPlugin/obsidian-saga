import {
	CALENDAR_EVENT_PROPERTIES, CALENDAR_SCHEMA, calendarRefKey, compileCalendarDefinition,
	type CalendarDefinition, type CalendarIssue, type CalendarRef, type CompiledCalendar,
} from './calendar-model';
import { calendarDateTokens, calendarPartsAt, formatCalendarClock, formatCalendarDate } from './calendar-arithmetic';
import { inspectCalendarConfiguration, CALENDAR_CONFIGURATION_VERSION, type StoredCalendarConfiguration, type StoredCalendarConversions } from './calendar-settings';
import type { CalendarConversionAssignment, CalendarScale } from './calendar-conversion';

/**
 * Pure state behind the Configure calendar and conversion dialogs: starting structures, Duplicate, stable token
 * assignment, live preview, and planning a save as a new calendar, a cosmetic in-place edit or a new revision.
 * Saving goes through the guarded Stage B edits; nothing here touches the vault or Event notes.
 */

export type CalendarStartId = 'years-months-days' | 'equal-divisions' | 'cycle-turn-mark' | 'single-count';

export const CALENDAR_STARTS: readonly { id: CalendarStartId; name: string; description: string }[] = [
	{ id: 'years-months-days', name: 'Years, named months and days', description: 'Twelve named months of 30 days; rename them and change their lengths.' },
	{ id: 'equal-divisions', name: 'Equal numbered divisions', description: 'Years of 12 numbered months of 30 days.' },
	{ id: 'cycle-turn-mark', name: 'Cycle, turn and mark', description: 'Numbered cycles of four named turns of 40 marks.' },
	{ id: 'single-count', name: 'One running count', description: 'A single numbered unit, such as day 1204.' },
];

const uuid = (): string => {
	const value = typeof window !== 'undefined' ? window.crypto?.randomUUID?.() : undefined;
	if (value) return value.toLowerCase();
	const hex = (n: number) => Array.from({ length: n }, () => Math.floor(Math.random() * 16).toString(16)).join('');
	return `${hex(8)}-${hex(4)}-4${hex(3)}-${['8', '9', 'a', 'b'][Math.floor(Math.random() * 4)]}${hex(3)}-${hex(12)}`;
};
export const createCalendarId = (): string => `cal-${uuid()}`;
export const createConversionId = (): string => `conv-${uuid()}`;

/** A new revision-1 definition from a starting structure. New parts have empty tokens, assigned from names on save. */
export function calendarStartDefinition(start: CalendarStartId, id: string, name = 'New calendar'): CalendarDefinition {
	const base = { schema: CALENDAR_SCHEMA as 1, id, revision: 1, name };
	switch (start) {
		case 'years-months-days': return { ...base, divisions: [
			{ id: '', name: 'Year', kind: 'numbered', start: 1 },
			{ id: '', name: 'Month', kind: 'named', periods: Array.from({ length: 12 }, (_, i) => ({ id: '', name: `Month ${i + 1}`, length: 30 })) },
			{ id: '', name: 'Day', kind: 'numbered', start: 1, label: 'number' }] };
		case 'equal-divisions': return { ...base, divisions: [
			{ id: '', name: 'Year', kind: 'numbered', start: 1 },
			{ id: '', name: 'Month', kind: 'numbered', start: 1, count: 12 },
			{ id: '', name: 'Day', kind: 'numbered', start: 1, count: 30 }] };
		case 'cycle-turn-mark': return { ...base, divisions: [
			{ id: '', name: 'Cycle', kind: 'numbered', start: 1 },
			{ id: '', name: 'Turn', kind: 'named', periods: ['First', 'Second', 'Third', 'Fourth'].map(turn => ({ id: '', name: `${turn} turn`, length: 40 })) },
			{ id: '', name: 'Mark', kind: 'numbered', start: 1 }] };
		case 'single-count': return { ...base, divisions: [{ id: '', name: 'Day', kind: 'numbered', start: 1 }] };
	}
}

/** Duplicate as a new calendar: same structure and tokens, a new identity, revision 1. */
export function duplicateCalendarDefinition(definition: CalendarDefinition, id: string): CalendarDefinition {
	return { ...structuredClone(definition), id, revision: 1, name: `${definition.name} copy`.slice(0, 80) };
}

export function calendarToken(name: string, taken: Set<string>, fallback: string): string {
	const slug = name.toLocaleLowerCase().normalize('NFKD').replace(/[̀-ͯ]/gu, '').replace(/[^a-z0-9]+/gu, '-').replace(/^-+|-+$/gu, '').slice(0, 40) || fallback;
	let token = slug, n = 2;
	while (taken.has(token)) token = `${slug}-${n++}`;
	taken.add(token);
	return token;
}

/** A copy with every empty token derived from its name; existing tokens (stored in Event notes) never change. */
export function finalizeCalendarTokens(definition: CalendarDefinition): CalendarDefinition {
	const result = structuredClone(definition);
	const divisionTokens = new Set(result.divisions.map(division => division.id).filter(Boolean));
	result.divisions.forEach((division, i) => {
		if (!division.id) division.id = calendarToken(division.name, divisionTokens, `division-${i + 1}`);
		const periodTokens = new Set((division.periods ?? []).map(period => period.id).filter(Boolean));
		division.periods?.forEach((period, j) => { if (!period.id) period.id = calendarToken(period.name, periodTokens, `period-${j + 1}`); });
	});
	const timeTokens = new Set([...result.time?.clock ?? [], ...result.time?.phases ?? []].map(item => item.id).filter(Boolean));
	result.time?.clock?.forEach((unit, i) => { if (!unit.id) unit.id = calendarToken(unit.name, timeTokens, `clock-${i + 1}`); });
	result.time?.phases?.forEach((phase, i) => { if (!phase.id) phase.id = calendarToken(phase.name, timeTokens, `phase-${i + 1}`); });
	return result;
}

// ── Preview ─────────────────────────────────────────────────────────────────

export interface CalendarPreview {
	ok: boolean;
	calendar: CompiledCalendar | null;
	/** Plain-language problems, each naming the part of the calendar it concerns. */
	problems: string[];
	/** Structure summary, one line per division. */
	summary: string[];
	/** Example labels from the calendar's first moment. */
	examples: string[];
}

function issueLabel(definition: CalendarDefinition, issue: CalendarIssue): string {
	const parts = issue.path.split('.');
	const named = (value: { name?: unknown } | undefined, fallback: string) => typeof value?.name === 'string' && value.name.trim() ? value.name.trim() : fallback;
	let where = 'Calendar';
	if (parts[0] === 'divisions' && parts[1] !== undefined) {
		const division = definition.divisions[Number(parts[1])];
		where = named(division, `Division ${Number(parts[1]) + 1}`);
		if (parts[2] === 'periods' && parts[3] !== undefined) where += ` › ${named(division?.periods?.[Number(parts[3])], `period ${Number(parts[3]) + 1}`)}`;
	} else if (parts[0] === 'time') where = parts[1] === 'phases' ? 'Phases' : 'Clock';
	else if (parts[0] === 'leap') where = 'Leap rule';
	else if (parts[0] === 'format') where = 'Format';
	return `${where}: ${issue.message}`;
}

/** Live preview of a draft through the same compiler and arithmetic as saved calendars. */
export function previewCalendarDefinition(draft: CalendarDefinition): CalendarPreview {
	const definition = finalizeCalendarTokens(draft);
	const result = compileCalendarDefinition(definition);
	if (!result.ok) return { ok: false, calendar: null, problems: result.issues.map(issue => issueLabel(draft, issue)), summary: [], examples: [] };
	const calendar = result.calendar, base = calendar.levels[calendar.levels.length - 1]!;
	const unitsOf = (ticks: number) => ticks / calendar.ticksPerBase;
	const summary = calendar.levels.map((level, i) => {
		const numbering = level.kind === 'numbered' ? `numbered from ${level.start}` : `${level.periods.length} named: ${level.periods.map(period => period.name).slice(0, 6).join(', ')}${level.periods.length > 6 ? ', …' : ''}`;
		const open = i === 0 ? ', continuing without end' : '';
		if (level === base) return `${level.name}: ${numbering}${open}; the smallest unit.`;
		const length = i === 0
			? calendar.topTicks[0] === calendar.topTicks[1] ? `1 ${level.name} = ${unitsOf(calendar.topTicks[0])} × ${base.name}`
				: `1 ${level.name} = ${unitsOf(calendar.topTicks[0])} × ${base.name} (${unitsOf(calendar.topTicks[1])} in a leap ${level.name})`
			: level.fixedTicks !== null ? `1 ${level.name} = ${unitsOf(level.fixedTicks)} × ${base.name}` : `its length in ${base.name} varies`;
		return `${level.name}: ${numbering}${open}; ${length}.`;
	});
	if (calendar.leap) summary.push(`Leap rule: a ${calendar.levels[0]!.name} is a leap unit every ${calendar.leap.every}, counting from ${calendar.leap.at}.`);
	if (calendar.clock.length) summary.push(`Clock: ${calendar.clock.map(unit => `${unit.count} × ${unit.name}`).join(', each of ')} in one ${base.name}.`);
	if (calendar.phases.length) summary.push(`Phases: ${calendar.phases.map(phase => phase.name).join(', ')} (order only, no duration).`);
	const first = calendarPartsAt(calendar, 0)!;
	const examples = [formatCalendarDate(calendar, first.parts), formatCalendarDate(calendar, first.parts.slice(0, 1))];
	if (calendar.levels.length > 2) examples.push(formatCalendarDate(calendar, first.parts.slice(0, 2)));
	if (calendar.clock.length) examples.push(`${formatCalendarDate(calendar, first.parts)} ${formatCalendarClock(calendar, Math.floor(calendar.ticksPerBase / 2))}`);
	return { ok: true, calendar, problems: [], summary, examples: [...new Set(examples)] };
}

// ── Saving ──────────────────────────────────────────────────────────────────

export type CalendarSaveKind = 'new-calendar' | 'cosmetic' | 'new-revision' | 'unchanged';

export interface CalendarSavePlan {
	kind: CalendarSaveKind;
	configuration: StoredCalendarConfiguration;
	/** The revision the save writes (new or edited). */
	ref: CalendarRef;
	/** The revision this edit started from, for impact review. */
	base: CalendarRef | null;
	calendarName: string;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

function editableConfiguration(raw: unknown): StoredCalendarConfiguration {
	if (raw === undefined) return { version: CALENDAR_CONFIGURATION_VERSION, enabled: false, default: null, definitions: [] };
	if (!isRecord(raw) || !Array.isArray(raw.definitions)) throw new Error('These calendar settings are unreadable; repair data.json before editing them.');
	return structuredClone(raw) as unknown as StoredCalendarConfiguration;
}

/**
 * Plans saving `draft` into a stored configuration. `base` is the revision being edited, or null for a new calendar.
 * Same arithmetic as the base → the revision is updated in place (names/format only); different arithmetic → a new
 * revision is appended and becomes the default if its base was; existing revisions are never changed or removed.
 */
export function planCalendarSave(configuration: unknown, draft: CalendarDefinition, base: CalendarRef | null): CalendarSavePlan {
	const next = editableConfiguration(configuration);
	const definition = finalizeCalendarTokens(draft);
	const compiled = compileCalendarDefinition(definition);
	if (!compiled.ok) throw new Error(issueLabel(draft, compiled.issues[0]!));
	const inspected = inspectCalendarConfiguration(next);
	if (!base) {
		if ([...inspected.calendars.values()].some(calendar => calendar.ref.id === definition.id)) throw new Error('A calendar with this identity already exists.');
		next.definitions.push(definition);
		const ref = { id: definition.id, revision: definition.revision };
		if (!next.default) next.default = ref;
		return { kind: 'new-calendar', configuration: next, ref, base: null, calendarName: definition.name };
	}
	const index = inspected.definitions.findIndex(item => item.ref && calendarRefKey(item.ref) === calendarRefKey(base));
	const before = inspected.definitions[index];
	if (!before?.result.ok) throw new Error('The calendar revision being edited no longer exists.');
	const edited = { ...definition, id: base.id, revision: base.revision }, editedCompiled = compileCalendarDefinition(edited);
	if (editedCompiled.ok && editedCompiled.calendar.signature === before.result.calendar.signature) {
		const unchanged = JSON.stringify(before.raw) === JSON.stringify(edited);
		next.definitions[index] = edited;
		return { kind: unchanged ? 'unchanged' : 'cosmetic', configuration: next, ref: base, base, calendarName: edited.name };
	}
	const revision = Math.max(...[...inspected.calendars.values()].filter(calendar => calendar.ref.id === base.id).map(calendar => calendar.ref.revision)) + 1;
	const revised = { ...definition, id: base.id, revision };
	next.definitions.push(revised);
	const ref = { id: base.id, revision };
	if (next.default && calendarRefKey(next.default) === calendarRefKey(base)) next.default = ref;
	return { kind: 'new-revision', configuration: next, ref, base, calendarName: revised.name };
}

/** Plain-language impact of a planned save, given how many Event notes use the edited revision. */
export function calendarSaveReview(plan: CalendarSavePlan, usage: number): { needsConfirmation: boolean; lines: string[] } {
	const events = `${usage} timeline event${usage === 1 ? '' : 's'}`;
	switch (plan.kind) {
		case 'new-calendar': return { needsConfirmation: false, lines: [] };
		case 'unchanged': return { needsConfirmation: false, lines: ['Nothing changed.'] };
		case 'cosmetic': return { needsConfirmation: false, lines: [usage
			? `Only names or format change. ${events} keep their dates; no note is edited, and they show the new labels.`
			: 'Only names or format change.'] };
		case 'new-revision': return { needsConfirmation: usage > 0, lines: [
			usage ? `${events} use revision ${plan.base!.revision}. They keep it, and their dates and notes do not change.`
				: `No timeline event uses revision ${plan.base!.revision}.`,
			`Changing divisions, counts or numbering saves revision ${plan.ref.revision}${plan.configuration.default && calendarRefKey(plan.configuration.default) === calendarRefKey(plan.ref) ? ', which new events use' : ''}.`] };
	}
}

export function withCalendarEnabled(configuration: unknown, enabled: boolean): StoredCalendarConfiguration {
	return { ...editableConfiguration(configuration), enabled };
}

export function withDefaultCalendar(configuration: unknown, ref: CalendarRef): StoredCalendarConfiguration {
	return { ...editableConfiguration(configuration), default: { id: ref.id, revision: ref.revision } };
}

export interface CalendarListEntry { calendar: CompiledCalendar; revisions: number[]; isDefault: boolean; }

/** One entry per calendar (its latest valid revision), and how many stored definitions need repair. */
export function calendarListEntries(configuration: unknown): { entries: CalendarListEntry[]; invalid: number } {
	const inspected = inspectCalendarConfiguration(configuration), latest = new Map<string, CalendarListEntry>();
	for (const calendar of inspected.calendars.values()) {
		const current = latest.get(calendar.ref.id);
		const revisions = [...current?.revisions ?? [], calendar.ref.revision].sort((a, b) => a - b);
		latest.set(calendar.ref.id, { calendar: !current || calendar.ref.revision > current.calendar.ref.revision ? calendar : current.calendar, revisions, isDefault: false });
	}
	for (const entry of latest.values()) entry.isDefault = inspected.default?.id === entry.calendar.ref.id && inspected.default.revision === entry.calendar.ref.revision;
	return { entries: [...latest.values()], invalid: inspected.definitions.filter(definition => !definition.result.ok).length };
}

// ── Removal ─────────────────────────────────────────────────────────────────

export interface CalendarRemovalPlan {
	configuration: StoredCalendarConfiguration;
	/** Every stored definition of the calendar (all revisions), exactly as stored, for the inert archive. */
	removed: unknown[];
	name: string;
}

/**
 * Removes every revision of one calendar from a configuration. The calendar used for new events (the default while
 * custom calendars are on) is refused: choose another default or turn custom calendars off first. A removed default
 * of a configuration that is off leaves no default.
 */
export function planCalendarRemoval(configuration: unknown, calendarId: string): CalendarRemovalPlan {
	const next = editableConfiguration(configuration);
	const inspected = inspectCalendarConfiguration(next);
	const matches = (raw: unknown, index: number) => inspected.definitions[index]?.ref?.id === calendarId || (isRecord(raw) && raw.id === calendarId);
	const removed = next.definitions.filter(matches);
	if (!removed.length) throw new Error('That calendar no longer exists.');
	const name = [...inspected.calendars.values()].find(calendar => calendar.ref.id === calendarId)?.name ?? 'This calendar';
	if (next.default?.id === calendarId) {
		if (next.enabled) throw new Error(`${name} is used for new events. Choose another calendar for new events, or turn custom calendars off, before removing it.`);
		next.default = null;
	}
	next.definitions = next.definitions.filter((raw, index) => !matches(raw, index));
	return { configuration: next, removed: structuredClone(removed), name };
}

/**
 * Reasons a calendar cannot be removed, checked at removal time: notes whose saved properties use it (any revision,
 * anywhere in the vault), open notes whose unsaved text mentions it, and Series or project conversions that connect it.
 */
export function calendarRemovalBlockers(input: {
	calendarId: string; name: string;
	frontmatter: readonly (Record<string, unknown> | undefined)[];
	openTexts: readonly string[];
	/** Every Series and project that can store conversions. */
	owners: readonly { name: string; calendarConversions?: unknown }[];
}): string[] {
	const blockers: string[] = [];
	const used = input.frontmatter.filter(fields => fields?.[CALENDAR_EVENT_PROPERTIES.calendar] === input.calendarId).length;
	if (used) blockers.push(`${used} note${used === 1 ? ' uses' : 's use'} ${input.name}.`);
	if (input.openTexts.some(text => text.includes(input.calendarId))) blockers.push(`An open note mentions ${input.name}; save or close it and try again.`);
	for (const series of input.owners) {
		const linked = storedConversionAssignments(series.calendarConversions).filter(item => isRecord(item)
			&& [item.source, item.target].some(side => isRecord(side) && isRecord(side.calendar) && side.calendar.id === input.calendarId)).length;
		if (linked) blockers.push(`${linked} conversion${linked === 1 ? '' : 's'} in ${series.name} ${linked === 1 ? 'uses' : 'use'} ${input.name}; remove ${linked === 1 ? 'it' : 'them'} first.`);
	}
	return blockers;
}

/** Event notes among `frontmatter` that pin exactly `ref` (metadata-cache counts; informational for review). */
export function countCalendarRevisionUsage(frontmatter: readonly (Record<string, unknown> | undefined)[], ref: CalendarRef): number {
	return frontmatter.filter(fields => fields?.[CALENDAR_EVENT_PROPERTIES.calendar] === ref.id && fields[CALENDAR_EVENT_PROPERTIES.revision] === ref.revision).length;
}

// ── Conversions ─────────────────────────────────────────────────────────────

/** Units with one fixed length, which alone can carry a ratio. */
export function fixedConversionUnits(scale: CalendarScale): { id: string; name: string }[] {
	if (!scale.calendar) return [{ id: 'day', name: 'Day' }, { id: 'hour', name: 'Hour' }, { id: 'minute', name: 'Minute' }];
	return [...scale.calendar.levels.filter(level => level.fixedTicks !== null).map(level => ({ id: level.id, name: level.name })),
		...scale.calendar.clock.map(unit => ({ id: unit.id, name: unit.name }))];
}

export function calendarScaleLabel(scale: CalendarScale, all: readonly CalendarScale[]): string {
	const revisions = all.filter(other => other.ref.id === scale.ref.id).length;
	return revisions > 1 ? `${scale.name} (revision ${scale.ref.revision})` : scale.name;
}

/** Human description of a stored anchor point on its scale. */
export function anchorLabel(scale: CalendarScale | undefined, point: { date: readonly string[]; time?: string; edge?: 'start' | 'end' }): string {
	let date = point.date.join(', ');
	if (scale?.calendar) {
		const calendar = scale.calendar, parts = point.date.map((token, level) => {
			const value = token.slice(token.indexOf('=') + 1), division = calendar.levels[level];
			return { level, value: division?.kind === 'named' ? division.periods.findIndex(period => period.id === value) : Number(value) };
		});
		if (parts.length <= calendar.levels.length && parts.every(part => Number.isSafeInteger(part.value) && (calendar.levels[part.level]!.kind === 'numbered' || part.value >= 0)))
			date = formatCalendarDate(calendar, parts);
	}
	return point.time ? `${date} ${point.time}` : `${point.edge === 'end' ? 'end' : 'start'} of ${date}`;
}

export function conversionSummary(assignment: CalendarConversionAssignment, scales: readonly CalendarScale[]): string {
	const find = (ref: CalendarRef) => scales.find(scale => calendarRefKey(scale.ref) === calendarRefKey(ref));
	const source = find(assignment.source.calendar), target = find(assignment.target.calendar);
	const unit = (scale: CalendarScale | undefined, id: string) => (scale ? fixedConversionUnits(scale).find(item => item.id === id)?.name : undefined) ?? id;
	return `1 ${unit(source, assignment.source.unit)} (${source?.name ?? 'unavailable calendar'}) = ${assignment.ratio} ${unit(target, assignment.target.unit)} (${target?.name ?? 'unavailable calendar'}); `
		+ `${anchorLabel(source, assignment.source.point)} = ${anchorLabel(target, assignment.target.point)}`;
}

export function storedConversionAssignments(raw: unknown): unknown[] {
	return isRecord(raw) && Array.isArray(raw.assignments) ? raw.assignments as unknown[] : [];
}

/** Adds or replaces one assignment (by ID); other stored assignments are kept exactly. */
export function withConversionAssignment(raw: unknown, assignment: CalendarConversionAssignment): StoredCalendarConversions {
	const assignments = storedConversionAssignments(raw);
	const index = assignments.findIndex(item => isRecord(item) && item.id === assignment.id);
	const next = structuredClone(assignments);
	if (index >= 0) next[index] = structuredClone(assignment); else next.push(structuredClone(assignment));
	return { version: 1, assignments: next };
}

export function withoutConversionAssignment(raw: unknown, id: string): StoredCalendarConversions | undefined {
	const assignments = storedConversionAssignments(raw).filter(item => !(isRecord(item) && item.id === id));
	return assignments.length ? { version: 1, assignments: structuredClone(assignments) } : undefined;
}

/** Tokens of a date given as one value per division (null = unset): the stated prefix, as stored in notes. */
export function calendarDateFromFields(calendar: CompiledCalendar, values: readonly (number | null)[]): string[] {
	const parts = [];
	for (let level = 0; level < calendar.levels.length; level++) {
		const value = values[level];
		if (value === null || value === undefined || !Number.isSafeInteger(value)) break;
		parts.push({ level, value });
	}
	return calendarDateTokens(calendar, parts);
}
