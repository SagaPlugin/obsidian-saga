/**
 * Custom calendar definitions: strict validation and compilation of a bounded format model. Pure; nothing here
 * reads settings, notes or the clock, and nothing is wired into Standard Gregorian chronology. A definition is
 * either accepted exactly as written or refused with issues — it is never repaired, clamped or reinterpreted.
 * See docs/custom-calendars.md for the model, the practical limits and the reasons for them.
 */

/** Practical limits of the bounded model. Exceeding one refuses the definition; nothing is clamped. */
export const CALENDAR_LIMITS = {
	/** Ordered divisions, largest (top, unbounded) first. */
	divisions: 6,
	/** Named periods in one named division. */
	periods: 100,
	/** Uniform child count of a numbered division, or a named period's child length. */
	count: 10_000,
	/** Optional clock units below the smallest division (e.g. hour → minute). */
	clockUnits: 3,
	/** Count of one clock unit. */
	clockCount: 1_000,
	/** Exact clock ticks in one smallest unit. */
	ticksPerBase: 1_000_000,
	/** Named phases (parts of the smallest unit without exact duration). */
	phases: 24,
	/** Top numbers stay within this distance of the top division's starting number. */
	topRange: 1_000_000,
	/** Exact ticks in one top unit, so that every representable coordinate is a safe integer. */
	ticksPerTop: 9_000_000_000,
	/** A leap cycle's length in top units. */
	leapEvery: 1_000,
	/** Display names and labels. */
	nameLength: 80,
} as const;

export const CALENDAR_SCHEMA = 1;
export const CALENDAR_ID_PATTERN = /^cal-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
/** Stable, human-readable tokens stored in Event notes; they survive display-name changes. */
export const CALENDAR_TOKEN_PATTERN = /^[a-z0-9][a-z0-9-]{0,47}$/u;

/** Event properties reserved for custom date facts (not yet read or written by Saga's Event surfaces). */
export const CALENDAR_EVENT_PROPERTIES = {
	schema: 'saga-calendar-schema',
	calendar: 'saga-calendar',
	revision: 'saga-calendar-revision',
	date: 'saga-calendar-date',
	/** Optional: a duration's end, `division=value` tokens on the same pinned calendar and revision; written only when set. */
	endDate: 'saga-calendar-end-date',
} as const;

export interface CalendarRef { id: string; revision: number; }
export const calendarRefKey = (ref: CalendarRef): string => `${ref.id}@${ref.revision}`;

export interface CalendarPeriodDefinition {
	id: string;
	name: string;
	/** Count of the next (numbered) division inside this period. Required exactly when that division is numbered. */
	length?: number;
	/** Child length in leap top units; defaults to `length`. */
	leapLength?: number;
	/** Present only in leap top units (a structural insertion). */
	leapOnly?: boolean;
}

export interface CalendarDivisionDefinition {
	id: string;
	name: string;
	kind: 'numbered' | 'named';
	/** First number of a numbered division (the top division's number at coordinate 0). Default 1. */
	start?: number;
	/** Uniform count per parent of a numbered lower division whose parent is not named. */
	count?: number;
	/** Named division's period sequence, repeated in every parent unit. */
	periods?: CalendarPeriodDefinition[];
	/** Numbered division label: `Name 3` (default) or `3`. */
	label?: 'name-number' | 'number';
}

export interface CalendarClockUnitDefinition { id: string; name: string; count: number; }
export interface CalendarPhaseDefinition { id: string; name: string; }

export interface CalendarDefinition {
	schema: 1;
	id: string;
	revision: number;
	name: string;
	divisions: CalendarDivisionDefinition[];
	/** One leap cycle on top numbers: a top unit is a leap unit when (number − at) is divisible by `every`. */
	leap?: { every: number; at: number };
	time?: { clock?: CalendarClockUnitDefinition[]; phases?: CalendarPhaseDefinition[] };
	format?: { order?: 'largest-first' | 'smallest-first'; separator?: string };
}

export interface CalendarIssue { path: string; code: string; message: string; }

export interface CompiledPeriod {
	id: string; name: string; index: number;
	/** Child count in [normal, leap] top units, or null when the child division is named or this is the smallest. */
	childCount: readonly [number, number] | null;
	leapOnly: boolean;
	/** Length in ticks in [normal, leap] top units. */
	ticks: readonly [number, number];
}

