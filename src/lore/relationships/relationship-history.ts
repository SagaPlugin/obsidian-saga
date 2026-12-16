import type { TimelineMode } from '../../timeline/timeline-view-model';
import type { HistoryChronology, HistoryCursor } from '../history/lore-history-chronology';
import { frontierCursor, frontierSelect, prepareFrontierAxis, type FrontierAxis } from '../history/lore-history-frontier';
import type { HistoryAnchor } from '../history/lore-history-model';
import { anchorKey } from '../../planning/knowledge/knowledge-model';
import {
	chainPeriodKey, isFormerRelationship, newRelationshipId, normalizeRelationshipNote, relationshipChain, relationshipKey, requireRelationships, withRelationshipChain,
	type LoreRelationship, type RelationshipAnchor, type RelationshipChainPeriod, type RelationshipChange, type RelationshipCollection, type RelationshipType,
} from './relationship-model';

/**
 * Relationship history (docs/lore-relationships.md#relationship-history): editing a relationship's chain of periods,
 * the per-Event change index and the relationship at a point in time. Pure: no vault, storage or chronology acquisition.
 * Saves need no chronology; order against chronology is disclosed only when a point is explored.
 */

/** What a period is: a type read from the record's source (`reversed` reads it from the target), or Ended. */
export type RelationshipBecomes = { typeId: string; reversed: boolean } | { ended: true };
export function becomesOf(period: RelationshipChainPeriod): RelationshipBecomes {
	return period.typeId === null ? { ended: true } : { typeId: period.typeId, reversed: period.reversed };
}
function periodOf(becomes: RelationshipBecomes, from: RelationshipChange | null): RelationshipChainPeriod {
	return 'ended' in becomes ? { typeId: null, reversed: false, from } : { typeId: becomes.typeId, reversed: becomes.reversed, from };
}
/** A new change, with a Saga-assigned ID that is never reused. */
export function newRelationshipChange(anchor: RelationshipAnchor, note = ''): RelationshipChange {
	const text = normalizeRelationshipNote(note);
	return { id: newRelationshipId('relationship-change'), anchor, ...text ? { note: text } : {} };
}
/** The chain's structural rules, without chronology, with the writer-facing reasons. */
export function checkRelationshipChain(chain: readonly RelationshipChainPeriod[]): void {
	requireRelationships(chain.length && chain[0]!.typeId !== null, 'A relationship cannot begin as Ended.');
	for (let i = 1; i < chain.length; i++) {
		requireRelationships(chain[i]!.from, 'Every later period starts at a recorded change.');
		requireRelationships(chainPeriodKey(chain[i]!) !== chainPeriodKey(chain[i - 1]!), chain[i]!.typeId === null
			? 'The relationship is already Ended at that point.' : 'The relationship is already that at that point. Choose what it becomes.');
	}
	const anchors = new Set<string>();
	for (const period of chain) if (period.from) {
		const key = anchorKey(period.from.anchor);
		requireRelationships(!anchors.has(key), 'This relationship already has a change at that Event or Scene. Choose another, or edit that change.');
		anchors.add(key);
	}
}
/** The relationship with a new chain, checked and normalized so Latest stays the unreversed reading. */
export function withChain(relationship: LoreRelationship, chain: readonly RelationshipChainPeriod[], types: readonly RelationshipType[]): LoreRelationship {
	checkRelationshipChain(chain);
	return withRelationshipChain(relationship, chain, types);
}
/** **Change relationship…**: appends a change as the newest and updates Latest. */
export function appendRelationshipChange(relationship: LoreRelationship, becomes: RelationshipBecomes, change: RelationshipChange, types: readonly RelationshipType[]): LoreRelationship {
	return withChain(relationship, [...relationshipChain(relationship), periodOf(becomes, change)], types);
}
/** **Insert an earlier change**: a new change before the period at `index`, splitting the period before it. */
export function insertRelationshipChange(chain: readonly RelationshipChainPeriod[], index: number, becomes: RelationshipBecomes, change: RelationshipChange): RelationshipChainPeriod[] {
	requireRelationships(index >= 1 && index < chain.length, 'Choose a later change to insert before.');
	return [...chain.slice(0, index), periodOf(becomes, change), ...chain.slice(index)];
}
/** Removes the change that starts the period at `index`. The first period's start returns to Initial; a later change
 * joins its two neighboring periods, the earlier one continuing. */
