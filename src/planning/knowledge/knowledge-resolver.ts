import { chronologyIntervalAt } from '../../timeline/chronology-interval';
import { confirmedOrder } from '../../timeline/timeline-chronology';
import type { Acquisition, KnowledgeAnchor, KnowledgeItem, KnowledgeScene, LoreReference } from './knowledge-model';
import type { KnowledgeChronology } from './knowledge-chronology';

export type WorldCursor = { kind: 'point'; at: number } | { kind: 'event'; projectId: string; path: string; side: 'before' | 'after' };
/** A learner's state at a World point. `forgot`: their latest established record forgets the item. */
export type KnowledgeState = 'knows' | 'learns-later' | 'forgot' | 'uncertain' | 'not-recorded' | 'needs-attention';
function resolvedPath(source: KnowledgeChronology, anchor: KnowledgeAnchor) {
	if (anchor.kind !== 'event' && anchor.kind !== 'scene') return null;
	const project = source.parts.find(part => part.project.id === anchor.projectId);
	return anchor.kind === 'event' ? project?.eventsComplete && project.eventIds.get(anchor.eventId) : project?.scenesComplete && project.sceneIds.get(anchor.sceneId);
}
export function knowledgeManuscriptPosition(source: KnowledgeChronology, anchor: KnowledgeAnchor) {
	if (!source.fresh()) return null;
	const path = resolvedPath(source, anchor); if (!path) return null;
	if (anchor.kind === 'event') {
		const part = source.parts.find(part => part.project.id === anchor.projectId);
		return part?.scenesComplete ? source.events.get(path)?.manuscript ?? null : null;
	}
	if (anchor.kind !== 'scene') return null;
	const part = source.parts.find(p => p.project.id === anchor.projectId)!;
	const start = source.offsets.get(anchor.projectId)! + part.manuscript.sceneIndex.get(path)!;
	return { start, end: start + 1, precision: 'scene' as const };
}
export function readerKnowledge(source: KnowledgeChronology, revelation: KnowledgeScene | null, cursor: KnowledgeScene) {
	if (!revelation) return 'unassigned';
	const at = knowledgeManuscriptPosition(source, cursor), marker = knowledgeManuscriptPosition(source, revelation);
	return !at || !marker ? 'needs-attention' : marker.start === at.start ? 'this-scene' : marker.start < at.start ? 'previously-disclosed' : 'later';
}
/**
 * One record against the cursor: `knows` when it is established before the cursor, `learns-later` when it is proved later,
 * `uncertain` when its order cannot be established. For a forgetting record the same answers mean forgotten by then or not yet.
 */
export function characterKnowledge(source: KnowledgeChronology, acquisition: Pick<Acquisition, 'anchor'> | undefined, cursor: WorldCursor, learnerValid: boolean) {
	if (!source.fresh() || !learnerValid) return 'needs-attention';
	if (!acquisition) return 'not-recorded';
	const anchor = acquisition.anchor;
	if (anchor.kind === 'initial') return 'knows';
	if (anchor.kind === 'unassigned') return 'uncertain';
	if ('projectId' in anchor && !source.parts.some(p => p.project.id === anchor.projectId)) return 'needs-attention';
	if (anchor.kind === 'scene' && !source.parts.some(p => p.scenesComplete)) return 'uncertain';
	const path = resolvedPath(source, anchor);
	if (!path) return 'needs-attention';
	if (anchor.kind === 'scene' || !source.worldComplete) return 'uncertain';
	const item = source.events.get(path);
	if (!item?.world) return 'uncertain';
	if (cursor.kind === 'event') {
		const other = source.events.get(cursor.path);
		if (other?.event.project?.id !== cursor.projectId || !other.world) return 'uncertain';
		if (other === item) return cursor.side === 'after' ? 'knows' : 'learns-later';
		if (source.contradictory.has(path) || source.contradictory.has(cursor.path)) return 'uncertain';
		const order = confirmedOrder(item, other, 'world'); return order === -1 ? 'knows' : order === 1 ? 'learns-later' : 'uncertain';
	}
	if (!Number.isFinite(cursor.at) || source.contradictory.has(path)) return 'uncertain';
	// Owner decision (2026-12-04): an Event with a Time of day, a clock time or a named part such as Noon, establishes
	// knowledge at its own place in the day, where the Timeline draws it; a day-only or coarser date leaves its period open.
	const at = chronologyIntervalAt(item.world, item, cursor.at, false, item.event.dayPart !== null);
	return at === 'applicable' ? 'knows' : at === 'future' ? 'learns-later' : 'uncertain';
}