export interface CompiledLevel {
	index: number;
	id: string; name: string;
	kind: 'numbered' | 'named';
	start: number;
	label: 'name-number' | 'number';
	/** Uniform count (numbered lower division under a non-named parent). */
	count: number | null;
	periods: readonly CompiledPeriod[];
	/** Active period indexes in [normal, leap] units, and their tick prefix sums (named divisions). */
	active: readonly [readonly number[], readonly number[]];
	offsets: readonly [readonly number[], readonly number[]];
	/** Tick length of every unit of a numbered division in [normal, leap] top units. */
	unitTicks: readonly [number, number];
	/** Tick length when every unit at this level has the same length, else null (variable or leap-dependent). */
	fixedTicks: number | null;
	/** Average tick length in a normal top unit (presentation only: tick spacing). */
	averageTicks: number;
	/** Largest number of these units in one parent, for tick step choice. */
	maxPerParent: number;
}

export interface CompiledClockUnit { id: string; name: string; count: number; ticks: number; }

export interface CompiledCalendar {
	ref: CalendarRef;
	name: string;
	definition: CalendarDefinition;
	levels: readonly CompiledLevel[];
	leap: { every: number; at: number } | null;
	clock: readonly CompiledClockUnit[];
	phases: readonly CalendarPhaseDefinition[];
	ticksPerBase: number;
	/** Top unit tick lengths [normal, leap]. */
	topTicks: readonly [number, number];
	topMin: number; topMax: number;
	/**
	 * Top numbering that starts at 1 or higher has no 0: counting back from 1 goes to −1 (owner decision). Arithmetic
	 * runs on a continuous index (`topIndex`), numbers stay as written. A start of 0 or below keeps 0 as chosen.
	 */
	skipZero: boolean;
	/** Representable tick range [minTicks, maxTicks] (top units topMin..topMax). */
	minTicks: number; maxTicks: number;
	order: 'largest-first' | 'smallest-first';
	separator: string;
	/** Arithmetic identity: tokens, structure, numbering, leap and clock; excludes cosmetic names/format. */
	signature: string;
}

export type CalendarValidation = { ok: true; calendar: CompiledCalendar } | { ok: false; issues: CalendarIssue[] };

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const isInt = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);

class Issues {
	readonly list: CalendarIssue[] = [];
	add(path: string, code: string, message: string): void { this.list.push({ path, code, message }); }
	keys(value: Record<string, unknown>, path: string, allowed: readonly string[]): void {
		for (const key of Object.keys(value)) if (!allowed.includes(key))
			this.add(path ? `${path}.${key}` : key, 'unsupported-field', `"${key}" is not a supported calendar rule.`);
	}
	name(value: unknown, path: string): string {
		if (typeof value !== 'string' || !value.trim() || value !== value.trim() || value.length > CALENDAR_LIMITS.nameLength) {
			this.add(path, 'invalid-name', `Use a non-empty name of at most ${CALENDAR_LIMITS.nameLength} characters without surrounding spaces.`);
			return '';
		}
		return value;
	}
	token(value: unknown, path: string, seen: Set<string>): string {
		if (typeof value !== 'string' || !CALENDAR_TOKEN_PATTERN.test(value)) {
			this.add(path, 'invalid-token', 'Use a lowercase identifier of letters, digits and hyphens.');
			return '';
		}
		if (seen.has(value)) this.add(path, 'duplicate-token', `"${value}" is used twice.`);
		seen.add(value);
		return value;
	}
	count(value: unknown, path: string, max: number, what: string): number | null {
		if (!isInt(value) || value < 1 || value > max) { this.add(path, 'invalid-count', `${what} must be a whole number from 1 to ${max}.`); return null; }
		return value;
	}
}

function deepFreeze<T>(value: T): T {
	if (typeof value === 'object' && value !== null) { for (const child of Object.values(value)) deepFreeze(child); Object.freeze(value); }
	return value;
}

/**
 * Validates and compiles a raw definition. Unknown fields, unsupported rules, incomplete structure and anything
 * whose arithmetic would leave the exact safe-integer range are refused with issues; the input is not modified.
 */
