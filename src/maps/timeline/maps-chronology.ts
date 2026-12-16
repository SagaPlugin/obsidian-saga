import type { TimelineEventItem, TimelineMode, TimelineRef } from '../../timeline/timeline-view-model';

import { chronologyDateText, confirmedOrder, type NarrativeScope, type ChronologyEvent, type TimelineCursorStep } from '../../timeline/timeline-chronology';
export { chronologyEvent as mapsEvent, confirmedOrder } from '../../timeline/timeline-chronology';
export type { NarrativeScope } from '../../timeline/timeline-chronology';
export type MapsEvent = ChronologyEvent;
export type MapsAnchor = TimelineCursorStep;
export interface MapsBeat { events: MapsEvent[]; scope: NarrativeScope; location: TimelineRef | null; reason: string; unordered?: boolean; }
export interface CharacterHistory { character: TimelineRef; beats: MapsBeat[]; unpositioned: MapsEvent[]; }
export interface MapsHistory { mode: TimelineMode; characters: CharacterHistory[]; anchors: MapsAnchor[]; }
export interface CharacterState { character: TimelineRef; location: TimelineRef | null; confirming: TimelineEventItem[]; pending: TimelineEventItem[]; lastConfirmed: boolean; reason: string; }

function phaseBeats(events: MapsEvent[], mode: TimelineMode): MapsBeat[] {
	const describe = (group: MapsEvent[]): MapsBeat => {
		const scopes = group.map(event => event[mode]!);
		const locations = new Map(group.map(item => [item.event.location!.key, item.event.location!]));
		const mixed = new Set(scopes.map(scope => scope.key)).size > 1;
		return { events: group, scope: { ...scopes[0]!, start: Math.min(...scopes.map(scope => scope.start)), end: Math.max(...scopes.map(scope => scope.end)) },
			location: locations.size === 1 ? [...locations.values()][0]! : null,
			reason: locations.size === 1 ? '' : mixed ? 'Overlapping date or Chapter/Scene scopes do not establish Location order.' : 'Different Locations lack consistent distinct Time/Event order.' };
	};
	const orderedGroups = (group: MapsEvent[]): MapsBeat[] => {
		const unknown: MapsEvent[] = [];
		const byOrder = new Map<number, MapsEvent[]>();
		for (const item of group) {
			const key = item.event.groupOrder;
			if (key === null || !Number.isFinite(key)) { unknown.push(item); continue; }
			const bucket = byOrder.get(key) ?? []; bucket.push(item); byOrder.set(key, bucket);
		}
		// An unordered peer does not erase a distinct explicit-order chain. Its position relative to that chain stays unknown.
		if (unknown.length && byOrder.size < 2) return [describe(group)];
		const ordered = [...byOrder].sort(([a], [b]) => a - b).map(([, bucket]) => describe(bucket));
		return unknown.length ? [{ ...describe(unknown), unordered: true, reason: 'Event order is missing or invalid; its position relative to the explicit-order events is unknown.' }, ...ordered] : ordered;
	};
	const sameScope = events.every(item => item[mode]!.key === events[0]![mode]!.key);
	// Common large same-Scene/day/coarse-scope runs have a total order or one tie; avoid a quadratic graph for them.
	if (sameScope && (mode === 'manuscript' || events[0]!.world!.precision !== 'day' || new Set(events.flatMap(item => item.event.dayPart === null ? [] : [item.event.dayPart])).size <= 1))
		return orderedGroups(events);
	if (sameScope && events.every(item => item.event.dayPart !== null)) {
		const byTime = new Map<number, MapsEvent[]>();
		for (const item of events) { const key = item.event.dayPart!; const bucket = byTime.get(key) ?? []; bucket.push(item); byTime.set(key, bucket); }
		return [...byTime].sort(([a], [b]) => a - b).flatMap(([, bucket]) => orderedGroups(bucket));
	}
	// Collapse incomparability, then order only components supported by every cross-component relation.
	const parents = events.map((_, index) => index);
	const root = (index: number): number => parents[index] === index ? index : parents[index] = root(parents[index]!);
	let components = events.length;
	pairs: for (let a = 0; a < events.length; a++) for (let b = a + 1; b < events.length; b++) {
		if (components === 1) break pairs;
		const left = root(a), right = root(b);
		if (left !== right && confirmedOrder(events[a]!, events[b]!, mode) === null) { parents[right] = left; components--; }
	}
	const groups = new Map<number, MapsEvent[]>();
	events.forEach((event, index) => { const id = root(index), bucket = groups.get(id) ?? []; bucket.push(event); groups.set(id, bucket); });
	const remaining = [...groups.values()], ordered: MapsEvent[][] = [];
	while (remaining.length) {
		const index = remaining.findIndex(group => remaining.every(other => other === group || group.every(a => other.every(b => confirmedOrder(a, b, mode) === -1))));
		if (index < 0) { ordered.push(remaining.flat()); break; } // Contradictory Time/order relations: never choose an arbitrary winner.
		ordered.push(remaining.splice(index, 1)[0]!);
	}
	return ordered.map(describe);
}

