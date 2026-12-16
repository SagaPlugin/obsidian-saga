import { calendarRefKey, compileCalendarDefinition, type CalendarIssue, type CalendarRef, type CalendarValidation, type CompiledCalendar } from './calendar-model';
import { buildCalendarConversions, customCalendarScale, STANDARD_GREGORIAN_SCALE, type CalendarConversions, type CalendarScale } from './calendar-conversion';
import type { SagaProject, SagaSeries } from '../../core/projects';

/**
 * Calendar ownership in plugin settings: each Project's own configuration, an optional shared Series
 * configuration a member explicitly opts into, Series conversion assignments and an inert archive of definitions
 * whose owner was removed. Pure: callers persist the returned records through the existing queued configuration
 * snapshot. Stored values are kept exactly as written (malformed ones included, for repair); everything is
 * inspected strictly when read, and nothing here writes Event notes, copies definitions between owners or
 * substitutes one calendar for an unavailable one. See docs/custom-calendars.md#settings-and-ownership.
 */

export const CALENDAR_CONFIGURATION_VERSION = 1;
export const CALENDAR_SETTINGS_LIMITS = { definitions: 64 } as const;

export interface StoredCalendarConfiguration {
	version: 1;
	/** Custom authoring is active only when true and the default definition is valid. */
	enabled: boolean;
	default: CalendarRef | null;
	/** Raw definitions, one per calendar revision; revisions are never removed or re-measured. */
	definitions: unknown[];
}

export interface StoredCalendarConversions { version: 1; assignments: unknown[]; }

export interface CalendarArchiveEntry {
	version: 1;
	ownerKind: 'project' | 'series';
	ownerId: string;
	ownerName: string;
	/** The removed owner's definitions exactly as stored. */
	definitions: unknown[];
	/** A configuration that could not be read is retained whole rather than discarded. */
	unreadable?: unknown;
}

export interface CalendarOwner { kind: 'project' | 'series'; id: string; name: string; }