export function compileCalendarDefinition(raw: unknown): CalendarValidation {
	const issues = new Issues();
	if (!isRecord(raw)) return { ok: false, issues: [{ path: '', code: 'invalid-definition', message: 'A calendar definition must be an object.' }] };
	issues.keys(raw, '', ['schema', 'id', 'revision', 'name', 'divisions', 'leap', 'time', 'format']);
	if (raw.schema !== CALENDAR_SCHEMA) issues.add('schema', 'unsupported-schema', `Calendar schema ${String(raw.schema)} is not supported.`);
	if (typeof raw.id !== 'string' || !CALENDAR_ID_PATTERN.test(raw.id)) issues.add('id', 'invalid-id', 'A calendar ID is "cal-" followed by a lowercase UUID.');
	if (!isInt(raw.revision) || raw.revision < 1 || raw.revision > 1_000_000) issues.add('revision', 'invalid-revision', 'A revision is a whole number from 1 to 1000000.');
	const name = issues.name(raw.name, 'name');

	let leap: { every: number; at: number } | null = null;
	if (raw.leap !== undefined) {
		if (!isRecord(raw.leap)) issues.add('leap', 'invalid-leap', 'A leap rule names a cycle length and a leap position.');
		else {
			issues.keys(raw.leap, 'leap', ['every', 'at']);
			const every = issues.count(raw.leap.every, 'leap.every', CALENDAR_LIMITS.leapEvery, 'The leap cycle');
			if (every !== null && every < 2) issues.add('leap.every', 'invalid-leap', 'A leap cycle repeats at least every 2 top units.');
			if (!isInt(raw.leap.at)) issues.add('leap.at', 'invalid-leap', 'The leap position is a whole top-unit number.');
			else if (every !== null) leap = { every, at: raw.leap.at };
		}
	}

	// Time: optional clock (exact ticks) and phases (ordered parts without duration).
	const clockDefs: CalendarClockUnitDefinition[] = [], phases: CalendarPhaseDefinition[] = [];
	if (raw.time !== undefined) {
		if (!isRecord(raw.time)) issues.add('time', 'invalid-time', 'Time settings must be an object.');
		else {
			issues.keys(raw.time, 'time', ['clock', 'phases']);
			const tokens = new Set<string>();
			if (raw.time.clock !== undefined) {
				if (!Array.isArray(raw.time.clock) || !raw.time.clock.length || raw.time.clock.length > CALENDAR_LIMITS.clockUnits)
					issues.add('time.clock', 'invalid-clock', `A clock has 1 to ${CALENDAR_LIMITS.clockUnits} units.`);
				else raw.time.clock.forEach((unit: unknown, i) => {
					const path = `time.clock.${i}`;
					if (!isRecord(unit)) { issues.add(path, 'invalid-clock', 'A clock unit must be an object.'); return; }
					issues.keys(unit, path, ['id', 'name', 'count']);
					const id = issues.token(unit.id, `${path}.id`, tokens), unitName = issues.name(unit.name, `${path}.name`);
					const count = issues.count(unit.count, `${path}.count`, CALENDAR_LIMITS.clockCount, 'A clock unit count');
					if (count !== null && count < 2) issues.add(`${path}.count`, 'invalid-count', 'A clock unit divides its parent into at least 2 parts.');
					clockDefs.push({ id, name: unitName, count: count ?? 1 });
				});
			}
			if (raw.time.phases !== undefined) {
				if (!Array.isArray(raw.time.phases) || !raw.time.phases.length || raw.time.phases.length > CALENDAR_LIMITS.phases)
					issues.add('time.phases', 'invalid-phases', `Phases list 1 to ${CALENDAR_LIMITS.phases} named parts.`);
				else raw.time.phases.forEach((phase: unknown, i) => {
					const path = `time.phases.${i}`;
					if (!isRecord(phase)) { issues.add(path, 'invalid-phase', 'A phase must be an object.'); return; }
					issues.keys(phase, path, ['id', 'name']);
					phases.push({ id: issues.token(phase.id, `${path}.id`, tokens), name: issues.name(phase.name, `${path}.name`) });
				});
			}
		}
	}
	const ticksPerBase = clockDefs.reduce((product, unit) => product * unit.count, 1);
	if (ticksPerBase > CALENDAR_LIMITS.ticksPerBase) issues.add('time.clock', 'too-large', `A clock may have at most ${CALENDAR_LIMITS.ticksPerBase} exact positions in one smallest unit.`);

	let order: 'largest-first' | 'smallest-first' = 'largest-first', separator = ', ';
	if (raw.format !== undefined) {
		if (!isRecord(raw.format)) issues.add('format', 'invalid-format', 'Format settings must be an object.');
		else {
			issues.keys(raw.format, 'format', ['order', 'separator']);
			if (raw.format.order !== undefined) {
				if (raw.format.order === 'largest-first' || raw.format.order === 'smallest-first') order = raw.format.order;
				else issues.add('format.order', 'invalid-format', 'Order is largest-first or smallest-first.');
			}
			if (raw.format.separator !== undefined) {
				if (typeof raw.format.separator === 'string' && raw.format.separator.length >= 1 && raw.format.separator.length <= 3) separator = raw.format.separator;
				else issues.add('format.separator', 'invalid-format', 'A separator has 1 to 3 characters.');
			}
		}
	}

	// Divisions: structure checks first; arithmetic only for a structurally valid definition.
	interface DraftLevel { id: string; name: string; kind: 'numbered' | 'named'; start: number; count: number | null; label: 'name-number' | 'number';
		periods: { id: string; name: string; length: number | null; leapLength: number | null; leapOnly: boolean }[]; }
	const drafts: DraftLevel[] = [];
	if (!Array.isArray(raw.divisions) || !raw.divisions.length || raw.divisions.length > CALENDAR_LIMITS.divisions) {
		issues.add('divisions', 'invalid-divisions', `A calendar has 1 to ${CALENDAR_LIMITS.divisions} divisions.`);
	} else {
		const divisionTokens = new Set<string>();
		raw.divisions.forEach((division: unknown, i) => {
			const path = `divisions.${i}`;
			if (!isRecord(division)) { issues.add(path, 'invalid-division', 'A division must be an object.'); return; }
			issues.keys(division, path, ['id', 'name', 'kind', 'start', 'count', 'periods', 'label']);
			const draft: DraftLevel = { id: issues.token(division.id, `${path}.id`, divisionTokens), name: issues.name(division.name, `${path}.name`),
				kind: 'numbered', start: 1, count: null, label: 'name-number', periods: [] };
			if (division.kind !== 'numbered' && division.kind !== 'named') issues.add(`${path}.kind`, 'invalid-kind', 'A division is numbered or named.');
			else draft.kind = division.kind;
			if (division.label !== undefined) {
				if (draft.kind !== 'numbered' || (division.label !== 'name-number' && division.label !== 'number')) issues.add(`${path}.label`, 'invalid-format', 'Only a numbered division chooses name-number or number labels.');
				else draft.label = division.label;
			}
			if (draft.kind === 'numbered') {
				if (division.periods !== undefined) issues.add(`${path}.periods`, 'unsupported-field', 'A numbered division has no named periods.');
				if (division.start !== undefined) {
					if (!isInt(division.start) || Math.abs(division.start) > 1_000_000_000) issues.add(`${path}.start`, 'invalid-start', 'A starting number is a whole number.');
					else draft.start = division.start;
				}
				if (division.count !== undefined) draft.count = issues.count(division.count, `${path}.count`, CALENDAR_LIMITS.count, 'A division count');
			} else {
				if (division.start !== undefined || division.count !== undefined) issues.add(path, 'unsupported-field', 'A named division takes its count from its periods.');
				if (!Array.isArray(division.periods) || !division.periods.length || division.periods.length > CALENDAR_LIMITS.periods) {
					issues.add(`${path}.periods`, 'invalid-periods', `A named division has 1 to ${CALENDAR_LIMITS.periods} periods.`);
				} else {
					const periodTokens = new Set<string>();
					division.periods.forEach((period: unknown, j) => {
						const periodPath = `${path}.periods.${j}`;
						if (!isRecord(period)) { issues.add(periodPath, 'invalid-period', 'A period must be an object.'); return; }
						issues.keys(period, periodPath, ['id', 'name', 'length', 'leapLength', 'leapOnly']);
						const length = period.length === undefined ? null : issues.count(period.length, `${periodPath}.length`, CALENDAR_LIMITS.count, 'A period length');
						const leapLength = period.leapLength === undefined ? null : issues.count(period.leapLength, `${periodPath}.leapLength`, CALENDAR_LIMITS.count, 'A leap length');
						if (period.leapOnly !== undefined && typeof period.leapOnly !== 'boolean') issues.add(`${periodPath}.leapOnly`, 'invalid-leap', 'leapOnly is true or false.');
						const leapOnly = period.leapOnly === true;
						if ((leapOnly || period.leapLength !== undefined) && raw.leap === undefined) issues.add(periodPath, 'missing-leap', 'Leap periods and leap lengths need a calendar leap rule.');
						if (period.leapLength !== undefined && period.length === undefined) issues.add(`${periodPath}.leapLength`, 'invalid-leap', 'A leap length changes an existing length.');
						draft.periods.push({ id: issues.token(period.id, `${periodPath}.id`, periodTokens), name: issues.name(period.name, `${periodPath}.name`), length, leapLength, leapOnly });
					});
					if (draft.periods.length && draft.periods.every(period => period.leapOnly)) issues.add(`${path}.periods`, 'invalid-periods', 'At least one period occurs in every parent.');
				}
			}
			drafts.push(draft);
		});
		// Relationships between consecutive divisions: every count must be known; no defaults are invented.
		drafts.forEach((draft, i) => {
			const parent = drafts[i - 1], child = drafts[i + 1], path = `divisions.${i}`;
			if (i === 0) {
				if (draft.kind !== 'numbered') issues.add(`${path}.kind`, 'invalid-top', 'The top division is numbered; its units continue without end.');
				if (draft.count !== null) issues.add(`${path}.count`, 'unsupported-field', 'The top division has no count.');
			} else if (draft.kind === 'numbered') {
				if (parent?.kind === 'named') {
					if (draft.count !== null) issues.add(`${path}.count`, 'unsupported-field', `Its count comes from each ${parent.name || 'parent'} period's length.`);
				} else if (draft.count === null) issues.add(`${path}.count`, 'missing-count', 'Give how many of these are in each parent unit.');
			}
			if (draft.kind === 'named') {
				const needsLength = child?.kind === 'numbered';
				draft.periods.forEach((period, j) => {
					if (needsLength && period.length === null) issues.add(`${path}.periods.${j}.length`, 'missing-length', `Give how many ${child.name || 'child units'} this period has.`);
					if (!needsLength && period.length !== null) issues.add(`${path}.periods.${j}.length`, 'unsupported-field', 'Only a period followed by a numbered division has a length.');
				});
			}
		});
	}
	if (issues.list.length) return { ok: false, issues: issues.list };

	// Arithmetic, bottom-up, in exact safe integers. Index 0 = normal top unit, 1 = leap top unit.
	const levels: CompiledLevel[] = new Array<CompiledLevel>(drafts.length);
	let childTicks: readonly [number, number] = [ticksPerBase, ticksPerBase];
	let childPeriods: readonly CompiledPeriod[] | null = null, childLevel: CompiledLevel | null = null;
	const safe = (n: number) => Number.isSafeInteger(n) && n <= CALENDAR_LIMITS.ticksPerTop;
	for (let i = drafts.length - 1; i >= 0; i--) {
		const draft = drafts[i]!;
		// Tick length of one unit of this level containing `children` child units (numbered child) or the child's whole named sequence.
		const measure = (childCount: readonly [number, number] | null): [number, number] => {
			if (!childLevel) return [ticksPerBase, ticksPerBase];
			if (childLevel.kind === 'named') return [0, 1].map(leapIndex => childLevel!.active[leapIndex]!.reduce((sum, p) => sum + childPeriods![p]!.ticks[leapIndex]!, 0)) as [number, number];
			const count = childCount ?? [childLevel.count!, childLevel.count!];
			return [count[0] * childTicks[0], count[1] * childTicks[1]];
		};
		let level: CompiledLevel;
		if (draft.kind === 'named') {
			const periods: CompiledPeriod[] = draft.periods.map((period, index) => {
				const childCount: readonly [number, number] | null = period.length === null ? null : [period.length, period.leapLength ?? period.length];
				return { id: period.id, name: period.name, index, childCount, leapOnly: period.leapOnly, ticks: measure(childCount) };
			});
			const active = [periods.filter(period => !period.leapOnly).map(period => period.index), periods.map(period => period.index)] as const;
			const offsets = active.map((indexes, leapIndex) => { let sum = 0; return indexes.map(p => { const at = sum; sum += periods[p]!.ticks[leapIndex]!; return at; }); }) as [number[], number[]];
			const lengths = periods.flatMap(period => leap ? [...period.ticks] : [period.ticks[0]]);
			const normal = active[0].reduce((sum, p) => sum + periods[p]!.ticks[0], 0);
			level = { index: i, id: draft.id, name: draft.name, kind: 'named', start: 1, label: 'name-number', count: null, periods, active, offsets,
				unitTicks: [0, 0], fixedTicks: lengths.every(length => length === lengths[0]) ? lengths[0]! : null,
				averageTicks: normal / active[0].length, maxPerParent: periods.length };
			childPeriods = periods;
		} else {
			const unitTicks = measure(null);
			// A numbered level under a named parent has its count from the parent period; lengths do not depend on it.
			const varies = leap !== null && unitTicks[0] !== unitTicks[1];
			level = { index: i, id: draft.id, name: draft.name, kind: 'numbered', start: draft.start, label: draft.label, count: draft.count, periods: [],
				active: [[], []], offsets: [[], []], unitTicks, fixedTicks: varies ? null : unitTicks[0], averageTicks: unitTicks[0], maxPerParent: draft.count ?? 1 };
			childPeriods = null;
		}
		const ticks = level.kind === 'named' ? level.periods.flatMap(period => [...period.ticks]) : [...level.unitTicks];
		if (!ticks.every(safe) || ticks.some(t => t < 1)) {
			return { ok: false, issues: [{ path: `divisions.${i}`, code: 'too-large', message: `One unit may contain at most ${CALENDAR_LIMITS.ticksPerTop} exact positions; use fewer or smaller divisions or clock units.` }] };
		}
		childTicks = level.unitTicks; childLevel = level; levels[i] = level;
	}
	// Numbered level below a named parent: per-parent maximum count for tick steps, and its average in a normal top unit.
	levels.forEach((level, i) => {
		const parent = levels[i - 1];
		if (level.kind === 'numbered' && parent?.kind === 'named') {
			const counts = parent.periods.map(period => Math.max(...period.childCount!));
			(level as { maxPerParent: number }).maxPerParent = Math.max(...counts);
		}
	});
	const top = levels[0]!;
	const topTicks = top.unitTicks;
	const topMin = top.start - CALENDAR_LIMITS.topRange, topMax = top.start + CALENDAR_LIMITS.topRange;
	const definition = deepFreeze(structuredClone(raw) as unknown as CalendarDefinition);
	const calendar: CompiledCalendar = {
		ref: { id: definition.id, revision: definition.revision }, name, definition, levels, leap,
		clock: clockDefs.map((unit, i) => ({ ...unit, ticks: clockDefs.slice(i + 1).reduce((product, next) => product * next.count, 1) })),
		phases, ticksPerBase, topTicks, topMin, topMax, skipZero: top.start >= 1, minTicks: 0, maxTicks: 0, order, separator, signature: '',
	};
	(calendar as { minTicks: number }).minTicks = -topLeapAwareSpan(calendar, topMin, top.start);
	(calendar as { maxTicks: number }).maxTicks = topLeapAwareSpan(calendar, top.start, topMax + 1);
	(calendar as { signature: string }).signature = calendarSignature(calendar);
	return { ok: true, calendar: deepFreeze(calendar) };
}