/** History is built once per semantic input/mode/filter change. Numeric sorting here only finds interval overlaps. */
export function buildMapsHistory(events: readonly MapsEvent[], mode: TimelineMode, projectId = ''): MapsHistory {
	const byCharacter = new Map<string, { character: TimelineRef; events: MapsEvent[] }>();
	for (const item of events) {
		if (!item.event.location || (projectId && item.event.project?.id !== projectId)) continue;
		for (const character of item.event.characters) {
			if (!character.path) continue;
			let record = byCharacter.get(character.key); if (!record) { record = { character, events: [] }; byCharacter.set(character.key, record); }
			record.events.push(item);
		}
	}
	const anchors = new Map<string, MapsAnchor>();
	const characters = [...byCharacter.values()].map(({ character, events: own }): CharacterHistory => {
		const placed = own.filter(event => event[mode]).sort((a, b) => a[mode]!.start - b[mode]!.start);
		const phases: MapsEvent[][] = []; let end = -Infinity;
		for (const event of placed) {
			const scope = event[mode]!;
			if (scope.start >= end) phases.push([]);
			phases[phases.length - 1]!.push(event); end = Math.max(end, scope.end);
		}
		const beats = phases.flatMap(phase => phaseBeats(phase, mode));
		for (const beat of beats) {
			const scope = beat.scope;
			// A duration (`period`) is a coarse span like a month or year: Within/After, never an exact moment at its start.
			if (scope.precision === 'month' || scope.precision === 'year' || scope.precision === 'period' || scope.precision === 'chapter' || beat.events.some(event => event[mode]!.key !== scope.key)) {
				for (const at of [scope.start, scope.end]) anchors.set(`at:${at}`, { at, label: `${at === scope.start ? 'Within' : 'After'} ${beat.events.map(item => mode === 'world' ? chronologyDateText(item.event) : `Chapter ${item.event.chapter}`).join(' / ')}` });
			} else {
				// Each exact event remains reachable. Scrub steps do not split the semantic ambiguity beat.
				for (const item of beat.events) {
					const at = item[mode]!.start + (mode === 'world' ? item.event.dayPart ?? 0 : 0), key = `event:${item.event.path}`;
					const ambiguous = !!beat.unordered || !beat.location || !!anchors.get(key)?.ambiguous;
					anchors.set(key, { at, event: item.event.path, anchor: item, ambiguous,
						label: `${item.event.title} · ${mode === 'world' ? `${chronologyDateText(item.event)} ${item.event.timeText}`.trim() : `Scene ${item.manuscript!.start + 1}`}${item.event.groupOrder !== null ? ` · Event order ${item.event.groupOrder}` : ''}` });
				}
			}
		}
		return { character, beats, unpositioned: own.filter(event => !event[mode]) };
	});
	for (const anchor of anchors.values()) if (anchor.ambiguous) anchor.label = `Ambiguous · ${anchor.label}`;
	// Equal-axis presentation uses confirmed relations where available; unresolved steps never establish Location order.
	const byPath = new Map(events.map(item => [item.event.path, item]));
	const sorted = [...anchors.values()].sort((a, b) => (a.event && b.event ? confirmedOrder(byPath.get(a.event)!, byPath.get(b.event)!, mode) : null) ?? a.at - b.at);
	if (sorted.length) sorted.unshift({ at: sorted[0]!.at - 1, label: 'Before the first event' });
	return { mode, characters, anchors: sorted };
}

