import type { TimelineEventItem, TimelineManuscript, TimelineMode } from './timeline-view-model';

export interface NarrativeScope { start: number; end: number; key: string; precision: 'day' | 'month' | 'year' | 'period' | 'scene' | 'chapter'; }
export interface ChronologyEvent { event: TimelineEventItem; world: NarrativeScope | null; manuscript: NarrativeScope | null; }
export interface TimelineCursorStep { at: number; event?: string; anchor?: ChronologyEvent; label: string; ambiguous?: boolean; events?: readonly ChronologyEvent[]; }

/** Uses scene identity and Chapter membership, never the event item's display/spread positions. */
export function chronologyEvent(event: TimelineEventItem, manuscript: TimelineManuscript, offset = 0): ChronologyEvent {
	const date = event.date;
	const world = date ? { start: date.start, end: date.end, precision: date.precision, key: date.calendar ? date.calendar.key : `${date.precision}:${date.start}:${date.end}` } : null;
	const scene = event.scene?.path ? manuscript.sceneIndex.get(event.scene.path) : undefined;
	let position: NarrativeScope | null = null;
	if (scene !== undefined) position = { start: offset + scene, end: offset + scene + 1, precision: 'scene', key: `scene:${event.project?.id ?? ''}:${event.scene!.path}` };
	else if (!event.scene && event.chapter !== null) {
		const slots = manuscript.scenes.flatMap((path, index) => manuscript.sceneChapter.get(path) === event.chapter ? [index] : []);
		if (slots.length) position = { start: offset + Math.min(...slots), end: offset + Math.max(...slots) + 1, precision: 'chapter', key: `chapter:${event.project?.id ?? ''}:${event.chapter}` };
	}
	return { event, world, manuscript: position };
}

/**
 * A World label for one Event: the note's own date, plus where it lands on the shown calendar when that is
 * another calendar (custom calendars). Standard Events read exactly as before.
 */
export function chronologyDateText(event: TimelineEventItem): string {
	const calendar = event.date?.calendar;
	return calendar && calendar.label !== event.dateText ? `${event.dateText} (${calendar.label})` : event.dateText;
}

/** null means no authoritative ordering. No title, path or other-mode fallback is permitted. */
export function confirmedOrder(left: ChronologyEvent, right: ChronologyEvent, mode: TimelineMode): -1 | 0 | 1 | null {
	if (left === right || left.event === right.event) return 0;
	const a = left[mode], b = right[mode]; if (!a || !b) return null;
	if (a.end <= b.start) return -1; if (b.end <= a.start) return 1;
	if (a.key !== b.key) return null;
	// Calendar context: a phase is local order only; it never orders against an exact clock time.
	if (mode === 'world' && a.precision === 'day' && left.event.timeKind === right.event.timeKind && left.event.dayPart !== null && right.event.dayPart !== null && left.event.dayPart !== right.event.dayPart)
		return left.event.dayPart < right.event.dayPart ? -1 : 1;
	const x = left.event.groupOrder, y = right.event.groupOrder;
	return x !== null && y !== null && Number.isFinite(x) && Number.isFinite(y) && x !== y ? x < y ? -1 : 1 : null;
}

/** All-Event presentation steps. Neither sorting nor grouping supplies chronology evidence. */
export function timelineCursorSteps(events: readonly ChronologyEvent[], mode: TimelineMode): TimelineCursorStep[] {
	const steps: TimelineCursorStep[] = [], edges = new Map<number, TimelineCursorStep>();
	for (const item of events) {
		const scope = item[mode]; if (!scope) continue;
		if (mode === 'world' && scope.precision !== 'day') {
			for (const at of [scope.start, scope.end]) edges.set(at, { at, label: `${at === scope.start ? 'Within' : 'After'} ${chronologyDateText(item.event)}` });
		} else {
			const context = mode === 'world' ? `${chronologyDateText(item.event)} ${item.event.timeText}`.trim() : [item.event.project?.name,
				scope.precision === 'chapter' ? `Chapter: ${item.event.chapterName ?? item.event.chapter}` : `Scene: ${item.event.scene!.name}`].filter(Boolean).join(' · ');
			steps.push({ at: scope.start + (mode === 'world' ? item.event.dayPart ?? 0 : 0), event: item.event.path, anchor: item,
				label: `${item.event.title} · ${context}` });
		}
	}
	steps.push(...edges.values());
	steps.sort((a, b) => (a.anchor && b.anchor ? confirmedOrder(a.anchor, b.anchor, mode) : null) ?? a.at - b.at);
	if (steps.length) steps.unshift({ at: Math.min(...steps.map(step => step.at)) - 1, label: 'Before the first event' });
	return mode === 'world' ? worldTimeStops({ anchors: steps }) : steps;
}

export interface WorldTimeStop extends TimelineCursorStep { key: string; events: ChronologyEvent[]; }
/** Presentation grouping only. Keep interval boundaries; combine exact Events by their stated date/recognized time. */
export function worldTimeStops(history: { anchors: readonly TimelineCursorStep[] }): WorldTimeStop[] {
	const stops = new Map<string, WorldTimeStop>();
	for (const anchor of history.anchors) {
		const item = anchor.anchor, scope = item?.world;
		if (!item || !scope) { const key = `boundary:${anchor.at}:${anchor.label}`; stops.set(key, { at: anchor.at, label: anchor.label, key, events: [] }); continue; }
		const key = `${scope.key}:${item.event.dayPart ?? 'date'}`;
		let stop = stops.get(key);
		if (!stop) { stop = { at: anchor.at, label: [chronologyDateText(item.event), item.event.dayPart !== null ? item.event.timeText : ''].filter(Boolean).join(' '), key, events: [] }; stops.set(key, stop); }
		stop.events.push(item);
	}
	return [...stops.values()].sort((a, b) => a.at - b.at);
}
