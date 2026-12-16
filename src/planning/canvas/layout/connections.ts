import type { PlanningBox } from '../planning-layout';
import type { CanvasSide, PlanningCanvasSnapshot } from '../planning-canvas-adapter';
import { Board, bottom, centre, right, type BoardItem, type Point } from './board';

export interface ConnectionSides { readonly fromSide: CanvasSide; readonly toSide: CanvasSide }

/** Scores are in px of line: how much longer a clear line may be before the fault is accepted instead. */
const COST = { card: 1200, ownCard: 900, chapter: 250, summary: 60, bend: 3 } as const;
/** Obsidian pulls a curve out by at most this much; two facing sides need that distance, or the line bends back on itself. */
const PULL = 150, STUB = 7;
export const STRAIGHT_GAP = PULL + 2 * STUB + 1;
const SIDES: readonly CanvasSide[] = ['right', 'bottom', 'left', 'top'];
const OUTWARD: Record<CanvasSide, Point> = { left: { x: -1, y: 0 }, right: { x: 1, y: 0 }, top: { x: 0, y: -1 }, bottom: { x: 0, y: 1 } };
const STEPS = 20;

function port(box: PlanningBox, side: CanvasSide): Point {
	const middle = centre(box);
	return side === 'left' ? { x: box.x, y: middle.y } : side === 'right' ? { x: right(box), y: middle.y }
		: side === 'top' ? { x: middle.x, y: box.y } : { x: middle.x, y: bottom(box) };
}
const pullOf = (a: Point, d: Point): number => Math.min(PULL, Math.max(70, Math.hypot(d.x - a.x, d.y - a.y) / 2));
/** How far the line between two facing sides overshoots and turns back, in px; 0 for any other pair. */
export function bendsBack(from: PlanningBox, to: PlanningBox, { fromSide, toSide }: ConnectionSides): number {
	const out = OUTWARD[fromSide], into = OUTWARD[toSide];
	if (out.x + into.x || out.y + into.y) return 0;
	const start = port(from, fromSide), end = port(to, toSide), dx = end.x - start.x, dy = end.y - start.y;
	// Exactly in line, the curve runs over itself and looks straight.
	if (Math.abs(out.x ? dy : dx) < 1) return 0;
	const ahead = dx * out.x + dy * out.y - 2 * STUB;
	return Math.max(0, pullOf({ x: start.x + out.x * STUB, y: start.y + out.y * STUB }, { x: end.x + into.x * STUB, y: end.y + into.y * STUB }) - ahead);
}
/** The line native Canvas draws (Obsidian 1.15.1): 7 px straight out of each side, then a curve pulled out by 70–150 px. */
export function connectionLine(from: PlanningBox, to: PlanningBox, { fromSide, toSide }: ConnectionSides): Point[] {
	const start = port(from, fromSide), end = port(to, toSide), out = OUTWARD[fromSide], into = OUTWARD[toSide];
	const a = { x: start.x + out.x * STUB, y: start.y + out.y * STUB }, d = { x: end.x + into.x * STUB, y: end.y + into.y * STUB };
	const pull = pullOf(a, d);
	const b = { x: a.x + out.x * pull, y: a.y + out.y * pull }, c = { x: d.x + into.x * pull, y: d.y + into.y * pull };
	const points = [start];
	for (let step = 0; step <= STEPS; step++) {
		const t = step / STEPS, m = 1 - t, p = m * m * m, q = 3 * t * m * m, r = 3 * t * t * m, s = t * t * t;
		points.push({ x: p * a.x + q * b.x + r * c.x + s * d.x, y: p * a.y + q * b.y + r * c.y + s * d.y });
	}
	points.push(end);
	return points;
}
export function lineLength(line: readonly Point[]): number {
	let length = 0;
	for (let i = 1; i < line.length; i++) length += Math.hypot(line[i]!.x - line[i - 1]!.x, line[i]!.y - line[i - 1]!.y);
	return length;
}
function bounds(line: readonly Point[]): PlanningBox {
	let left = Infinity, top = Infinity, far = -Infinity, low = -Infinity;
	for (const { x, y } of line) { left = Math.min(left, x); top = Math.min(top, y); far = Math.max(far, x); low = Math.max(low, y); }
	return { x: left, y: top, width: far - left, height: low - top };
}
const touches = (a: PlanningBox, b: PlanningBox): boolean => a.x <= right(b) && right(a) >= b.x && a.y <= bottom(b) && bottom(a) >= b.y;
function segmentHits(a: Point, b: Point, box: PlanningBox): boolean {
	const left = box.x, top = box.y, far = left + box.width, low = top + box.height;
	if (a.x < left && b.x < left || a.x > far && b.x > far || a.y < top && b.y < top || a.y > low && b.y > low) return false;
	let enter = 0, leave = 1;
	const dx = b.x - a.x, dy = b.y - a.y;
	if (Math.abs(dx) > 1e-9) { const p = (left - a.x) / dx, q = (far - a.x) / dx; enter = Math.max(enter, Math.min(p, q)); leave = Math.min(leave, Math.max(p, q)); }
	if (Math.abs(dy) > 1e-9) { const p = (top - a.y) / dy, q = (low - a.y) / dy; enter = Math.max(enter, Math.min(p, q)); leave = Math.min(leave, Math.max(p, q)); }
	return enter <= leave;
}
export function lineCrosses(line: readonly Point[], box: PlanningBox): boolean {
	for (let i = 1; i < line.length; i++) if (segmentHits(line[i - 1]!, line[i]!, box)) return true;
	return false;
}
const grow = (box: PlanningBox, by: number): PlanningBox => ({ x: box.x - by, y: box.y - by, width: box.width + 2 * by, height: box.height + 2 * by });
const shrink = (box: PlanningBox): PlanningBox => ({ x: box.x + 4, y: box.y + 4, width: Math.max(1, box.width - 8), height: Math.max(1, box.height - 8) });

