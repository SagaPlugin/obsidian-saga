import type { ChronologyEvent } from '../../timeline/timeline-chronology';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import type { KnowledgeChronology } from './knowledge-chronology';
import type { Acquisition, KnowledgeItem, LoreReference } from './knowledge-model';
import { knowledgeManuscriptPosition, type prepareKnowledgeResolver } from './knowledge-resolver';

export type KnowledgeResolver = ReturnType<typeof prepareKnowledgeResolver>;

/**
 * Why an acquisition or disclosure has no place on the current axis. World time never invents a coordinate for a
 * Scene anchor, an undated or excluded Event or a contradictory order; Manuscript order has no place for Initial.
 */
export type KnowledgeTrayGroup = 'initial' | 'unassigned' | 'scene' | 'undated' | 'calendar' | 'order' | 'unplaced' | 'unavailable' | 'attention';
export const KNOWLEDGE_TRAY_GROUPS: readonly KnowledgeTrayGroup[] = ['initial', 'unassigned', 'scene', 'undated', 'calendar', 'order', 'unplaced', 'unavailable', 'attention'];

export type KnowledgePlacement =
	| { kind: 'initial' }
	| { kind: 'placed'; at: number; from: number; certain: number; path: string; anchor: 'event' | 'scene'; chapter?: true; event?: ChronologyEvent }
	| { kind: 'tray'; group: KnowledgeTrayGroup; reason: string; path?: string };

export interface KnowledgePlacementContext {
	source: KnowledgeChronology;
	/** The readout's resolved anchor path (a group's anchor; without a group, the reader Scene). */
	path: (item: KnowledgeItem, groupId?: string) => string | null;
}

/** An Event's position on an axis: inside its day at its Time, else the middle of its stated period or Chapter span. */
export function knowledgeEventAt(event: ChronologyEvent, mode: TimelineMode): number | null {
	const scope = event[mode];
	if (!scope) return null;
	if (mode === 'manuscript') return scope.precision === 'scene' ? scope.start + 0.5 : (scope.start + scope.end) / 2;
	return scope.precision === 'day' ? scope.start + (event.event.dayPart ?? 0.5) : (scope.start + scope.end) / 2;
}

/**
 * Where one acquisition group sits on an axis. World time follows the resolver's interval rule: knowledge is
 * established after the Event (`certain`): at its Time of day when it has one, else after its whole day or stated period,
 * which is pending (`from`..`certain`). Manuscript order is narrative presentation only: an Event's Scene or Chapter span, or a
 * direct Scene, never a cumulative state.
 */
export function knowledgePlacement(context: KnowledgePlacementContext, item: KnowledgeItem, group: Acquisition, mode: TimelineMode): KnowledgePlacement {
	const { source } = context, anchor = group.anchor;
	if (anchor.kind === 'initial') return mode === 'world' ? { kind: 'initial' } : { kind: 'tray', group: 'initial', reason: 'Known from the start: no Scene presents it.' };
	if (anchor.kind === 'unassigned') return { kind: 'tray', group: 'unassigned', reason: 'Not yet placed at an Event or Scene.' };
	const path = context.path(item, group.id);
	if (!path) return { kind: 'tray', group: 'attention', reason: `The ${anchor.kind === 'event' ? 'Event' : 'Scene'} needs attention.` };
	if (anchor.kind === 'scene') {
		if (mode === 'world') return { kind: 'tray', group: 'scene', reason: 'A Scene acquisition has no World time.', path };
		const at = knowledgeManuscriptPosition(source, anchor);
		return at ? { kind: 'placed', at: at.start + 0.5, from: at.start, certain: at.end, path, anchor: 'scene' }
			: { kind: 'tray', group: 'unplaced', reason: 'The Scene is not in the current manuscript.', path };
	}
	const event = source.events.get(path);
	if (!event) return { kind: 'tray', group: 'attention', reason: 'The Event needs attention.', path };
	if (mode === 'manuscript') {
		const at = knowledgeManuscriptPosition(source, anchor);
		if (!at) return { kind: 'tray', group: 'unplaced', reason: 'The Event has no valid Scene or Chapter in the manuscript.', path };
		return { kind: 'placed', at: at.precision === 'scene' ? at.start + 0.5 : (at.start + at.end) / 2, from: at.start, certain: at.end, path,
			anchor: 'event', ...at.precision === 'scene' ? {} : { chapter: true as const }, event };
	}
	if (!source.worldComplete) return { kind: 'tray', group: 'unavailable', reason: source.reasons[0] ?? 'World time is unavailable for this owner.', path };
	if (event.event.calendarExclusion) return { kind: 'tray', group: 'calendar', reason: event.event.calendarExclusion, path };
	if (!event.world) return { kind: 'tray', group: 'undated', reason: 'The Event has no Date.', path };
	if (source.contradictory.has(path)) return { kind: 'tray', group: 'order', reason: 'Its Event order contradicts other Events on the same date.', path };
	// A Time of day (a clock time or a named part such as Noon) places the transition at the Event, as the resolver's
	// World cursor does; a day-only, month or year date leaves the whole period pending.
	const timed = event.world.precision === 'day' && event.event.dayPart !== null;
	const certain = timed ? event.world.start + event.event.dayPart! : event.world.end;
	return { kind: 'placed', at: knowledgeEventAt(event, 'world')!, from: timed ? certain : event.world.start, certain, path, anchor: 'event', event };
}