/** Number of leap top units with numbers in [from, to). */
export function leapUnitsBetween(leap: { every: number; at: number } | null, from: number, to: number): number {
	if (!leap || to <= from) return 0;
	const below = (n: number) => Math.floor((n - 1 - leap.at) / leap.every);
	return below(to) - below(from);
}

/** Continuous position of a written top number (without a 0 when `skipZero`: −1 sits right before 1). */
export const topIndex = (calendar: Pick<CompiledCalendar, 'skipZero'>, top: number): number => calendar.skipZero && top < 0 ? top + 1 : top;
/** The written top number at a continuous position. */
export const topNumber = (calendar: Pick<CompiledCalendar, 'skipZero'>, index: number): number => calendar.skipZero && index <= 0 ? index - 1 : index;
/** The leap rule's anchor as a position (an anchor of 0 keeps its residue, so positive numbers keep their leap units). */
const leapAnchor = (calendar: Pick<CompiledCalendar, 'skipZero' | 'leap'>): number => calendar.leap!.at < 0 ? topIndex(calendar, calendar.leap!.at) : calendar.leap!.at;

/** Exact ticks from the start of top unit `from` to the start of top unit `to` (from ≤ to; written numbers). */
export function topLeapAwareSpan(calendar: Pick<CompiledCalendar, 'leap' | 'topTicks' | 'skipZero'>, from: number, to: number): number {
	const a = topIndex(calendar, from), b = topIndex(calendar, to);
	const leaps = calendar.leap ? leapUnitsBetween({ every: calendar.leap.every, at: leapAnchor(calendar) }, a, b) : 0;
	return (b - a - leaps) * calendar.topTicks[0] + leaps * calendar.topTicks[1];
}