/**
 * A learner's state from their history: the records established before the cursor decide it, because a history
 * alternates learning and forgetting. Records whose order against the cursor is open are tried both ways; the state is
 * certain only when every consistent choice agrees.
 */
export function learnerKnowledge(source: KnowledgeChronology, records: readonly Acquisition[], cursor: WorldCursor, learnerValid: boolean): KnowledgeState {
	if (!source.fresh() || !learnerValid) return 'needs-attention';
	if (!records.length) return 'not-recorded';
	let balance = 0, before = 0;
	const open: number[] = [];
	for (const record of records) {
		const at = characterKnowledge(source, record, cursor, true);
		if (at === 'needs-attention' || at === 'not-recorded') return 'needs-attention';
		const step = record.change === 'learns' ? 1 : -1;
		if (at === 'knows') { balance += step; before++; } else if (at === 'uncertain') open.push(step);
	}
	if (open.length > 8) return 'uncertain';
	const outcomes = new Set<KnowledgeState>();
	for (let mask = 0; mask < 1 << open.length; mask++) {
		let value = balance, count = before;
		open.forEach((step, i) => { if (mask & (1 << i)) { value += step; count++; } });
		if (value === 1) outcomes.add('knows'); else if (value === 0) outcomes.add(count ? 'forgot' : 'learns-later');
	}
	return outcomes.size === 1 ? [...outcomes][0]! : outcomes.size ? 'uncertain' : 'needs-attention';
}
/**
 * The proved World order of two records of one learner: Initial before every other anchor; two distinct, dated and
 * uncontested Events by `confirmedOrder`. Anything else is unproved (null).
 */
export function recordOrder(source: KnowledgeChronology, a: Pick<Acquisition, 'anchor'>, b: Pick<Acquisition, 'anchor'>): -1 | 1 | null {
	if (a.anchor.kind === 'initial' || b.anchor.kind === 'initial') return a.anchor.kind === b.anchor.kind ? null : a.anchor.kind === 'initial' ? -1 : 1;
	if (a.anchor.kind !== 'event' || b.anchor.kind !== 'event' || !source.worldComplete) return null;
	const left = resolvedPath(source, a.anchor), right = resolvedPath(source, b.anchor);
	if (!left || !right || left === right || source.contradictory.has(left) || source.contradictory.has(right)) return null;
	const x = source.events.get(left), y = source.events.get(right);
	if (!x?.world || !y?.world) return null;
	const order = confirmedOrder(x, y, 'world');
	return order === -1 || order === 1 ? order : null;
}
/** Why a learner's history is proved out of order, or null when it is not (it may still be unproved). */
export interface KnowledgeOrderIssue { first: Acquisition; second: Acquisition; reason: 'forgets-first' | 'repeats' }
/**
 * Proves a history out of order: a forgetting proved earlier than every learning, or two records of the same change
 * proved in order with no record of the other change that could lie between them. Unproved orders are allowed.
 */
export function knowledgeHistoryIssue(source: KnowledgeChronology, records: readonly Acquisition[]): KnowledgeOrderIssue | null {
	if (records.length < 2) return null;
	const order = (a: Acquisition, b: Acquisition) => recordOrder(source, a, b);
	const learns = records.filter(r => r.change === 'learns');
	for (const forget of records.filter(r => r.change === 'forgets'))
		if (learns.length && learns.every(learn => order(forget, learn) === -1)) return { first: forget, second: learns[0]!, reason: 'forgets-first' };
	for (const a of records) for (const b of records) {
		if (a === b || a.change !== b.change || order(a, b) !== -1) continue;
		const between = records.some(c => c.change !== a.change && order(c, a) !== -1 && order(b, c) !== -1);
		if (!between) return { first: a, second: b, reason: 'repeats' };
	}
	return null;
}

/** Keep observed missing/copied targets tied to the exact authored assignment.
 * An unavailable axis supplies no new evidence. Reassigning the slot changes its key. */