export function beatAt(beat: MapsBeat, mode: TimelineMode, cursor: MapsAnchor): { complete: boolean; relevant: boolean } {
	let complete = beat.scope.end <= cursor.at, relevant = beat.scope.start <= cursor.at;
	if (cursor.anchor) {
		const relations = beat.events.map(item => confirmedOrder(item, cursor.anchor!, mode));
		complete = relations.every(order => order === -1 || order === 0) || (!!beat.location && relations.includes(0));
		relevant = !relations.every(order => order === 1);
	} else if (mode === 'world' && beat.scope.precision === 'day' && beat.events.every(item => item.world!.key === beat.scope.key && item.event.dayPart !== null)) {
		complete = beat.events.every(item => item.world!.start + item.event.dayPart! <= cursor.at);
		relevant = beat.events.some(item => item.world!.start + item.event.dayPart! <= cursor.at);
	}
	if (!cursor.anchor && beat.location && beat.events.some(item => {
		const scope = item[mode]!;
		return scope.end <= cursor.at || (mode === 'world' && scope.precision === 'day' && item.event.dayPart !== null && scope.start + item.event.dayPart <= cursor.at);
	})) complete = true;
	return { complete: complete && !beat.unordered, relevant };
}

/** Scrubbing reuses history; a coarse interval remains pending until its end. Exact event steps can use explicit order. */
export function characterAt(history: CharacterHistory, mode: TimelineMode, cursor: MapsAnchor): CharacterState {
	const anchor = cursor.anchor ?? (cursor.event ? history.beats.flatMap(beat => beat.events).find(item => item.event.path === cursor.event) : undefined);
	let location: TimelineRef | null = null, confirming: TimelineEventItem[] = [], pending: TimelineEventItem[] = [];
	let confirmed: MapsBeat | null = null;
	const unordered: MapsBeat[] = [];
	let reasons: string[] = [];
	for (const beat of history.beats) {
		const { complete, relevant } = beatAt(beat, mode, { ...cursor, anchor });
		if (beat.unordered) { if (relevant) unordered.push(beat); continue; }
		if (complete && beat.location) { location = beat.location; confirmed = beat; confirming = beat.events.map(item => item.event); pending = []; reasons = []; }
		else if (relevant) {
			pending.push(...beat.events.map(item => item.event));
			if (beat.reason) reasons.push(beat.reason);
			// A custom-calendar span is not a civil year/day: name it a date interval rather than mislabel its unit.
			else if (!complete) reasons.push(`Occurrence within this ${beat.events.some(item => item.event.date?.calendar) ? 'date' : beat.scope.precision} interval is not yet definite.`);
		}
	}
	for (const beat of unordered) {
		// A later disjoint date/Time/Scene confirms a new state; incomparable peers remain disclosed beside the ordered state.
		if (confirmed && beat.events.every(item => confirmed.events.every(last => confirmedOrder(item, last, mode) === -1))) continue;
		pending.push(...beat.events.map(item => item.event)); reasons.push(beat.reason);
	}
	// Same semantic Location cannot create a spatial conflict even if its occurrence/order is unknown.
	pending.push(...history.unpositioned.map(item => item.event));
	pending = pending.filter(event => event.location?.key !== location?.key);
	// Custom calendars: dated Events no conversion brings onto the shown calendar stay unpositioned (pending, never
	// evidence of order), disclosed apart from undated ones.
	const excluded = mode === 'world' ? history.unpositioned.filter(item => item.event.calendarExclusion) : [];
	const undated = excluded.length ? history.unpositioned.filter(item => !excluded.includes(item)) : history.unpositioned;
	const names = (items: readonly MapsEvent[]) => `${items.slice(0, 5).map(item => item.event.title).join(', ')}${items.length > 5 ? `, and ${items.length - 5} more` : ''}`;
	if (undated.length) reasons.push(`Other Location events without a usable ${mode === 'world' ? 'Date' : 'Scene/Chapter'}: ${names(undated)}. They cannot be placed in this chronology.`);
	if (excluded.length) reasons.push(`Other Location events not on the shown calendar: ${names(excluded)}. Without a conversion they cannot be placed in this chronology.`);
	const atEvent = !!anchor && confirming.some(event => event.path === anchor.event.path);
	const lastConfirmed = !!location && !atEvent && (!!anchor || pending.length > 0);
	const detail = [...new Set(reasons)].join(' ');
	const reason = atEvent ? detail : anchor && location && !anchor.event.characters.some(character => character.key === history.character.key)
		? `Not included in this event; showing the Location last confirmed by ${confirming.map(event => event.title).join(', ')}. ${detail}`.trim()
		: pending.length ? `${location ? 'Retaining the last confirmed semantic Location.' : 'No confirmed Location at this cursor.'} ${detail}`.trim()
			: !location ? 'No confirmed Location at this cursor.' : detail;
	return { character: history.character, location, confirming, pending, lastConfirmed, reason };
}