/** What a line may run into. Objects that hold or are one of its ends are never in its way. */
export interface Surroundings { readonly cards: readonly BoardItem[]; readonly chapters: readonly BoardItem[] }
/** `reach` limits the scan to what lies near an area; a line never leaves the box around its ends by more than a curve. */
export function surroundings(board: Board, area?: PlanningBox): Surroundings {
	const near = area ? board.items.filter(item => touches(item.box, area)) : board.items;
	return { cards: near.filter(item => !item.group), chapters: near.filter(item => item.chapter !== null) };
}
export function areaAround(boxes: readonly PlanningBox[], reach = 200): PlanningBox {
	const x = Math.min(...boxes.map(box => box.x)) - reach, y = Math.min(...boxes.map(box => box.y)) - reach;
	return { x, y, width: Math.max(...boxes.map(right)) + reach - x, height: Math.max(...boxes.map(bottom)) + reach - y };
}

/** A chosen connection and how many unrelated cards it still runs across. */
export interface PlannedLine extends ConnectionSides { readonly crossed: number }
export interface ScoredLine extends PlannedLine { readonly cost: number }
/** Length plus the price of every fault: crossing cards, its own card, other Chapters or a Summary. */
export function scoreLine(near: Surroundings, from: PlanningBox, to: PlanningBox, sides: ConnectionSides, limit = Infinity): ScoredLine {
	const line = connectionLine(from, to, sides), box = bounds(line);
	let cost = lineLength(line) + bendsBack(from, to, sides) * COST.bend, crossed = 0;
	// The first and last stretch touch the cards they belong to.
	if (lineCrosses(line.slice(2), shrink(from))) cost += COST.ownCard;
	if (lineCrosses(line.slice(0, -2), shrink(to))) cost += COST.ownCard;
	for (const { box: card } of near.cards) {
		if (cost >= limit) break;
		if (card === from || card === to || !touches(card, box) || sameBox(card, from) || sameBox(card, to)) continue;
		if (lineCrosses(line, card)) { crossed++; cost += COST.card; }
	}
	for (const { box: chapter, inset } of near.chapters) {
		if (cost >= limit) break;
		if (!touches(chapter, box) || sameBox(chapter, from) || sameBox(chapter, to)) continue;
		// A line that hugs the edge of a Chapter it has nothing to do with looks as wrong as one that runs through it.
		if (!holds(chapter, from) && !holds(chapter, to)) { if (lineCrosses(line, grow(chapter, 15))) cost += COST.chapter; }
		else if (lineCrosses(line, { ...chapter, height: Math.min(chapter.height, inset - 50) })) cost += COST.summary;
	}
	return { ...sides, cost, crossed };
}
const sameBox = (a: PlanningBox, b: PlanningBox): boolean => a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
const holds = (group: PlanningBox, box: PlanningBox): boolean => group.x <= box.x && group.y <= box.y && right(group) >= right(box) && bottom(group) >= bottom(box);

