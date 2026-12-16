import type { PlanningCanvasSnapshot } from '../planning-canvas-adapter';
import { Board, byPosition, type BoardItem } from './board';

export interface ThreadLine {
	readonly previousId: string | null;
	readonly nextId: string | null;
	/** A plain line from the previous to the next event, which the new event takes over. */
	readonly replacedEdgeId: string | null;
}
/**
 * The events a new event of a Thread connects to, in manuscript order of the scenes they are attached to. Only the next
 * event is named when the new one comes first. An event without a scene has no place in the order and is never used.
 */
export function threadLine(snapshot: PlanningCanvasSnapshot, scenes: readonly string[], threadId: string, scenePath: string): ThreadLine {
	const board = Board.read(snapshot), place = new Map(scenes.map((path, index) => [path, index])), own = place.get(scenePath);
	const none: ThreadLine = { previousId: null, nextId: null, replacedEdgeId: null };
	if (own === undefined) return none;
	const events = board.items.filter(item => item.threadId === threadId).flatMap((item): { item: BoardItem; at: number }[] => {
		const attached = board.edges.flatMap(edge => edge.from === item.id ? [edge.to] : edge.to === item.id ? [edge.from] : [])
			.flatMap(id => place.get(board.get(id)?.scene ?? '') ?? []);
		return attached.length ? [{ item, at: Math.min(...attached) }] : [];
	}).sort((a, b) => a.at - b.at || a.item.box.x - b.item.box.x || byPosition(a.item, b.item));
	const previous = events.filter(event => event.at <= own).at(-1)?.item, next = events.find(event => event.at > own)?.item;
	if (!previous) return next ? { ...none, nextId: next.id } : none;
	// A label or colour makes a line the author's own; it stays, and the new event hangs from the previous one.
	const between = next ? board.edges.filter(edge => edge.from === previous.id && edge.to === next.id) : [];
	const plain = between.length === 1 && !between[0]!.data.label && between[0]!.data.color === undefined ? between[0]! : null;
	return { previousId: previous.id, nextId: plain ? next!.id : null, replacedEdgeId: plain?.id ?? null };
}