export interface CalendarSettingsState {
	projects: readonly SagaProject[];
	series: readonly SagaSeries[];
	calendarArchive?: unknown;
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isRef = (value: unknown): value is CalendarRef => isRecord(value) && typeof value.id === 'string' && Number.isSafeInteger(value.revision)
	&& Object.keys(value).every(key => key === 'id' || key === 'revision');

// ── Inspection ──────────────────────────────────────────────────────────────

export interface InspectedCalendarDefinition { index: number; raw: unknown; ref: CalendarRef | null; result: CalendarValidation; }

export interface InspectedCalendarConfiguration {
	/** True when the value is absent or fully valid. */
	ok: boolean;
	present: boolean;
	/** Exactly `enabled: true` in a readable object; anything else is not an activation. */
	enabled: boolean;
	default: CalendarRef | null;
	definitions: InspectedCalendarDefinition[];
	/** Valid definitions by `id@revision`. */
	calendars: ReadonlyMap<string, CompiledCalendar>;
	issues: CalendarIssue[];
}

/** Strict read of a stored configuration. Never repairs; an absent value is the Standard default. */
export function inspectCalendarConfiguration(raw: unknown): InspectedCalendarConfiguration {
	const issues: CalendarIssue[] = [], definitions: InspectedCalendarDefinition[] = [], calendars = new Map<string, CompiledCalendar>();
	const result = (enabled: boolean, ref: CalendarRef | null): InspectedCalendarConfiguration =>
		({ ok: !issues.length, present: raw !== undefined, enabled, default: ref, definitions, calendars, issues });
	if (raw === undefined) return result(false, null);
	if (!isRecord(raw)) { issues.push({ path: '', code: 'invalid-configuration', message: 'The calendar configuration is unreadable.' }); return result(false, null); }
	for (const key of Object.keys(raw)) if (!['version', 'enabled', 'default', 'definitions'].includes(key))
		issues.push({ path: key, code: 'unsupported-field', message: `"${key}" is not a supported calendar setting.` });
	if (raw.version !== CALENDAR_CONFIGURATION_VERSION) issues.push({ path: 'version', code: 'unsupported-version', message: 'Unsupported calendar configuration version.' });
	if (typeof raw.enabled !== 'boolean') issues.push({ path: 'enabled', code: 'invalid-configuration', message: 'Custom calendar must be on or off.' });
	const ref = raw.default === null || raw.default === undefined ? null : isRef(raw.default) ? { id: raw.default.id, revision: raw.default.revision } : null;
	if (raw.default !== null && raw.default !== undefined && !ref) issues.push({ path: 'default', code: 'invalid-reference', message: 'The default calendar reference is malformed.' });
	if (!Array.isArray(raw.definitions) || raw.definitions.length > CALENDAR_SETTINGS_LIMITS.definitions) {
		issues.push({ path: 'definitions', code: 'invalid-configuration', message: `Calendar definitions are a list of at most ${CALENDAR_SETTINGS_LIMITS.definitions} revisions.` });
	} else {
		raw.definitions.forEach((definition: unknown, index) => {
			const compiled = compileCalendarDefinition(definition);
			const ownRef = compiled.ok ? compiled.calendar.ref : null;
			definitions.push({ index, raw: definition, ref: ownRef, result: compiled });
			if (!compiled.ok) { for (const issue of compiled.issues) issues.push({ ...issue, path: `definitions.${index}${issue.path ? `.${issue.path}` : ''}` }); return; }
			const key = calendarRefKey(compiled.calendar.ref);
			if (calendars.has(key)) issues.push({ path: `definitions.${index}`, code: 'duplicate-revision', message: `${compiled.calendar.name} revision ${compiled.calendar.ref.revision} appears twice.` });
			else calendars.set(key, compiled.calendar);
		});
	}
	const enabled = raw.enabled === true;
	if (ref && !calendars.has(calendarRefKey(ref))) issues.push({ path: 'default', code: 'missing-default', message: 'The default calendar is missing or invalid.' });
	if (enabled && !ref) issues.push({ path: 'default', code: 'missing-default', message: 'Choose a default calendar before turning custom calendars on.' });
	return result(enabled, ref);
}

/** The usable default calendar of an enabled, fully valid configuration, else null. */
export function activeCalendar(inspected: InspectedCalendarConfiguration): CompiledCalendar | null {
	return inspected.ok && inspected.enabled && inspected.default ? inspected.calendars.get(calendarRefKey(inspected.default)) ?? null : null;
}

// ── Effective authoring source ──────────────────────────────────────────────

export type CalendarAuthoring =
	| { status: 'none' }
	/** Standard Gregorian authoring (custom off or never configured for the effective source). */
	| { status: 'standard'; source: CalendarOwner }
	| { status: 'custom'; source: CalendarOwner; calendar: CompiledCalendar }
	/** Custom authoring was chosen but cannot be used; nothing else is substituted. */
	| { status: 'unavailable'; source: CalendarOwner; message: string };

const ownerOf = (kind: 'project' | 'series', record: { id: string; name: string }): CalendarOwner => ({ kind, id: record.id, name: record.name });

/**
 * The calendar new Events of a project are authored in: its current Series's shared calendar only when the member
 * explicitly opted in, otherwise its own configuration. Calendar source is independent of Lore/category ownership.
 */
export function resolveCalendarAuthoring(state: CalendarSettingsState, projectId: string | null): CalendarAuthoring {
	const project = projectId ? state.projects.find(record => record.id === projectId) : undefined;
	if (!project) return { status: 'none' };
	if (project.useSeriesCalendar === true && project.seriesId) {
		const series = state.series.find(record => record.id === project.seriesId);
		if (!series) return { status: 'unavailable', source: ownerOf('project', project), message: `${project.name}'s Series no longer exists.` };
		const calendar = activeCalendar(inspectCalendarConfiguration(series.calendarConfiguration));
		return calendar ? { status: 'custom', source: ownerOf('series', series), calendar }
			: { status: 'unavailable', source: ownerOf('series', series), message: `The shared ${series.name} calendar is not available. Repair it in Series settings or stop using it in ${project.name}.` };
	}
	const raw = project.calendarConfiguration, source = ownerOf('project', project);
	if (raw === undefined || (isRecord(raw) && raw.enabled === false)) return { status: 'standard', source };
	const calendar = activeCalendar(inspectCalendarConfiguration(raw));
	return calendar ? { status: 'custom', source, calendar }
		: { status: 'unavailable', source, message: `${project.name}'s custom calendar settings need repair before new Events can use them.` };
}

/**
 * Why a project cannot add timeline events right now, or null. Only an unavailable custom calendar blocks: the
 * author must repair it in Settings first; Saga never falls back to Standard dates.
 */
export function calendarAuthoringBlock(state: CalendarSettingsState, projectId: string): string | null {
	const authoring = resolveCalendarAuthoring(state, projectId);
	return authoring.status === 'unavailable' ? `Timeline event not added. ${authoring.message}` : null;
}

// ── Definition lookup for pinned Event references ───────────────────────────

export interface CalendarDefinitionEntry {
	ref: CalendarRef;
	owner: CalendarOwner & { archived: boolean };
	calendar: CompiledCalendar;
}

export type CalendarRefResolution =
	| { ok: true; entry: CalendarDefinitionEntry }
	| { ok: false; reason: 'unknown' | 'ambiguous'; message: string };

export interface CalendarDefinitionIndex {
	resolve(ref: CalendarRef): CalendarRefResolution;
	/** Every valid definition, for revision review and diagnostics. */
	entries(): readonly CalendarDefinitionEntry[];
}

/**
 * Read-only lookup of every valid definition held by current Projects/Series and the removed-owner archive, so a
 * pinned Event reference stays readable after source switches or owner removal. Reading a definition grants no
 * edit access to its owner and includes none of the owner's Events. Bounded by settings size; no vault access.
 */
export function calendarDefinitionIndex(state: CalendarSettingsState): CalendarDefinitionIndex {
	const found = new Map<string, { entry: CalendarDefinitionEntry; json: string }[]>();
	const add = (owner: CalendarDefinitionEntry['owner'], definitions: readonly unknown[]) => {
		for (const raw of definitions) {
			const compiled = compileCalendarDefinition(raw);
			if (!compiled.ok) continue;
			const key = calendarRefKey(compiled.calendar.ref), list = found.get(key) ?? [];
			list.push({ entry: { ref: compiled.calendar.ref, owner, calendar: compiled.calendar }, json: compiled.calendar.signature });
			found.set(key, list);
		}
	};
	const definitionsOf = (raw: unknown): unknown[] => isRecord(raw) && Array.isArray(raw.definitions) ? raw.definitions as unknown[] : [];
	for (const project of state.projects) add({ ...ownerOf('project', project), archived: false }, definitionsOf(project.calendarConfiguration));
	for (const series of state.series) add({ ...ownerOf('series', series), archived: false }, definitionsOf(series.calendarConfiguration));
	for (const entry of readCalendarArchive(state.calendarArchive).entries)
		add({ kind: entry.ownerKind, id: entry.ownerId, name: entry.ownerName, archived: true }, entry.definitions);
	return {
		resolve(ref) {
			const list = found.get(calendarRefKey(ref));
			if (!list?.length) return { ok: false, reason: 'unknown', message: 'This calendar revision is not available in any project, Series or retained calendar.' };
			// One identity held twice with different arithmetic cannot be read safely; equal arithmetic is harmless.
			if (list.some(item => item.json !== list[0]!.json)) return { ok: false, reason: 'ambiguous', message: 'This calendar revision is defined differently in two places; repair one before reading these dates.' };
			return { ok: true, entry: list.find(item => !item.entry.owner.archived)?.entry ?? list[0]!.entry };
		},
		entries: () => [...found.values()].map(list => list[0]!.entry),
	};
}

// ── Removed-owner retention ─────────────────────────────────────────────────

export function readCalendarArchive(raw: unknown): { entries: CalendarArchiveEntry[]; ok: boolean } {
	if (raw === undefined) return { entries: [], ok: true };
	if (!Array.isArray(raw)) return { entries: [], ok: false };
	const entries = raw.filter((entry): entry is CalendarArchiveEntry => isRecord(entry) && entry.version === 1
		&& (entry.ownerKind === 'project' || entry.ownerKind === 'series') && typeof entry.ownerId === 'string'
		&& typeof entry.ownerName === 'string' && Array.isArray(entry.definitions));
	return { entries, ok: entries.length === raw.length };
}

/**
 * The archive after removing an owner that held calendar definitions: one inert entry with its definitions exactly
 * as stored (no Events, conversions or membership). Owners without a stored configuration leave it unchanged. An
 * unreadable archive is never overwritten; the removal is refused until it is repaired.
 */
export function retainRemovedCalendarOwner(archive: unknown, owner: CalendarOwner, configuration: unknown): unknown {
	if (configuration === undefined) return archive;
	const definitions: unknown[] | null = isRecord(configuration) && Array.isArray(configuration.definitions) ? configuration.definitions as unknown[] : null;
	if (definitions && !definitions.length) return archive;
	if (archive !== undefined && !Array.isArray(archive))
		throw new Error('Saved calendar retention data is unreadable; repair data.json before removing an owner with calendars.');
	const entry: CalendarArchiveEntry = { version: 1, ownerKind: owner.kind, ownerId: owner.id, ownerName: owner.name,
		definitions: structuredClone(definitions ?? []), ...definitions ? {} : { unreadable: structuredClone(configuration) } };
	const existing: unknown[] = archive === undefined ? [] : archive as unknown[];
	return [...existing, entry];
}

// ── Guarded edits (settings only) ───────────────────────────────────────────

/**
 * Checks a proposed configuration against the current one: it must be valid, except that definitions retained
 * unchanged from the current value may stay invalid (raw data kept for repair) when not the default; every
 * current valid revision must remain with the same arithmetic (names and format may change).
 */
export interface CalendarEditOptions {
	/**
	 * Calendar IDs whose every revision may be removed. Only the plugin's removal action passes this, after it has
	 * checked at removal time that no note, unsaved editor or Series conversion uses the calendar.
	 */
	removable?: ReadonlySet<string>;
}

function assertConfigurationEdit(current: unknown, next: unknown, label: string, options: CalendarEditOptions = {}): InspectedCalendarConfiguration {
	const before = inspectCalendarConfiguration(current), after = inspectCalendarConfiguration(next);
	if (next === undefined) {
		if ([...before.calendars.values()].some(calendar => !options.removable?.has(calendar.ref.id))) throw new Error(`${label} has calendar revisions that existing Events may use; they cannot be removed.`);
		return after;
	}
	const kept = new Set(before.definitions.filter(definition => !definition.result.ok).map(definition => JSON.stringify(definition.raw)));
	const blocking = after.issues.filter(issue => {
		const match = /^definitions\.(\d+)/u.exec(issue.path);
		const definition = match ? after.definitions[Number(match[1])] : undefined;
		return !(definition && !definition.result.ok && kept.has(JSON.stringify(definition.raw)));
	});
	if (blocking.length) throw new Error(`${label}: ${blocking[0]!.message}`);
	if (after.enabled && !activeCalendar({ ...after, ok: true })) throw new Error(`${label}: choose a valid default calendar before turning custom calendars on.`);
	for (const [key, calendar] of before.calendars) {
		const replacement = after.calendars.get(key);
		if (!replacement && options.removable?.has(calendar.ref.id)) continue;
		if (!replacement) throw new Error(`${calendar.name} revision ${calendar.ref.revision} cannot be removed; existing Events may use it.`);
		if (replacement.signature !== calendar.signature) throw new Error(`${calendar.name} revision ${calendar.ref.revision} cannot change its divisions, counts or numbering; save those changes as a new revision.`);
	}
	return after;
}

export function withProjectCalendarConfiguration(state: CalendarSettingsState, projectId: string, configuration: unknown, options?: CalendarEditOptions): SagaProject[] {
	const project = state.projects.find(record => record.id === projectId);
	if (!project) throw new Error('That project no longer exists.');
	assertConfigurationEdit(project.calendarConfiguration, configuration, project.name, options);
	return state.projects.map(record => {
		if (record.id !== projectId) return record;
		const next = { ...record, calendarConfiguration: structuredClone(configuration) };
		if (configuration === undefined) delete next.calendarConfiguration;
		return next;
	});
}

export function withSeriesCalendarConfiguration(state: CalendarSettingsState, seriesId: string, configuration: unknown, options?: CalendarEditOptions): SagaSeries[] {
	const series = state.series.find(record => record.id === seriesId);
	if (!series) throw new Error('That Series no longer exists.');
	const after = assertConfigurationEdit(series.calendarConfiguration, configuration, series.name, options);
	const users = state.projects.filter(project => project.seriesId === seriesId && project.useSeriesCalendar === true);
	if (users.length && !activeCalendar(after))
		throw new Error(`${users.map(project => project.name).join(', ')} ${users.length === 1 ? 'uses' : 'use'} the shared calendar; stop using it there before turning it off.`);
	return state.series.map(record => {
		if (record.id !== seriesId) return record;
		const next = { ...record, calendarConfiguration: structuredClone(configuration) };
		if (configuration === undefined) delete next.calendarConfiguration;
		return next;
	});
}

/** Explicit member opt-in/out. Opting in requires a usable shared calendar now; existing Events are never changed. */
export function withProjectUsesSeriesCalendar(state: CalendarSettingsState, projectId: string, use: boolean): SagaProject[] {
	const project = state.projects.find(record => record.id === projectId);
	if (!project) throw new Error('That project no longer exists.');
	if (use) {
		const series = project.seriesId ? state.series.find(record => record.id === project.seriesId) : undefined;
		if (!series) throw new Error(`${project.name} is not in a Series.`);
		if (!activeCalendar(inspectCalendarConfiguration(series.calendarConfiguration)))
			throw new Error(`${series.name} has no usable shared calendar yet.`);
	}
	return state.projects.map(record => {
		if (record.id !== projectId) return record;
		const next = { ...record, useSeriesCalendar: true };
		if (!use) delete (next as Partial<SagaProject>).useSeriesCalendar;
		return next;
	});
}

// ── Series scales and conversions ───────────────────────────────────────────

/** Calendars a Series can convert between: its shared revisions, current members' own revisions and Standard. */
export function seriesCalendarScales(state: CalendarSettingsState, seriesId: string): CalendarScale[] {
	const series = state.series.find(record => record.id === seriesId);
	const scales = new Map<string, CalendarScale>([[STANDARD_GREGORIAN_SCALE.key, STANDARD_GREGORIAN_SCALE]]);
	const add = (raw: unknown) => { for (const calendar of inspectCalendarConfiguration(raw).calendars.values()) if (!scales.has(calendarRefKey(calendar.ref))) scales.set(calendarRefKey(calendar.ref), customCalendarScale(calendar)); };
	if (series) add(series.calendarConfiguration);
	for (const project of state.projects) if (project.seriesId === seriesId) add(project.calendarConfiguration);
	return [...scales.values()];
}

function inspectConversions(stored: unknown, scales: readonly CalendarScale[]): { readable: boolean; conversions: CalendarConversions } {
	const readable = stored === undefined || (isRecord(stored) && stored.version === 1 && Array.isArray(stored.assignments)
		&& Object.keys(stored).every(key => key === 'version' || key === 'assignments'));
	const assignments = readable && isRecord(stored) ? stored.assignments as unknown[] : [];
	return { readable, conversions: buildCalendarConversions(scales, assignments) };
}

function assertConversions(built: { readable: boolean; conversions: CalendarConversions }): void {
	if (!built.readable) throw new Error('Calendar conversions are malformed.');
	const invalid = built.conversions.assignments.find(status => !status.ok);
	if (invalid) throw new Error(invalid.issues[0]?.message ?? 'A calendar conversion is invalid.');
	if (built.conversions.conflicts.length) throw new Error(built.conversions.conflicts[0]!.message);
}

export function inspectSeriesConversions(state: CalendarSettingsState, seriesId: string, raw?: unknown):
	{ readable: boolean; conversions: CalendarConversions } {
	const series = state.series.find(record => record.id === seriesId);
	return inspectConversions(raw === undefined ? series?.calendarConversions : raw, seriesCalendarScales(state, seriesId));
}

/** Saves only a readable, fully valid and consistent assignment set; stored conversions never rewrite Events. */
export function withSeriesCalendarConversions(state: CalendarSettingsState, seriesId: string, conversions: StoredCalendarConversions | undefined): SagaSeries[] {
	if (!state.series.some(record => record.id === seriesId)) throw new Error('That Series no longer exists.');
	if (conversions !== undefined) assertConversions(inspectSeriesConversions(state, seriesId, conversions));
	return state.series.map(record => {
		if (record.id !== seriesId) return record;
		const next = { ...record, calendarConversions: structuredClone(conversions) };
		if (conversions === undefined) delete next.calendarConversions;
		return next;
	});
}

// ── Standalone project conversions ──────────────────────────────────────────

/** Calendars a standalone project's own conversions connect: Standard Gregorian and every valid revision it holds. */
export function projectCalendarScales(state: CalendarSettingsState, projectId: string): CalendarScale[] {
	const project = state.projects.find(record => record.id === projectId);
	const scales = new Map<string, CalendarScale>([[STANDARD_GREGORIAN_SCALE.key, STANDARD_GREGORIAN_SCALE]]);
	for (const calendar of inspectCalendarConfiguration(project?.calendarConfiguration).calendars.values()) scales.set(calendarRefKey(calendar.ref), customCalendarScale(calendar));
	return [...scales.values()];
}

/**
 * Project conversions apply only to a standalone project's own views and are offered only when it has at least
 * two calendars, Standard Gregorian counting as one: any custom calendar besides Standard dates (or already stored
 * conversions, so stored data is never hidden). A Standard-only project has nothing to convert. While the project is a Series
 * member they stay stored but dormant: the Series owns joint conversions, and nothing is copied either way.
 */
export function projectConversionsApplicable(state: CalendarSettingsState, projectId: string): boolean {
	const project = state.projects.find(record => record.id === projectId);
	if (!project || project.seriesId) return false;
	const calendars = new Set([...inspectCalendarConfiguration(project.calendarConfiguration).calendars.values()].map(calendar => calendar.ref.id));
	// Standard Gregorian is always one of the project's calendars (existing or future Standard-dated events).
	return calendars.size + 1 >= 2 || project.calendarConversions !== undefined;
}

export function inspectProjectConversions(state: CalendarSettingsState, projectId: string, raw?: unknown):
	{ readable: boolean; conversions: CalendarConversions } {
	const project = state.projects.find(record => record.id === projectId);
	return inspectConversions(raw === undefined ? project?.calendarConversions : raw, projectCalendarScales(state, projectId));
}

/** Saves a standalone project's conversions under the same rules as Series conversions. */
export function withProjectCalendarConversions(state: CalendarSettingsState, projectId: string, conversions: StoredCalendarConversions | undefined): SagaProject[] {
	const project = state.projects.find(record => record.id === projectId);
	if (!project) throw new Error('That project no longer exists.');
	if (conversions !== undefined) {
		if (project.seriesId) throw new Error(`${project.name} is in a Series; its Series owns calendar conversions.`);
		assertConversions(inspectProjectConversions(state, projectId, conversions));
	}
	return state.projects.map(record => {
		if (record.id !== projectId) return record;
		const next = { ...record, calendarConversions: structuredClone(conversions) };
		if (conversions === undefined) delete next.calendarConversions;
		return next;
	});
}

// ── Joint chronology views ──────────────────────────────────────────────────

/**
 * The scales and conversions a project or Series World view reads its Events on: a Series (and a member's own
 * project view) uses the Series's scales and assignments, a standalone project its own (project conversions stay
 * dormant while it is a member). `extra` adds calendars its Events are pinned to that the owner no longer holds
 * (a former shared or archived revision): they join a scale only through an identity with a proven-compatible
 * revision or an assignment, never by name. Unreadable stored conversions convert nothing.
 */
export function ownerCalendarConversions(state: CalendarSettingsState, owner: { kind: 'project' | 'series'; id: string }, extra: readonly CompiledCalendar[] = []):
	{ scales: CalendarScale[]; readable: boolean; conversions: CalendarConversions } {
	const project = owner.kind === 'project' ? state.projects.find(record => record.id === owner.id) : undefined;
	const seriesId = owner.kind === 'series' ? owner.id : project?.seriesId ?? null;
	const series = seriesId ? state.series.find(record => record.id === seriesId) : undefined;
	const base = seriesId ? seriesCalendarScales(state, seriesId) : projectCalendarScales(state, owner.id);
	const scales = new Map(base.map(scale => [scale.key, scale] as const));
	for (const calendar of extra) if (!scales.has(calendarRefKey(calendar.ref))) scales.set(calendarRefKey(calendar.ref), customCalendarScale(calendar));
	const list = [...scales.values()];
	const built = inspectConversions(seriesId ? series?.calendarConversions : project?.calendarConversions, list);
	return { scales: list, ...built };
}

// ── Per-Event calendar changes ──────────────────────────────────────────────

/**
 * Calendars a project's Events can be written in: the latest valid revision of each of its own calendars and,
 * for a Series member, the Series's usable shared calendar. Standard dates are always available separately.
 */
export function projectEventCalendars(state: CalendarSettingsState, projectId: string): CompiledCalendar[] {
	const project = state.projects.find(record => record.id === projectId);
	if (!project) return [];
	const latest = new Map<string, CompiledCalendar>();
	for (const calendar of inspectCalendarConfiguration(project.calendarConfiguration).calendars.values()) {
		const current = latest.get(calendar.ref.id);
		if (!current || calendar.ref.revision > current.ref.revision) latest.set(calendar.ref.id, calendar);
	}
	const series = project.seriesId ? state.series.find(record => record.id === project.seriesId) : undefined;
	const shared = series ? activeCalendar(inspectCalendarConfiguration(series.calendarConfiguration)) : null;
	if (shared) latest.set(shared.ref.id, shared);
	return [...latest.values()];
}

/**
 * The exact conversion between two calendars for one project's Events: a Series member uses its Series's
 * conversions, a standalone project its own. Identical revisions of one calendar always connect.
 */
export function projectCalendarTransform(state: CalendarSettingsState, projectId: string, from: CalendarRef, to: CalendarRef):
	ReturnType<CalendarConversions['transform']> {
	const project = state.projects.find(record => record.id === projectId);
	if (!project) return { ok: false, reason: 'unknown-calendar', message: 'That project no longer exists.' };
	const { conversions } = project.seriesId ? inspectSeriesConversions(state, project.seriesId) : inspectProjectConversions(state, projectId);
	return conversions.transform(from, to);
}