export function removeRelationshipChange(chain: readonly RelationshipChainPeriod[], index: number): RelationshipChainPeriod[] {
	requireRelationships(index >= 0 && index < chain.length && chain[index]!.from, 'That change was already removed.');
	if (index === 0) return [{ ...chain[0]!, from: null }, ...chain.slice(1)];
	const next = [...chain.slice(0, index), ...chain.slice(index + 1)];
	requireRelationships(index >= next.length || chainPeriodKey(next[index]!) !== chainPeriodKey(next[index - 1]!),
		'Removing this change would leave the same period twice in a row. Remove the change after it first, or edit it.');
	return next;
}
/** Replaces the period at `index`: what it is, and its change (null only for a first period from Initial). */
export function editRelationshipPeriod(chain: readonly RelationshipChainPeriod[], index: number, becomes: RelationshipBecomes, from: RelationshipChange | null): RelationshipChainPeriod[] {
	requireRelationships(index >= 0 && index < chain.length, 'That change was removed.');
	requireRelationships(index === 0 || from, 'A later change needs an Event or a Scene.');
	return chain.map((period, i) => i === index ? periodOf(becomes, from) : period);
}

/** One change anchored to an Event, as the Event Details row lists it. */
export interface RelationshipEventChange {
	relationship: LoreRelationship; change: RelationshipChange;
	/** `starts`: the first period begins here; `ends`: it becomes Ended; `resumes`: an Ended relationship resumes. */
	kind: 'starts' | 'changes' | 'ends' | 'resumes';
	before: RelationshipChainPeriod | null; after: RelationshipChainPeriod;
}
export const eventAnchorKey = (projectId: string, eventId: string) => projectId + '\u0000' + eventId;
/** Every change anchored to an Event, keyed by project and Event ID. Built once per collection revision. */
export function relationshipEventIndex(collection: Pick<RelationshipCollection, 'relationships'>): ReadonlyMap<string, readonly RelationshipEventChange[]> {
	const index = new Map<string, RelationshipEventChange[]>();
	for (const relationship of collection.relationships) {
		if (!relationship.history) continue;
		const chain = relationshipChain(relationship);
		chain.forEach((after, i) => {
			const change = after.from;
			if (change?.anchor.kind !== 'event') return;
			const before = i ? chain[i - 1]! : null;
			const kind = !before ? 'starts' : after.typeId === null ? 'ends' : before.typeId === null ? 'resumes' : 'changes';
			const key = eventAnchorKey(change.anchor.projectId, change.anchor.eventId), list = index.get(key) ?? [];
			list.push({ relationship, change, kind, before, after }); index.set(key, list);
		});
	}
	return index;
}

/** A stored anchor as a History anchor: just after the Event, or from the start of the Scene. */
export function relationshipHistoryAnchor(anchor: RelationshipAnchor): HistoryAnchor {
	return anchor.kind === 'event' ? { kind: 'event', projectId: anchor.projectId, eventId: anchor.eventId, pathHint: '', side: 'after' }
		: { kind: 'scene', projectId: anchor.projectId, sceneId: anchor.sceneId, pathHint: '', side: 'before' };
}

/** A relationship at a point (docs/lore-relationships.md#the-relationship-at-a-point-in-time). */
export interface RelationshipPointState {
	/** `not-yet`: before an anchored start; `ended`: after an Ended change. */
	status: 'not-yet' | 'active' | 'ended';
	/** The period at the point, or null before the start. */
	period: RelationshipChainPeriod | null;
	/** `may-have-changed`: a confirmed period with a later or unplaceable change around the point; `uncertain`: no unique period. */
	certainty: 'confirmed' | 'may-have-changed' | 'uncertain';
	/** Changes that may have happened around the point. */
	pending: readonly RelationshipChange[];
	/** Changes whose anchor is missing, copied or outside the owner; the status comes from the rest of the chain. */
	repair: readonly { change: RelationshipChange; reason: string }[];
	/** Changes chronology places before an earlier change in the chain; chronology decides the status. */
	outOfOrder: readonly RelationshipChange[];
	reason: string;
}
const ABSENT = 'absent';
const latestState = (relationship: LoreRelationship): RelationshipPointState => {
	const chain = relationshipChain(relationship), period = chain[chain.length - 1]!;
	return { status: period.typeId === null ? 'ended' : 'active', period, certainty: 'confirmed', pending: [], repair: [], outOfOrder: [], reason: '' };
};

/**
 * Prepared resolution for one relationship with history: Lore History's frontier and certainty rule over its periods,
 * with Initial (or, for an anchored start, an absent period) as the baseline. Chain order orders only pairs chronology
 * leaves incomparable; it never overrides two placed changes. Cursor calls do no I/O.
 */