export interface KnowledgeLaneMark {
	key: string; kind: 'event' | 'scene' | 'reader';
	/** Manuscript order: an Event placed only by its Chapter spans that Chapter, never a particular Scene. */
	chapter?: true;
	at: number; from: number; to: number; path: string; learners: string[];
	/** Why an Event marker has no card: hidden by this Base's filters or in another book. */
	hidden?: string;
	/** A forgetting record's marker, never a learning. */
	forgets?: true;
}
/**
 * World time, one learner who forgets: one span per learning, from where it is established (or the left edge for
 * Initial) until the forgetting that ends it, which is pending from `until.from` and certain at `until.certain`.
 */
export interface KnowledgeSpan { initial: boolean; from: number | null; certain: number | null; until?: { from: number; certain: number } }
export interface KnowledgeLane {
	key: string; kind: 'learner' | 'item' | 'reader'; label: string; itemId: string; learner?: string; unresolved?: boolean;
	marks: KnowledgeLaneMark[];
	/** World time only: known from the baseline (the lane starts at the left edge). */
	initial: boolean;
	/** World time only: where knowledge may already be held (pending) and where it is established. */
	from: number | null; certain: number | null;
	/** Recorded learners of an item lane (all anchors, not an at-point count). */
	recorded?: number;
	note?: string;
	/** World time, a learner lane with forgetting: the spans in which they know it. Absent, the lane runs from `from`/`certain`. */
	spans?: KnowledgeSpan[];
}
/** An Event card: who learns there and, apart, who forgets there (present only when someone does). */
export interface KnowledgeCard { path: string; event: ChronologyEvent; at: number; learners: string[]; items: string[]; forgetters?: string[] }
export interface KnowledgeTrayEntry { key: string; group: KnowledgeTrayGroup; label: string; reason: string; itemId: string; learner?: string; path?: string }
export interface KnowledgeTimelinePresentation {
	lanes: KnowledgeLane[]; cards: KnowledgeCard[]; tray: KnowledgeTrayEntry[];
	/** Every position the presentation draws, for the axis extent and the minimap. */
	values: number[];
}

export interface KnowledgeTimelineInput extends KnowledgePlacementContext {
	items: readonly KnowledgeItem[];
	mode: TimelineMode;
	focus: { item?: string; character?: string };
	resolver: KnowledgeResolver;
	/** Display name of a Lore note. */
	name: (path: string) => string;
	/** The Base's own rows: Event cards show only these; hidden anchors still establish their lanes. */
	visible: ReadonlySet<string>;
	/** A project display scope (a member's Project Base); Series knowledge still establishes its lanes. */
	displayProject?: string | null;
	projectName?: (id: string) => string | undefined;
}

const sameLearner = (ref: LoreReference, path: string) => ref.path.toLocaleLowerCase() === path.toLocaleLowerCase();

/**
 * The Knowledge view's presentation: Event cards (the Base's visible rows), one lane per learner of a selected item,
 * per item a selected character learns, or per item otherwise, and a tray for everything the axis cannot place.
 * Positions, certainty and states come from the owner-wide chronology, never from the Base query.
 */
