import { chronologyCycles } from '../../timeline/chronology-cycles';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import { historyBoundaryAt, historyBoundaryOrder, historyCursorStops, historyWorldGroupKey, positionHistoryAnchor,
	type HistoryBoundary, type HistoryChronology, type HistoryCursor, type HistoryCursorStop, type PositionedHistoryAnchor } from './lore-history-chronology';
import type { HistoryAnchor } from './lore-history-model';

/** The one frontier and certainty rule over anchored states, shared by Lore History
 * and historical Lore relationships. Pure: no reader, storage or listener. States are
 * indices; the caller owns their values. `supplement` may order only pairs chronology
 * leaves incomparable (`null`); History passes none, so its results are unchanged. */
export type FrontierRelation = -1 | 0 | 1 | null;
export interface FrontierAxis {
	positioned: readonly PositionedHistoryAnchor[]; order: readonly (readonly FrontierRelation[])[];
	successors: readonly (readonly number[])[]; cycles: readonly (readonly number[])[]; floating: readonly (readonly number[])[];
	steps: HistoryCursorStop[];
}

export function prepareFrontierAxis(anchors: readonly HistoryAnchor[], baseline: number, chronology: HistoryChronology, mode: TimelineMode,
	supplement?: (a: number, b: number) => -1 | 1 | null): FrontierAxis {
	const positioned = anchors.map(anchor => positionHistoryAnchor(anchor, chronology, mode));
	const order = anchors.map((_a, i) => anchors.map((_b, j): FrontierRelation => {
		if (i === j) return 0;
		if (i === baseline && positioned[j]!.boundary) return -1;
		if (j === baseline && positioned[i]!.boundary) return 1;
		const a = positioned[i]!.boundary, b = positioned[j]!.boundary;
		const relation = a && b ? historyBoundaryOrder(a, b, mode) : null;
		return relation === null && supplement ? supplement(i, j) : relation;
	}));
	const floating = anchors.map((_anchor, i) => {
		const boundary = positioned[i]!.boundary;
		if (boundary?.kind !== 'event' || boundary.item.event.groupOrder !== null) return [];
		return anchors.flatMap((_other, j) => {
			const peer = positioned[j]!.boundary;
			return peer?.kind === 'event' && peer.item[mode]?.key === boundary.item[mode]?.key && peer.item.event.groupOrder !== null && Number.isFinite(peer.item.event.groupOrder) ? [j] : [];
		});
	});
	const successors = order.map(row => row.flatMap((relation, i) => relation === -1 ? [i] : []));
	const steps = historyCursorStops(chronology, anchors, mode);
	return { positioned, order, successors, cycles: chronologyCycles(order), floating, steps };
}

export interface FrontierCursor {
	/** The cursor's own position; `null` for Latest and numeric cursors. */
	position: PositionedHistoryAnchor | null; boundary: HistoryBoundary | null | undefined;
	/** False when the cursor itself has no usable position on this axis. */
	valid: boolean;
	applicable: readonly number[]; pending: readonly number[];
	floats: ReadonlySet<number>; cyclic: readonly number[]; exact: readonly number[];
}

