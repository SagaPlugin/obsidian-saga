import { travelReference } from './timeline-travel';
import { TRAVEL_MODES, paceTires, travelPace, type BuiltInMode, type EnduranceValues, type TravelChoice } from './timeline-travel-endurance';
import type { TimelineEventItem } from './timeline-view-model';

/** Authored transportation of a journey, on its destination Event. No time, distance, map or route is ever saved. */
export const TIMELINE_TRANSPORTATION_PROPERTY = 'saga-journey-travel';
export type TransportationRecord = { version: 1; character: string; source: string; sourceLocation: string; destinationLocation: string } & TravelChoice;
export const TRANSPORTATION_LIMITS = { records: 256, speedMin: .01, speedMax: 2_000_000_000, hoursMin: .5, hoursMax: 1000, restMax: 365, name: 60 } as const;

export function transportationPropertyValue(values: Record<string, unknown>): unknown {
	const matches = Object.keys(values).filter(key => key.toLowerCase() === TIMELINE_TRANSPORTATION_PROPERTY);
	return matches.length > 1 ? { invalid: 'Competing transportation property keys' } : values[matches[0] ?? TIMELINE_TRANSPORTATION_PROPERTY];
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const within = (value: unknown, min: number, max: number): boolean => typeof value === 'number' && Number.isFinite(value) && value >= min && value <= max;
const isLink = (value: unknown): boolean => typeof value === 'string' && travelReference(value, '', target => target) !== null;
const exactKeys = (value: Record<string, unknown>, keys: readonly string[]): boolean => Object.keys(value).length === keys.length && keys.every(key => Object.prototype.hasOwnProperty.call(value, key));
export const validTransportationName = (value: unknown): boolean => typeof value === 'string' && !!value && value === value.trim()
	&& value.length <= TRANSPORTATION_LIMITS.name && !/\p{Cc}|\[\[/u.test(value);

function validEndurance(value: unknown, custom: boolean, tires: boolean): boolean {
	if (value === 'tireless') return !custom;
	if (!isRecord(value)) return false;
	const limits = TRANSPORTATION_LIMITS, keys = Object.keys(value);
	if (!keys.length || keys.some(key => key !== 'paceMaintained' && key !== 'hoursPerDay' && key !== 'restEvery')) return false;
	if (custom && value.hoursPerDay === undefined) return false;
	if ('paceMaintained' in value && (!tires || !within(value.paceMaintained, 0, 100))) return false;
	if ('hoursPerDay' in value && !within(value.hoursPerDay, limits.hoursMin, limits.hoursMax)) return false;
	return !('restEvery' in value) || (Number.isInteger(value.restEvery) && within(value.restEvery, 0, limits.restMax));
}
function validRow(row: unknown): boolean {
	if (!isRecord(row) || row.version !== 1 || ![row.character, row.source, row.sourceLocation, row.destinationLocation].every(isLink)) return false;
	const common = ['version', 'character', 'source', 'sourceLocation', 'destinationLocation', 'mode', ...('endurance' in row ? ['endurance'] : [])];
	if (row.mode === 'custom') {
		return exactKeys(row, [...common, 'name', 'speedKmh']) && validTransportationName(row.name)
			&& within(row.speedKmh, TRANSPORTATION_LIMITS.speedMin, TRANSPORTATION_LIMITS.speedMax)
			&& (!('endurance' in row) || validEndurance(row.endurance, true, false));
	}
	if (typeof row.mode !== 'string' || !Object.prototype.hasOwnProperty.call(TRAVEL_MODES, row.mode) || typeof row.pace !== 'string' || !exactKeys(row, [...common, 'pace'])) return false;
	const pace = travelPace(row.mode as BuiltInMode, row.pace);
	return !!pace && (!('endurance' in row) || validEndurance(row.endurance, false, paceTires(pace)));
}

/** Malformed authored data is kept and disclosed, never normalized or partly used. */
export function readTransportation(value: unknown): { records: TransportationRecord[]; error: string } {
	if (value === undefined) return { records: [], error: '' };
	if (!Array.isArray(value) || value.length > TRANSPORTATION_LIMITS.records || !value.every(validRow)) {
		return { records: [], error: 'Needs review: invalid saga-journey-travel metadata. Open the Event note to repair it; authored data was preserved.' };
	}
	return { records: value as TransportationRecord[], error: '' };
}

/** A journey's map-independent identity, as `TimelineJourney` and `JourneyIdentity` both supply it. */
export interface TransportationSubject {
	character: string | null; source: string; destination: string;
	sourceLocation: string | null; destinationLocation: string | null;
	assignable: boolean;
}
export type TransportationMatch =
	| { state: 'none' }
	| { state: 'set'; record: TransportationRecord }
	| { state: 'locations-changed' | 'other-start' | 'review'; records: readonly TransportationRecord[]; reason: string };

export function matchTransportation(value: unknown, subject: TransportationSubject, resolve: (target: string, source: string) => string | null,
	/** A caller matching many journeys passes one that parses each Event's value once. */
	parse: typeof readTransportation = readTransportation): TransportationMatch {
	const read = parse(value);
	if (read.error) return { state: 'review', records: [], reason: read.error };
	const at = (link: string) => travelReference(link, subject.destination, resolve);
	const own = read.records.filter(record => at(record.character) === subject.character);
	if (!own.length) return { state: 'none' };
	if (!subject.assignable) return { state: 'review', records: own, reason: 'Several Events confirm a stop, so this setting no longer names one journey.' };
	const exact = own.filter(record => at(record.source) === subject.source);
	if (exact.length > 1) return { state: 'review', records: exact, reason: 'Transportation is set more than once for this journey.' };
	const record = exact[0];
	if (!record) {
		return own.some(item => !at(item.source))
			? { state: 'review', records: own, reason: 'The Event this transportation starts from no longer resolves.' }
			: { state: 'other-start', records: own, reason: 'Transportation is set for a different start event.' };
	}
	if (at(record.sourceLocation) !== subject.sourceLocation || at(record.destinationLocation) !== subject.destinationLocation) {
		return { state: 'locations-changed', records: [record], reason: 'A Location of this journey changed after its transportation was set.' };
	}
	return { state: 'set', record };
}

/** Every confirming finish Event is read: agreeing Events leave no single one to hold the record. */
export function journeyTransportation(values: ReadonlyMap<string, unknown>, subject: Omit<TransportationSubject, 'destination'>, destinations: readonly string[],
	resolve: (target: string, source: string) => string | null, parse: typeof readTransportation = readTransportation): { match: TransportationMatch; rows: { event: string; record: TransportationRecord }[]; malformed: boolean } {
	const found = destinations.flatMap(event => {
		const match = matchTransportation(values.get(event), { ...subject, destination: event }, resolve, parse);
		return match.state === 'none' ? [] : [{ event, match }];
	});
	return {
		match: found[0]?.match ?? { state: 'none' },
		rows: found.flatMap(({ event, match }) => ('records' in match ? match.records : [match.record]).map(record => ({ event, record }))),
		malformed: found.some(({ match }) => 'records' in match && !match.records.length),
	};
}

/** A choice alone, in the stored key order; Auto fields are absent. */
export function transportationChoice(value: TravelChoice): TravelChoice {
	let endurance: EnduranceValues | undefined;
	if (typeof value.endurance === 'object') {
		const { paceMaintained, hoursPerDay, restEvery } = value.endurance;
		const stated = { ...paceMaintained === undefined ? {} : { paceMaintained }, ...hoursPerDay === undefined ? {} : { hoursPerDay }, ...restEvery === undefined ? {} : { restEvery } };
		if (Object.keys(stated).length) endurance = stated;
	}
	if (value.mode === 'custom') return { mode: 'custom', name: value.name, speedKmh: value.speedKmh, ...endurance ? { endurance } : {} };
	const set = value.endurance === 'tireless' ? 'tireless' as const : endurance;
	return { mode: value.mode, pace: value.pace, ...set ? { endurance: set } : {} };
}

/** The owner's distinct custom modes, read from its Events: there is no catalog to manage. */
export function customTravelModes(values: Iterable<unknown>): Extract<TravelChoice, { mode: 'custom' }>[] {
	const found = new Map<string, Extract<TravelChoice, { mode: 'custom' }>>();
	for (const value of values) for (const record of readTransportation(value).records) {
		const choice = transportationChoice(record);
		if (choice.mode !== 'custom') continue;
		const key = JSON.stringify([choice.name.toLocaleLowerCase(), choice.speedKmh, choice.endurance ?? null]);
		if (!found.has(key)) found.set(key, choice);
	}
	return [...found.values()].sort((a, b) => a.name.localeCompare(b.name, undefined, { sensitivity: 'base', numeric: true }) || a.speedKmh - b.speedKmh);
}

/** Judged from the two Events' facts alone, never from an open map's journeys: most journeys aren't on most maps. */
export function brokenTransportation(value: unknown, event: TimelineEventItem, find: (path: string) => TimelineEventItem | undefined,
	resolve: (target: string, source: string) => string | null): { record: TransportationRecord; reason: string }[] {
	return readTransportation(value).records.flatMap(record => {
		const at = (link: string) => travelReference(link, event.path, resolve);
		const character = at(record.character), sourcePath = at(record.source), source = sourcePath ? find(sourcePath) : undefined;
		const has = (item: TimelineEventItem) => !!character && item.characters.some(own => own.path === character);
		const same = (link: string, item: TimelineEventItem) => { const path = at(link); return !!path && path === item.location?.path; };
		const reason = !has(event) ? 'Its Character is not in this Event.'
			: !source ? 'The Event it starts from is not in this Timeline.'
			: !has(source) ? 'Its Character is not in the Event it starts from.'
			: !same(record.sourceLocation, source) || !same(record.destinationLocation, event) ? 'A Location changed after it was set.' : '';
		return reason ? [{ record, reason }] : [];
	});
}
