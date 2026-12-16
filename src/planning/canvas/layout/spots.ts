import type { PlanningBox } from '../planning-layout';
import { areaAround, bestSides, STRAIGHT_GAP, connectionLine, lineCrosses, surroundings, type ConnectionSides, type PlannedLine, type ScoredLine } from './connections';
import { bottom, boxAt, centre, GAP, isFree, nearestFree, right, type Board, type BoardItem, type Size } from './board';

/** A line of at most this cost still looks connected; past it, the next-best area is tried first. */
export const NEARBY = 1000;
/** Distance from a Chapter to the cards around it, and between their levels. From its partner a card keeps `STRAIGHT_GAP`. */
export const CHAPTER_GAP = 140;
const LEVEL_GAP = 80, LEVELS = 4, COLUMNS = 4;
/** Connected neighbours at the same height stand this far apart, so the line between them has room. */
const LINKED_GAP = 100;
/** Positions whose far connections are compared; the others already lose on the connection to the partner. */
const FINALISTS = 12;
const COST = { coversLine: 300, beside: 260, above: 30, otherEnd: 0.35, leavesLane: 700, offLane: 0.5 } as const;

export interface Link { readonly nodeId: string; /** The connection runs from the node to the new card. */ readonly outgoing: boolean }
export interface SpotRequest {
	readonly size: Size;
	/** The object the card belongs next to. */
	readonly partner: Link;
	/** Other connections of the card; they steer the choice without pulling it away from its partner. */
	readonly others?: readonly Link[];
	/** Preferred top edge, for a Thread's lane. */
	readonly lane?: number;
	/** Which groups around the partner may hold the card. */
	readonly inside: readonly BoardItem[];
	/** A connection that is replaced by this card, so it is not in the way. */
	readonly replacedEdgeId?: string;
	/** Extra price of a position above the partner. */
	readonly above?: number;
}
export interface Spot { readonly box: PlanningBox; readonly cost: number; readonly line: PlannedLine; readonly otherLines: readonly PlannedLine[] }

function candidates(board: Board, partner: BoardItem, { size, lane, others = [] }: SpotRequest): PlanningBox[] {
	const { width, height } = size, box = partner.box, middle = centre(box), step = width + GAP;
	const tops = new Set<number>([middle.y - height / 2]);
	for (const shell of [partner, ...board.groupsOf(partner.id)]) for (let level = 0; level < LEVELS; level++) {
		tops.add(Math.max(bottom(shell.box) + CHAPTER_GAP, bottom(box) + STRAIGHT_GAP) + level * (height + LEVEL_GAP));
		tops.add(Math.min(shell.box.y - CHAPTER_GAP, box.y - STRAIGHT_GAP) - height - level * (height + LEVEL_GAP));
	}
	if (lane !== undefined) tops.add(lane);
	const lefts = new Set<number>([right(box) + STRAIGHT_GAP, box.x - width - STRAIGHT_GAP]);
	for (let column = -COLUMNS; column <= COLUMNS; column++) for (const part of [0, 0.5]) lefts.add(middle.x - width / 2 + (column + part) * step);
	const reach = COLUMNS * step + box.width / 2, linked = new Set(others.map(link => link.nodeId));
	const result = new Map<string, PlanningBox>();
	const add = (x: number, y: number) => { const spot = boxAt({ x, y }, size); result.set(`${spot.x},${spot.y}`, spot); };
	for (const y of tops) {
		for (const x of lefts) add(x, y);
		// Snug beside whatever already stands at this height.
		for (const item of board.items) if (!item.group && item.box.y < y + height + GAP && bottom(item.box) + GAP > y
			&& Math.abs(centre(item.box).x - middle.x) < reach) {
			const gap = linked.has(item.id) ? LINKED_GAP : GAP;
			add(right(item.box) + gap, y); add(item.box.x - width - gap, y);
		}
	}
	return [...result.values()];
}

/**
 * The free position with the best connection: short, crossing nothing and covering no line that is already there.
 * Equal scores go to the lower, then the more central, then the right position. Moves nothing.
 */