export class KnowledgeReferenceReview {
	private unresolved = new Set<string>();
	inspect(items: readonly KnowledgeItem[], source: KnowledgeChronology, missingLore: (path: string) => boolean) {
		const authored = new Set<string>();
		const inspect = (slot: string, anchor: KnowledgeAnchor | null) => {
			if (!anchor || (anchor.kind !== 'event' && anchor.kind !== 'scene')) return false;
			const id = anchor.kind === 'event' ? anchor.eventId : anchor.sceneId;
			const key = JSON.stringify([slot, anchor.projectId, id]);
			authored.add(key);
			const part = source.parts.find(part => part.project.id === anchor.projectId);
			const complete = anchor.kind === 'event' ? part?.eventsComplete : part?.scenesComplete;
			if (!part || complete && !resolvedPath(source, anchor)) this.unresolved.add(key);
			return this.unresolved.has(key);
		};
		const held = new Set<string>();
		for (const item of items) {
			if (inspect(item.id, item.revelation)) held.add(item.id);
			for (const group of item.acquisitions) {
				const slot = item.id + '/' + group.id;
				if (inspect(slot, group.anchor)) held.add(slot);
				for (const character of group.characters) {
					const key = JSON.stringify([slot, character.path]);
					authored.add(key);
					if (missingLore(character.path)) this.unresolved.add(key);
					if (this.unresolved.has(key)) held.add(key);
				}
			}
		}
		for (const key of this.unresolved) if (!authored.has(key)) this.unresolved.delete(key);
		return held;
	}
}

/** One disposable learner index for this authored revision. Cursor movement touches no documents. */
export function prepareKnowledgeResolver(items: readonly KnowledgeItem[], source: KnowledgeChronology,
	eligible: (ref: LoreReference, projectId?: string) => boolean, current: () => boolean, review = new KnowledgeReferenceReview(),
	missingLore: (path: string) => boolean = () => false) {
	const held = review.inspect(items, source, missingLore);
	// One history per learner and item, in record order; the proved order is checked once, on first use.
	type History = { ref: LoreReference; records: Acquisition[]; issue?: KnowledgeOrderIssue | null };
	const entries = new Map(items.map(item => {
		const learners = new Map<string, History>();
		for (const group of item.acquisitions) for (const ref of group.characters) {
			const key = ref.path.toLowerCase(), history = learners.get(key) ?? { ref, records: [] };
			history.records.push(group); learners.set(key, history);
		}
		return [item.id, { revelation: item.revelation, learners }];
	}));
	const history = (itemId: string, character: string) => {
		const learner = entries.get(itemId)?.learners.get(character.toLowerCase());
		if (learner && learner.issue === undefined) learner.issue = knowledgeHistoryIssue(source, learner.records);
		return learner;
	};
	const state = (itemId: string, character: string, cursor: WorldCursor): KnowledgeState => {
		const item = entries.get(itemId);
		if (!item || !current() || !source.fresh()) return 'needs-attention';
		const learner = history(itemId, character);
		if (!learner) return characterKnowledge(source, undefined, cursor, eligible({ path: character }));
		for (const record of learner.records) {
			const slot = itemId + '/' + record.id;
			if (held.has(slot) || held.has(JSON.stringify([slot, record.characters.find(ref => ref.path.toLowerCase() === character.toLowerCase())?.path ?? learner.ref.path])))
				return 'needs-attention';
		}
		if (learner.issue) return 'needs-attention';
		const valid = learner.records.every(record => eligible(learner.ref, 'projectId' in record.anchor ? record.anchor.projectId : undefined));
		return learnerKnowledge(source, learner.records, cursor, valid);
	};
	return {
		path: (itemId: string, anchor: KnowledgeAnchor, groupId?: string) => {
			const slot = groupId ? itemId + '/' + groupId : itemId;
			return !held.has(slot) && current() && source.fresh() ? resolvedPath(source, anchor) || null : null;
		},
		state, reader: (itemId: string, cursor: KnowledgeScene) => {
			const item = entries.get(itemId);
			return item && !held.has(itemId) && current() && source.fresh() ? readerKnowledge(source, item.revelation, cursor) : 'needs-attention';
		}, counts: (itemId: string, cursor: WorldCursor) => {
			const item = entries.get(itemId);
			if (!item || !current() || !source.fresh() || !source.worldComplete || (cursor.kind === 'point' ? !Number.isFinite(cursor.at)
				: !source.events.get(cursor.path)?.world || source.events.get(cursor.path)?.event.project?.id !== cursor.projectId)) return null;
			const result: Record<KnowledgeState, number> = { knows: 0, 'learns-later': 0, forgot: 0, 'needs-attention': 0, uncertain: 0, 'not-recorded': 0 };
			for (const learner of item.learners.values()) result[state(itemId, learner.ref.path, cursor)]++;
			return result;
		},
		/** A learner's records (their history of the item) and any proved order issue; undefined when none is recorded. */
		history: (itemId: string, character: string) => {
			const learner = history(itemId, character);
			return learner ? { records: learner.records as readonly Acquisition[], issue: learner.issue ?? null } : undefined;
		}
	};
}