export function prepareRelationshipResolver(relationship: LoreRelationship, chronology: HistoryChronology) {
	const chain = relationshipChain(relationship), anchored = !!chain[0]!.from;
	// State i is the period at chain index i - offset; with an anchored start, state 0 is the absent period before it.
	const offset = anchored ? 1 : 0, count = chain.length + offset;
	const periodAt = (state: number) => state < offset ? null : chain[state - offset]!;
	const anchors: HistoryAnchor[] = Array.from({ length: count }, (_s, state) => {
		const from = periodAt(state)?.from;
		return from ? relationshipHistoryAnchor(from.anchor) : { kind: 'unanchored' };
	});
	const valueKey = (state: number) => { const period = periodAt(state); return period ? chainPeriodKey(period) : ABSENT; };
	const axes = new Map<TimelineMode, FrontierAxis>();
	const axisFor = (mode: TimelineMode) => {
		let axis = axes.get(mode);
		if (!axis) axes.set(mode, axis = prepareFrontierAxis(anchors, 0, chronology, mode, (a, b) => a < b ? -1 : 1));
		return axis;
	};
	return {
		resolve(mode: TimelineMode, cursor: HistoryCursor): RelationshipPointState {
			if (cursor.kind === 'latest') return latestState(relationship);
			const axis = axisFor(mode), { positioned, order } = axis;
			const changeAt = (state: number) => periodAt(state)!.from!;
			const repair = positioned.flatMap((entry, state) => state && !entry.boundary && entry.repair ? [{ change: changeAt(state), reason: entry.reason }] : []);
			const outOfOrder = new Set<number>();
			for (let a = 1; a < count; a++) for (let b = a + 1; b < count; b++)
				if (positioned[a]!.boundary && positioned[b]!.boundary && order[a]![b] === 1) { outOfOrder.add(a); outOfOrder.add(b); }
			const disclosed = { repair, outOfOrder: [...outOfOrder].sort((a, b) => a - b).map(changeAt) };
			const frame = frontierCursor(axis, chronology, mode, cursor, 0);
			if (!frame.valid) {
				const fallback = latestState(relationship);
				return { ...fallback, certainty: 'uncertain', ...disclosed, reason: frame.position?.reason || 'This point has no usable position.' };
			}
			const { selected, uncertain } = frontierSelect(axis, frame, valueKey);
			const applicable = new Set(frame.applicable), pendingStates = new Set(frame.pending);
			const chosen = selected.length ? Math.max(...selected) : Math.max(...frame.applicable);
			// A change this axis cannot place (a Scene in World time, an undated Event) may have happened around the point,
			// unless the chain puts it before the chosen period or after a change known to come later.
			const future = positioned.flatMap((entry, state) => state && entry.boundary && !applicable.has(state) && !pendingStates.has(state) ? [state] : []);
			const unplaced = positioned.flatMap((entry, state) => state && !entry.boundary && !entry.repair
				&& order[state]![chosen] !== -1 && state !== chosen && !future.some(f => order[f]![state] === -1) ? [state] : []);
			const around = [...new Set([...uncertain, ...unplaced])].filter(state => state !== 0).sort((a, b) => a - b);
			const period = periodAt(chosen);
			const certainty = !selected.length ? 'uncertain' : around.length ? 'may-have-changed' : 'confirmed';
			return { status: !period ? 'not-yet' : period.typeId === null ? 'ended' : 'active', period, certainty, pending: around.map(changeAt), ...disclosed,
				reason: certainty === 'uncertain' ? 'No uniquely confirmed period; competing changes remain pending.'
					: certainty === 'may-have-changed' ? 'May have changed: a later or incomparable change cannot be placed at this point.' : '' };
		},
	};
}

/** A point to project relationships to: Latest, or a cursor on an axis of an acquired chronology. */
export type RelationshipPoint = { kind: 'latest' } | { kind: 'at'; mode: TimelineMode; cursor: HistoryCursor; chronology: HistoryChronology };
const prepared = new WeakMap<HistoryChronology, WeakMap<LoreRelationship, ReturnType<typeof prepareRelationshipResolver>>>();
/** The state of every relationship at a point. Relationships without history are Active at every point and need no
 * resolution; prepared resolution is cached per record and chronology, so a cursor step does no preparation. */