export function bestSpot(board: Board, request: SpotRequest): Spot | null {
	const partner = board.require(request.partner.nodeId), { lane, above = COST.above } = request;
	const inside = new Set(request.inside.map(group => group.id)), middle = centre(partner.box);
	const others = (request.others ?? []).map(link => ({ link, item: board.require(link.nodeId) }));
	const spots = candidates(board, partner, request).map(box => {
		const dx = Math.max(box.x - right(partner.box), partner.box.x - right(box), 0), dy = Math.max(box.y - bottom(partner.box), partner.box.y - bottom(box), 0);
		// Beside reads as the next item of the book; below and above read as belonging to this one.
		const price = (dy === 0 && lane === undefined ? COST.beside : box.y < partner.box.y ? above : 0) + (lane === undefined || box.y === Math.round(lane) ? 0 : COST.leavesLane + Math.abs(box.y - lane) * COST.offLane);
		return { box, price, least: Math.hypot(dx, dy) + price };
	}).sort((a, b) => a.least - b.least || b.box.y - a.box.y || Math.abs(centre(a.box).x - middle.x) - Math.abs(centre(b.box).x - middle.x) || b.box.x - a.box.x);
	if (!spots.length) return null;
	const area = areaAround([partner.box, ...spots.map(spot => spot.box)]);
	const near = surroundings(board, area), obstacles = board.items.filter(item => item.group && inside.has(item.id) || touching(item.box, area));
	const lines = board.edges.filter(edge => edge.id !== request.replacedEdgeId).map(edge => {
		const from = board.require(edge.from).box, to = board.require(edge.to).box, { fromSide, toSide } = edge.data;
		const sides = { fromSide: isSide(fromSide) ? fromSide : 'right', toSide: isSide(toSide) ? toSide : 'left' } as const;
		return connectionLine(from, to, sides);
	}).filter(line => lineCrosses(line, area));
	const finalists: { box: PlanningBox; cost: number; main: ScoredLine }[] = [], count = others.length ? FINALISTS : 1;
	for (const { box, price, least } of spots) {
		const limit = finalists.length < count ? Infinity : finalists.at(-1)!.cost;
		if (least >= limit) break;
		if (!isFree({ items: obstacles }, box, inside)) continue;
		const main = request.partner.outgoing ? bestSides(near, partner.box, box, limit - price) : bestSides(near, box, partner.box, limit - price);
		let cost = main.cost + price;
		if (cost >= limit) continue;
		const grown = { x: box.x - 10, y: box.y - 10, width: box.width + 20, height: box.height + 20 };
		for (const line of lines) if (cost < limit && lineCrosses(line, grown)) cost += COST.coversLine;
		if (cost >= limit - 1e-6) continue;
		const at = finalists.findIndex(item => cost < item.cost - 1e-6);
		finalists.splice(at < 0 ? finalists.length : at, 0, { box, cost, main });
		if (finalists.length > count) finalists.pop();
	}
	let best: Spot | null = null;
	for (const { box, cost: own, main } of finalists) {
		let cost = own;
		const otherSides = others.map(({ link, item }) => {
			const local = surroundings(board, areaAround([item.box, box])), side = link.outgoing ? bestSides(local, item.box, box) : bestSides(local, box, item.box);
			// Length barely counts for the far end: it may be half a book away.
			cost += (side.cost - Math.min(side.cost, distance(item.box, box))) * COST.otherEnd;
			return side;
		});
		if (!best || cost < best.cost - 1e-6) best = { box, cost, line: pick(main), otherLines: otherSides.map(pick) };
	}
	return best;
}
const pick = ({ fromSide, toSide, crossed }: ScoredLine): PlannedLine => ({ fromSide, toSide, crossed });
const touching = (a: PlanningBox, b: PlanningBox): boolean => a.x <= right(b) + 100 && right(a) + 100 >= b.x && a.y <= bottom(b) + 100 && bottom(a) + 100 >= b.y;
const isSide = (value: unknown): value is ConnectionSides['fromSide'] => value === 'left' || value === 'right' || value === 'top' || value === 'bottom';
const distance = (a: PlanningBox, b: PlanningBox): number => Math.hypot(centre(a).x - centre(b).x, centre(a).y - centre(b).y);

/** The nearest free position of any kind, for a place so crowded that no regular position is open. */
export function anySpot(board: Board, request: SpotRequest): Spot | null {
	const partner = board.require(request.partner.nodeId), middle = centre(partner.box);
	const box = nearestFree(board, request.size, { x: middle.x - request.size.width / 2, y: bottom(partner.box) + STRAIGHT_GAP }, new Set(request.inside.map(group => group.id)));
	if (!box) return null;
	const join = (link: Link): ScoredLine => {
		const item = board.require(link.nodeId).box, near = surroundings(board, areaAround([item, box]));
		return link.outgoing ? bestSides(near, item, box) : bestSides(near, box, item);
	};
	const main = join(request.partner);
	return { box, cost: main.cost, line: pick(main), otherLines: (request.others ?? []).map(link => pick(join(link))) };
}