export function frontierCursor(axis: FrontierAxis, chronology: HistoryChronology, mode: TimelineMode, cursor: HistoryCursor, baseline: number): FrontierCursor {
	const { positioned, order } = axis, count = positioned.length;
	const cursorEvent = cursor.kind === 'event' ? chronology.events.find(item => item.event.path === cursor.path && item.event.project?.id === cursor.projectId) : null;
	const cursorProject = cursor.kind === 'scene' || cursor.kind === 'scene-stop' ? chronology.projects.find(project => project.id === cursor.projectId) : null;
	const cursorSceneSlot = cursor.kind === 'scene' || cursor.kind === 'scene-stop' ? cursorProject?.manuscript.sceneIndex.get(cursor.path) : undefined;
	const cursorPosition = cursor.kind === 'boundary' ? positionHistoryAnchor(cursor.anchor, chronology, mode) : cursor.kind === 'event'
		? { boundary: cursorEvent?.[mode] ? { kind: 'event' as const, item: cursorEvent, side: cursor.side } : null, reason: 'Event has no usable position on this axis.', repair: !cursorEvent }
		: cursor.kind === 'scene' || cursor.kind === 'scene-stop' ? { boundary: mode === 'manuscript' && cursorSceneSlot !== undefined ? { kind: 'edge' as const, at: cursorProject!.offset + cursorSceneSlot + (cursor.kind === 'scene' && cursor.side === 'after' ? 1 : 0) } : null, reason: 'A Scene establishes only a current Manuscript slot, never a World date.', repair: cursorSceneSlot === undefined } : null;
	const cursorBoundary = cursorPosition?.boundary;
	const applicable: number[] = [], pending: number[] = [];
	if (cursor.kind !== 'latest') for (let i = 0; i < count; i++) {
		if (i === baseline) { applicable.push(i); continue; }
		const boundary = positioned[i]!.boundary; if (!boundary) continue;
		if (cursor.kind === 'numeric' || cursor.kind === 'world-stop') {
			const status = cursor.kind === 'world-stop' && mode === 'world' && boundary.kind === 'event' && historyWorldGroupKey(boundary.item) === cursor.key ? 'applicable' : historyBoundaryAt(boundary, mode, cursor.at);
			if (status === 'applicable') applicable.push(i); else if (status === 'pending') pending.push(i);
		} else if (cursorBoundary) {
			if (cursor.kind === 'scene-stop' && boundary.kind === 'event' && boundary.item.manuscript?.precision === 'scene' && boundary.item.manuscript.start === cursorProject!.offset + cursorSceneSlot!) { applicable.push(i); continue; }
			const relation = historyBoundaryOrder(boundary, cursorBoundary, mode);
			if (relation === -1 || relation === 0) applicable.push(i); else if (relation === null) pending.push(i);
		}
	}
	// Preserve a supported explicit-order chain alongside its unordered peers.
	const applicableSet = new Set(applicable);
	const floats = new Set(applicable.filter(i => {
		const peers = axis.floating[i]!.filter(j => applicableSet.has(j));
		return peers.some(j => order[i]![j] === null) && peers.some(a => peers.some(b => order[a]![b] === -1));
	}));
	const cyclic = axis.cycles.flatMap(group => { const own = group.filter(i => applicableSet.has(i)); return own.length > 1 ? own : []; });
	const exact = cursorBoundary?.kind === 'event' ? applicable.filter(i => {
		const own = positioned[i]!.boundary;
		return own?.kind === 'event' && historyBoundaryOrder(own, cursorBoundary, mode) === 0;
	}) : [];
	const valid = !((cursor.kind === 'numeric' || cursor.kind === 'world-stop') && !Number.isFinite(cursor.at)
		|| (cursor.kind === 'boundary' || cursor.kind === 'event' || cursor.kind === 'scene' || cursor.kind === 'scene-stop') && !cursorBoundary);
	return { position: cursorPosition, boundary: cursorBoundary, valid, applicable, pending, floats, cyclic, exact };
}

/** Select the establishing states at a valid cursor. `valueKey` compares state values;
 * a frontier that disagrees falls back to the states every frontier member follows. */
export function frontierSelect(axis: FrontierAxis, frame: FrontierCursor, valueKey: (index: number) => string): { selected: number[]; uncertain: number[] } {
	const { order } = axis, { applicable, pending, floats, cyclic, exact } = frame, cyclicSet = new Set(cyclic);
	// Exact Event establishes its own assertion; unresolved peers remain pending.
	let candidates = exact.length ? [...exact] : applicable.filter(i => !floats.has(i) && !cyclicSet.has(i)
		&& (cyclic.every(j => order[i]![j] === -1) || cyclic.every(j => order[i]![j] === 1)));
	let selected: number[] = [];
	while (candidates.length) {
		const candidateSet = new Set(candidates);
		const frontier = candidates.filter(i => !axis.successors[i]!.some(j => candidateSet.has(j)));
		if (!frontier.length) break;
		const values = frontier.map(valueKey);
		if (values.every(value => value === values[0])) { selected = frontier; break; }
		candidates = candidates.filter(i => frontier.every(j => order[i]![j] === -1));
	}
	const uncertain = [...new Set([...applicable, ...pending])].filter(i => !selected.includes(i) && !(selected.length && selected.every(j => order[i]![j] === -1)));
	return { selected, uncertain };
}