export function relationshipStatesAt(collection: Pick<RelationshipCollection, 'relationships'>, point: RelationshipPoint): Map<string, RelationshipPointState> {
	const states = new Map<string, RelationshipPointState>();
	for (const relationship of collection.relationships) {
		if (!relationship.history) { states.set(relationship.id, latestState(relationship)); continue; }
		if (point.kind === 'latest') { states.set(relationship.id, latestState(relationship)); continue; }
		let cache = prepared.get(point.chronology);
		if (!cache) prepared.set(point.chronology, cache = new WeakMap());
		let resolver = cache.get(relationship);
		if (!resolver) cache.set(relationship, resolver = prepareRelationshipResolver(relationship, point.chronology));
		states.set(relationship.id, resolver.resolve(point.mode, point.cursor));
	}
	return states;
}
/** The record as it reads in one period: that period's type and orientation. */
export function relationshipInPeriod(relationship: LoreRelationship, period: RelationshipChainPeriod): LoreRelationship {
	requireRelationships(period.typeId !== null, 'An Ended period has no type.');
	return { ...relationship, typeId: period.typeId, ...period.reversed ? { source: relationship.target, target: relationship.source } : {} };
}
/**
 * The collection as it was at a point, in the shape the graph, structure and filter modules take: each relationship as
 * its period there, without those Not yet or Ended. At Latest it is the collection minus former relationships, with no
 * chronology. Lookups by ID (the inspector) keep using the full collection.
 */
export function relationshipsAt<T extends Pick<RelationshipCollection, 'relationships'>>(collection: T, point: RelationshipPoint): T {
	if (point.kind === 'latest') {
		return collection.relationships.some(isFormerRelationship) ? { ...collection, relationships: collection.relationships.filter(r => !isFormerRelationship(r)) } : collection;
	}
	const states = relationshipStatesAt(collection, point);
	return { ...collection, relationships: collection.relationships.flatMap(relationship => {
		const state = states.get(relationship.id)!;
		return state.status === 'active' && state.period ? [relationshipInPeriod(relationship, state.period)] : [];
	}) };
}

/** The record as it last read before an Ended period: its previous typed period (a former relationship shown muted). */
function lastTypedBefore(relationship: LoreRelationship, period: RelationshipChainPeriod): RelationshipChainPeriod | null {
	const chain = relationshipChain(relationship), index = chain.findIndex(entry => entry.from?.id === period.from?.id && entry.typeId === period.typeId);
	for (let i = (index < 0 ? chain.length : index) - 1; i >= 0; i--) if (chain[i]!.typeId !== null) return chain[i]!;
	return null;
}
/** The workspace's projection: the collection at a point plus what the presentation discloses about it. */
export interface RelationshipProjection<T> {
	collection: T;
	/** Each record's state at the point (relationships without history are Active). */
	states: ReadonlyMap<string, RelationshipPointState>;
	/** Records shown muted because they are Ended there (only with former relationships shown). */
	former: ReadonlySet<string>;
	/** Records hidden at the point: Not yet, and Ended unless former relationships are shown. */
	hidden: { notYet: number; ended: number };
	/** Records Active there that share a type and notes with another Active record (overlapping periods), by ID. */
	overlaps: ReadonlySet<string>;
}
/**
 * `relationshipsAt` with what the workspace discloses: with `former`, Ended relationships stay in the collection as
 * their last reading, marked, so the presentation draws them muted; the hidden Not yet and Ended records are counted;
 * overlapping records (a former relationship and a later new one both Active at a past point) are named, never merged.
 */
export function projectRelationships<T extends Pick<RelationshipCollection, 'relationships' | 'types'>>(collection: T, point: RelationshipPoint, former: boolean): RelationshipProjection<T> {
	const states = relationshipStatesAt(collection, point), shown: LoreRelationship[] = [], muted = new Set<string>();
	let notYet = 0, ended = 0;
	for (const relationship of collection.relationships) {
		const state = states.get(relationship.id)!;
		if (state.status === 'not-yet' || !state.period) { notYet++; continue; }
		if (state.status === 'ended') {
			const before = former ? lastTypedBefore(relationship, state.period) : null;
			if (!before) { ended++; continue; }
			muted.add(relationship.id); shown.push(relationshipInPeriod(relationship, before)); continue;
		}
		shown.push(point.kind === 'latest' ? relationship : relationshipInPeriod(relationship, state.period));
	}
	const types = new Map(collection.types.map(type => [type.id, type])), byKey = new Map<string, string[]>();
	for (const relationship of shown) if (!muted.has(relationship.id)) {
		const key = relationshipKey(relationship, types.get(relationship.typeId)!);
		byKey.set(key, [...byKey.get(key) ?? [], relationship.id]);
	}
	const overlaps = new Set([...byKey.values()].filter(ids => ids.length > 1).flat());
	const same = shown.length === collection.relationships.length && shown.every((relationship, i) => relationship === collection.relationships[i]);
	return { collection: same ? collection : { ...collection, relationships: shown }, states, former: muted, hidden: { notYet, ended }, overlaps };
}