export const isLeapTopUnit = (calendar: Pick<CompiledCalendar, 'leap' | 'skipZero'>, top: number): boolean =>
	calendar.leap !== null && (((topIndex(calendar, top) - leapAnchor(calendar)) % calendar.leap.every) + calendar.leap.every) % calendar.leap.every === 0;

function calendarSignature(calendar: CompiledCalendar): string {
	return JSON.stringify({
		levels: calendar.levels.map(level => level.kind === 'named'
			? ['named', level.id, level.periods.map(period => [period.id, period.childCount, period.leapOnly])]
			: ['numbered', level.id, level.start, level.count]),
		leap: calendar.leap, clock: calendar.clock.map(unit => [unit.id, unit.count]), phases: calendar.phases.map(phase => phase.id),
	});
}

/**
 * Same stable calendar identity and identical arithmetic: one revision's facts can be read on the other's scale.
 * Equal names, formats or signatures under different calendar IDs never prove compatibility.
 */
export function calendarRevisionsCompatible(left: CompiledCalendar, right: CompiledCalendar): boolean {
	return left.ref.id === right.ref.id && left.signature === right.signature;
}

export type CalendarFactsParse =
	| { kind: 'none' }
	/** `endTokens` only when the Event states a custom End date (a duration); absent = a moment. */
	| { kind: 'custom'; ref: CalendarRef; tokens: readonly string[]; endTokens?: readonly string[] }
	| { kind: 'invalid'; issues: CalendarIssue[] };