export function knowledgeTimelinePresentation(input: KnowledgeTimelineInput): KnowledgeTimelinePresentation {
	const { items, mode, focus, resolver, name } = input;
	const lanes: KnowledgeLane[] = [], tray: KnowledgeTrayEntry[] = [], values: number[] = [];
	const cards = new Map<string, KnowledgeCard>();
	const attention = (item: KnowledgeItem, learner: string) => resolver.state(item.id, learner, { kind: 'point', at: 0 }) === 'needs-attention';
	const hidden = (placement: Extract<KnowledgePlacement, { kind: 'placed' }>) => {
		if (!placement.event || input.visible.has(placement.path)) return undefined;
		const project = placement.event.event.project;
		return project && input.displayProject && project.id !== input.displayProject
			? `In ${input.projectName?.(project.id) ?? project.name}` : 'Hidden by this Base’s filters';
	};
	const mark = (placement: Extract<KnowledgePlacement, { kind: 'placed' }>, learners: string[]): KnowledgeLaneMark => {
		const hide = hidden(placement);
		return { key: placement.path, kind: placement.anchor, at: placement.at, from: placement.from, to: placement.certain, path: placement.path, learners,
			...placement.chapter ? { chapter: true as const } : {}, ...hide ? { hidden: hide } : {} };
	};
	const card = (placement: Extract<KnowledgePlacement, { kind: 'placed' }>, item: KnowledgeItem, learners: readonly string[], forgets = false) => {
		if (!placement.event || hidden(placement)) return;
		const entry: KnowledgeCard = cards.get(placement.path) ?? { path: placement.path, event: placement.event, at: placement.at, learners: [], items: [] };
		const names = forgets ? (entry.forgetters ??= []) : entry.learners;
		for (const learner of learners) if (!names.includes(learner)) names.push(learner);
		if (!entry.items.includes(item.title)) entry.items.push(item.title);
		cards.set(placement.path, entry);
	};
	const toTray = (item: KnowledgeItem, label: string, placement: Extract<KnowledgePlacement, { kind: 'tray' }>, learner?: string) =>
		tray.push({ key: `${item.id}|${learner ?? ''}|${tray.length}`, group: placement.group, label, reason: placement.reason, itemId: item.id,
			...learner ? { learner } : {}, ...placement.path ? { path: placement.path } : {} });
	const placedLane = (lane: KnowledgeLane, placement: KnowledgePlacement, learners: string[]) => {
		if (placement.kind === 'initial') { lane.initial = true; return; }
		if (placement.kind !== 'placed') return;
		lane.marks.push(mark(placement, learners));
		values.push(placement.at, placement.from, placement.certain);
		if (mode === 'world') {
			lane.from = lane.from === null ? placement.from : Math.min(lane.from, placement.from);
			lane.certain = lane.certain === null ? placement.certain : Math.min(lane.certain, placement.certain);
		}
	};
	const empty = (key: string, kind: KnowledgeLane['kind'], label: string, itemId: string): KnowledgeLane =>
		({ key, kind, label, itemId, marks: [], initial: false, from: null, certain: null });
	const forgetMark = (lane: KnowledgeLane, placement: Extract<KnowledgePlacement, { kind: 'placed' }>, learners: string[]) => {
		lane.marks.push({ ...mark(placement, learners), key: placement.path + ':forgets', forgets: true });
		values.push(placement.at, placement.from, placement.certain);
	};
	// The learner's spans in World time, from their placed records in axis order; an unplaced record is in the tray.
	const spans = (placed: readonly { record: Acquisition; placement: KnowledgePlacement }[]) => {
		const result: KnowledgeSpan[] = [];
		let open: KnowledgeSpan | null = null;
		const at = (placement: KnowledgePlacement) => placement.kind === 'placed' ? placement.at : -Infinity;
		for (const { record, placement } of [...placed].sort((a, b) => at(a.placement) - at(b.placement))) {
			if (record.change === 'learns' && !open) {
				open = placement.kind === 'placed' ? { initial: false, from: placement.from, certain: placement.certain } : { initial: true, from: null, certain: null };
				result.push(open);
			} else if (record.change === 'forgets' && open && placement.kind === 'placed') { open.until = { from: placement.from, certain: placement.certain }; open = null; }
		}
		return result;
	};
	/** One learner's records of an item on a lane: learnings establish it, forgettings end it; unplaceable records go to the tray. */
	const learnerRecords = (item: KnowledgeItem, lane: KnowledgeLane, records: readonly Acquisition[], label: string, trayLabel: string, learner: string, cardsToo: boolean) => {
		const placed: { record: Acquisition; placement: KnowledgePlacement }[] = [];
		for (const record of records) {
			const placement = knowledgePlacement(input, item, record, mode), forgets = record.change === 'forgets';
			if (placement.kind === 'tray') { toTray(item, forgets ? `${trayLabel} · forgets` : trayLabel, placement, learner); continue; }
			placed.push({ record, placement });
			// A forgetting Event is an Event of this knowledge: it has its card, naming who forgets there.
			if (forgets) { if (placement.kind === 'placed') { forgetMark(lane, placement, [label]); if (cardsToo) card(placement, item, [label], true); } continue; }
			placedLane(lane, placement, [label]);
			if (cardsToo && placement.kind === 'placed') card(placement, item, [label]);
		}
		if (mode === 'world' && records.some(record => record.change === 'forgets')) lane.spans = spans(placed);
	};
	const histories = (item: KnowledgeItem) => {
		const result = new Map<string, { ref: LoreReference; records: Acquisition[] }>();
		for (const group of item.acquisitions) for (const ref of group.characters) {
			const key = ref.path.toLocaleLowerCase(), entry = result.get(key) ?? { ref, records: [] };
			entry.records.push(group); result.set(key, entry);
		}
		return result;
	};

	const reader = (item: KnowledgeItem): KnowledgeLaneMark | 'attention' | null => {
		if (mode !== 'manuscript' || !item.revelation) return null;
		const path = input.path(item), at = knowledgeManuscriptPosition(input.source, item.revelation);
		if (!path || !at) return 'attention';
		values.push(at.start + 0.5);
		return { key: `reader:${item.id}`, kind: 'reader', at: at.start + 0.5, from: at.start, to: at.end, path, learners: [] };
	};
	const readerTray = (item: KnowledgeItem) => tray.push({ key: `${item.id}|reader`, group: 'attention', label: `${item.title} · Reader`,
		reason: 'The reader disclosure Scene needs attention.', itemId: item.id });

	const selected = focus.item ? items.find(item => item.id === focus.item) : undefined;
	if (selected) {
		const item = selected;
		if (mode === 'manuscript') {
			const lane = empty(`reader:${item.id}`, 'reader', 'Reader', item.id), disclosure = reader(item);
			if (disclosure === 'attention') { lane.note = 'Needs attention'; readerTray(item); }
			else if (disclosure) lane.marks.push(disclosure);
			else lane.note = 'Not assigned';
			lanes.push(lane);
		}
		const learnerLanes: KnowledgeLane[] = [];
		// One lane per learner: a learner without forgetting has one record, so their lane is as before.
		for (const { ref, records } of histories(item).values()) {
			const label = name(ref.path);
			if (attention(item, ref.path)) { toTray(item, label, { kind: 'tray', group: 'attention', reason: 'This learner or anchor needs attention.' }, ref.path); continue; }
			const lane = empty(`learner:${item.id}:${ref.path}`, 'learner', label, item.id);
			lane.learner = ref.path;
			learnerRecords(item, lane, records, label, label, ref.path, true);
			if (lane.marks.length || lane.initial) learnerLanes.push(lane);
		}
		// Initial first, then in order of establishment; ties keep the ledger's order.
		learnerLanes.sort((a, b) => Number(b.initial) - Number(a.initial) || (a.certain ?? a.marks[0]?.at ?? 0) - (b.certain ?? b.marks[0]?.at ?? 0));
		lanes.push(...learnerLanes);
	} else {
		for (const item of items) {
			const lane = empty(`item:${item.id}`, 'item', item.title, item.id), byAnchor = new Map<string, { placement: Extract<KnowledgePlacement, { kind: 'placed' }>; learners: Set<string> }>();
			const recorded = new Set<string>(), forgotten = new Map<string, { placement: Extract<KnowledgePlacement, { kind: 'placed' }>; learners: Set<string> }>();
			for (const { ref, records } of histories(item).values()) {
				if (focus.character && !sameLearner(ref, focus.character)) continue;
				const label = name(ref.path);
				recorded.add(ref.path.toLocaleLowerCase());
				const trayLabel = focus.character ? item.title : `${item.title} · ${label}`;
				if (attention(item, ref.path)) { toTray(item, trayLabel, { kind: 'tray', group: 'attention', reason: 'This learner or anchor needs attention.' }, ref.path); continue; }
				// A followed learner's lane is theirs: their spans and forgetting markers, as a learner lane.
				if (focus.character) { learnerRecords(item, lane, records, label, trayLabel, ref.path, true); continue; }
				for (const record of records) {
					const placement = knowledgePlacement(input, item, record, mode);
					if (placement.kind === 'tray') { toTray(item, record.change === 'forgets' ? `${trayLabel} · forgets` : trayLabel, placement, ref.path); continue; }
					if (placement.kind === 'initial') { lane.initial = true; continue; }
					const anchors = record.change === 'forgets' ? forgotten : byAnchor;
					const entry = anchors.get(placement.path) ?? { placement, learners: new Set<string>() };
					entry.learners.add(label); anchors.set(placement.path, entry);
				}
			}
			if (focus.character && !recorded.size) continue;
			for (const { placement, learners } of byAnchor.values()) { placedLane(lane, placement, [...learners]); card(placement, item, [...learners]); }
			for (const { placement, learners } of forgotten.values()) { forgetMark(lane, placement, [...learners]); card(placement, item, [...learners], true); }
			lane.marks.sort((a, b) => a.at - b.at);
			if (focus.character) { lane.learner = focus.character; } else lane.recorded = recorded.size;
			const disclosure = reader(item);
			if (disclosure === 'attention') readerTray(item);
			else if (disclosure) lane.marks.push(disclosure);
			if (!lane.marks.length && !lane.initial) lane.note = focus.character ? 'Not positioned' : recorded.size ? 'No positioned acquisitions' : 'No recorded learners';
			lanes.push(lane);
		}
	}
	for (const entry of cards.values()) values.push(entry.at);
	return { lanes, cards: [...cards.values()].sort((a, b) => a.at - b.at), tray, values };
}