/** The pair of sides with the shortest clear line. Equal pairs keep the order right, bottom, left, top. */
export function bestSides(near: Surroundings, from: PlanningBox, to: PlanningBox, limit = Infinity): ScoredLine {
	const pairs = SIDES.flatMap(fromSide => SIDES.map(toSide => {
		const a = port(from, fromSide), b = port(to, toSide);
		return { fromSide, toSide, straight: Math.hypot(a.x - b.x, a.y - b.y) };
	})).sort((a, b) => a.straight - b.straight);
	let best: ScoredLine | undefined;
	for (const { fromSide, toSide, straight } of pairs) {
		if (best && straight >= Math.min(best.cost, limit)) break;
		const scored = scoreLine(near, from, to, { fromSide, toSide }, best?.cost);
		if (!best || scored.cost < best.cost - 1e-6) best = scored;
	}
	return best!;
}

/** Sides for a connection between two objects on the board, for every connection Saga creates. */
export function connectionSides(board: Board, fromId: string, toId: string): PlannedLine {
	const from = board.require(fromId).box, to = board.require(toId).box;
	const { fromSide, toSide, crossed } = bestSides(surroundings(board, areaAround([from, to])), from, to);
	return { fromSide, toSide, crossed };
}
/** Native Canvas's own sides for a new connection, and the ones Saga used before it chose sides. */
export const DEFAULT_SIDES: ConnectionSides = { fromSide: 'right', toSide: 'left' };
/**
 * Sides for a new connection between two objects of a snapshot, for every connection Saga creates. A Canvas the board
 * refuses (invalid geometry or duplicate IDs elsewhere) or a missing end gets the default sides: the caller still checks
 * both ends, and a connection is never refused only because its sides could not be chosen.
 */
export function facingSides(snapshot: PlanningCanvasSnapshot, fromId: string, toId: string): ConnectionSides {
	let board: Board;
	try { board = Board.read(snapshot); } catch { return DEFAULT_SIDES; }
	if (fromId === toId || !board.get(fromId) || !board.get(toId)) return DEFAULT_SIDES;
	const { fromSide, toSide } = connectionSides(board, fromId, toId);
	return { fromSide, toSide };
}
/**
 * New sides for an existing connection after Saga moved one of its ends, or null while its sides still serve: they change
 * only when others give a clearly better line, so a choice the author made is not undone for a few pixels.
 */
export function refreshedSides(board: Board, fromId: string, toId: string, current: ConnectionSides): ConnectionSides | null {
	const from = board.require(fromId).box, to = board.require(toId).box, near = surroundings(board, areaAround([from, to]));
	const best = bestSides(near, from, to);
	return scoreLine(near, from, to, current).cost > best.cost * 1.25 + 40 ? { fromSide: best.fromSide, toSide: best.toSide } : null;
}
