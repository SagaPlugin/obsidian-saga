import { boxContains, type PlanningBox } from '../planning-layout';
import { bottom, centre, contentArea, GROUP_PADDING, keepsArrangement, right, type Board, type BoardItem } from './board';

interface Span { readonly top: number; readonly bottom: number }
const EVERYTHING: Span = { top: -Infinity, bottom: Infinity };

/** Chapters (and scenes without one) that stand beside each other form a row of the book. */
function bookRows(board: Board): Span[] {
	const rows: { top: number; bottom: number }[] = [];
	for (const item of board.items) {
		if (item.chapter === null && (item.scene === null || board.chapterOf(item.id))) continue;
		const last = rows[rows.length - 1];
		if (last && item.box.y < last.bottom) last.bottom = Math.max(last.bottom, bottom(item.box));
		else rows.push({ top: item.box.y, bottom: bottom(item.box) });
	}
	return rows;
}
/** The height a row of the book reaches over: halfway to the rows above and below it, with the loose cards in between. */
export function rowAround(board: Board, box: PlanningBox): Span {
	const rows = bookRows(board), touched = rows.filter(row => row.top < bottom(box) && row.bottom > box.y);
	if (!touched.length) return EVERYTHING;
	const first = rows.indexOf(touched[0]!), last = rows.indexOf(touched[touched.length - 1]!);
	return { top: first > 0 ? (rows[first - 1]!.bottom + rows[first]!.top) / 2 : -Infinity,
		bottom: last < rows.length - 1 ? (rows[last]!.bottom + rows[last + 1]!.top) / 2 : Infinity };
}

/**
 * Whether an object belongs to a row: by the Chapter or scene it is connected to, else by where it stands. A Thread lane
 * or a card between two rows goes with the row it talks about.
 */
export function rowHolds(board: Board, row: Span, item: BoardItem): boolean {
	const inside = (box: PlanningBox) => { const { y } = centre(box); return y >= row.top && y <= row.bottom; };
	if (item.group || item.scene !== null) return inside(item.box);
	const partners = board.partnersOf(item.id);
	return partners.length ? partners.some(partner => inside(partner.box)) && (inside(item.box) || partners.every(partner => inside(partner.box))) : inside(item.box);
}

/** Everything that moves as one: an object with the outermost group it is in, apart from the groups being widened. */
function unitOf(board: Board, item: BoardItem, holders: ReadonlySet<string>): BoardItem {
	return board.groupsOf(item.id).filter(group => !holders.has(group.id)).at(-1) ?? item;
}
function moved(board: Board, holders: readonly string[], moves: (unit: BoardItem) => boolean, dx: number, dy: number): Board {
	const holding = new Set(holders), boxes = new Map<string, PlanningBox>();
	for (const item of board.items) {
		if (holding.has(item.id)) boxes.set(item.id, { ...item.box, width: item.box.width + dx, height: item.box.height + dy });
		else if (moves(unitOf(board, item, holding))) boxes.set(item.id, { ...item.box, x: item.box.x + dx, y: item.box.y + dy });
	}
	return board.withBoxes(boxes);
}

/**
 * Inserts a column of empty space: everything past `at` in this row of the book moves right together, loose cards
 * included, and the groups around the place (`holders`, innermost first) widen. Null when that would disturb anything.
 */
export function openColumn(board: Board, at: number, by: number, place: PlanningBox, holders: readonly string[]): Board | null {
	if (by <= 0) return board;
	const wide = holders.filter(id => right(board.require(id).box) >= at).map(id => board.require(id));
	const attempt = (row: Span, reach: (box: PlanningBox) => Span, standing = false): Board | null => {
		// With `standing`, a free card that stands in the row moves with it too, even when it talks about another row.
		const within = (unit: BoardItem, span: Span) => rowHolds(board, span, unit)
			|| standing && !unit.group && unit.scene === null && centre(unit.box).y >= span.top && centre(unit.box).y <= span.bottom;
		// A widened group can be taller than this row; whatever stands beside it moves as well.
		const after = moved(board, wide.map(item => item.id), unit => centre(unit.box).x >= at && within(unit, row)
			|| wide.some(holder => unit.box.x >= right(holder.box) && within(unit, reach(holder.box))), by, 0);
		return keepsArrangement(board, after) ? after : null;
	};
	// Before the whole Canvas moves as one row, the row also takes the free cards standing in it.
	return attempt(rowAround(board, place), box => rowAround(board, box))
		?? attempt(rowAround(board, place), box => rowAround(board, box), true) ?? attempt(EVERYTHING, () => EVERYTHING);
}
/** Inserts a band of empty space: everything that lies wholly below `at` moves down together; holders get taller. */
export function openBand(board: Board, at: number, by: number, holders: readonly string[]): Board | null {
	if (by <= 0) return board;
	const after = moved(board, holders.filter(id => bottom(board.require(id).box) >= at), unit => unit.box.y >= at, 0, by);
	return keepsArrangement(board, after) ? after : null;
}

/** Grows a group, and the groups around it, until `box` fits with padding. Others move only if they are in the way. */
export function growToHold(board: Board, groupId: string, box: PlanningBox): Board | null {
	const chain = [groupId, ...board.groupsOf(groupId).map(group => group.id)];
	const boxes = new Map<string, PlanningBox>();
	let content = box;
	for (const id of chain) {
		const group = board.require(id).box;
		const next = { ...group, width: Math.max(group.width, right(content) + GROUP_PADDING.side - group.x),
			height: Math.max(group.height, bottom(content) + GROUP_PADDING.bottom - group.y) };
		if (next.width !== group.width || next.height !== group.height) boxes.set(id, next);
		content = next;
	}
	const plain = board.withBoxes(boxes);
	if (keepsArrangement(board, plain)) return plain;
	const group = board.require(groupId).box, area = contentArea(board.require(groupId));
	const wider = openColumn(board, right(group), right(box) - area.right, group, chain);
	return wider && openBand(wider, bottom(group), bottom(box) - area.bottom, chain);
}

/**
 * Inserts a column inside one Chapter. With `band`, only that row of a grid moves, so the rest of the grid keeps its
 * columns. Cards connected to scenes that move go with them when nothing is in the way.
 */
export function openColumnInside(board: Board, chapterId: string, at: number, by: number, band: PlanningBox | null): Board | null {
	const chapter = board.require(chapterId), chain = [chapterId, ...board.groupsOf(chapterId).map(group => group.id)];
	const inRow = (box: PlanningBox) => !band || box.y < bottom(band) && bottom(box) > band.y;
	const shifting = board.contentsOf(chapterId).filter(item => centre(item.box).x >= at && inRow(item.box));
	const slack = contentArea(chapter).right - Math.max(...shifting.map(item => right(item.box)));
	if (slack < by && !band) return openColumn(board, at, by, chapter.box, chain);
	const widened = slack < by ? openColumn(board, right(chapter.box), by - slack, chapter.box, chain) : board;
	if (!widened) return null;
	const ids = new Set(shifting.map(item => item.id));
	const followers = board.items.filter(item => !item.group && !boxContains(chapter.box, item.box)
		&& board.edges.some(edge => edge.from === item.id && ids.has(edge.to) || edge.to === item.id && ids.has(edge.from))
		&& board.require(item.id).box === widened.require(item.id).box).map(item => item.id);
	for (const extra of [followers, []]) {
		const boxes = new Map([...ids, ...extra].map(id => { const { box } = widened.require(id); return [id, { ...box, x: box.x + by }] as const; }));
		const after = widened.withBoxes(boxes);
		if (keepsArrangement(board, after)) return after;
	}
	return null;
}