/**
 * Reads the reserved Event properties as raw facts. No custom marker → `none` (native Date/Time keep their
 * Gregorian meaning). A complete, well-formed marker set → `custom` (the date list may be empty: undated).
 * Partial, unknown or malformed markers → `invalid`, never a Gregorian fallback. A nonempty native `Date` or
 * `End date` alongside custom facts is conflicting authority and is reported, not resolved by precedence. The end
 * key is optional: the complete set never demands it.
 */
export function parseCalendarEventFacts(frontmatter: Readonly<Record<string, unknown>>): CalendarFactsParse {
	const p = CALENDAR_EVENT_PROPERTIES;
	const present = Object.values(p).filter(key => frontmatter[key] !== undefined && frontmatter[key] !== null);
	if (!present.length) return { kind: 'none' };
	const end = frontmatter[p.endDate] ?? [];
	const issues: CalendarIssue[] = [];
	if (frontmatter[p.schema] !== CALENDAR_SCHEMA) issues.push({ path: p.schema, code: 'unsupported-schema', message: 'Unsupported or missing custom calendar schema.' });
	const id = frontmatter[p.calendar], revision = frontmatter[p.revision], date = frontmatter[p.date] ?? [];
	if (typeof id !== 'string' || !CALENDAR_ID_PATTERN.test(id)) issues.push({ path: p.calendar, code: 'invalid-id', message: 'Missing or malformed calendar reference.' });
	if (!isInt(revision) || revision < 1) issues.push({ path: p.revision, code: 'invalid-revision', message: 'Missing or malformed calendar revision.' });
	if (!Array.isArray(date) || !date.every(token => typeof token === 'string')) issues.push({ path: p.date, code: 'invalid-date', message: 'A custom date is a list of division=value entries.' });
	if (!Array.isArray(end) || !end.every(token => typeof token === 'string')) issues.push({ path: p.endDate, code: 'invalid-date', message: 'A custom end date is a list of division=value entries.' });
	const native = frontmatter.Date;
	if (native !== undefined && native !== null && native !== '') issues.push({ path: 'Date', code: 'conflicting-date', message: 'Both a native Date and a custom calendar date are present; remove one.' });
	const nativeEnd = frontmatter['End date'];
	if (nativeEnd !== undefined && nativeEnd !== null && nativeEnd !== '') issues.push({ path: 'End date', code: 'conflicting-date', message: 'Both a native End date and a custom calendar date are present; remove one.' });
	if (issues.length) return { kind: 'invalid', issues };
	return { kind: 'custom', ref: { id: id as string, revision: revision as number }, tokens: date as string[], ...(end as string[]).length ? { endTokens: end as string[] } : {} };
}
