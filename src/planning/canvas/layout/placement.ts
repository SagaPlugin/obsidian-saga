import { boxContains, groupContentInset, type PlanningBox, type PlanningGeometryChange } from '../planning-layout';
import type { PlanningCanvasSnapshot } from '../planning-canvas-adapter';
import { connectionSides, type PlannedLine } from './connections';
import { Board, bottom, boxAt, byPosition, centre, contentArea, GAP, GROUP_PADDING, isFree, keepsArrangement, nearestFree, right, type BoardItem, type Point, type Size } from './board';
import { growToHold, openBand, openColumn, openColumnInside, rowAround, rowHolds } from './room';
import { anySpot, bestSpot, CHAPTER_GAP, NEARBY, type Link, type Spot, type SpotRequest } from './spots';

/**
 * Where Saga puts what it adds to the Planning Canvas. Pure and deterministic: every function reads one snapshot and
 * returns a position with the moves that make room for it, or throws without a partial result. Every feature uses it; the
 * rules and decisions CL-01–CL-13 are in docs/planning-module.md (Insertion / layout).
 */
export interface Placement {
	readonly box: PlanningBox;
	/** Moves and resizes of existing objects, to be applied in the same write as the new one. */
	readonly changes: readonly PlanningGeometryChange[];
}
export interface ConnectedPlacement extends Placement {
	/** Each requested connection, in the order of the request: the partner first. */
	readonly lines: readonly PlannedLine[];
}
/** The paths of the book's folders and scenes in Binder order, a folder before its contents. */
export type Manuscript = readonly string[];
const orderOf = (book: Manuscript): ((path: string) => number) => { const order = new Map(book.map((path, at) => [path, at])); return path => order.get(path) ?? -1; };
/** A clicked or selected place. A click is where the new object's top left corner should go. */
export interface Aim { readonly click?: Point; readonly groupId?: string }

const SCENE_LABEL = 40, CHAPTER_LABEL = 60;
/** A card at most this far outside its Chapter stays where it is and the Chapter grows around it. */
const BESIDE_CHAPTER = 160;
/** An empty Chapter holds one scene without growing: the Summary band, one card and the padding. */
export const CHAPTER_SIZE: Size = { width: 380, height: 415 };

const ids = (items: readonly BoardItem[]): Set<string> => new Set(items.map(item => item.id));
const parentFolder = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
const placed = (before: Board, after: Board, box: PlanningBox): Placement => ({ box, changes: after.changesFrom(before) });
const noRoom = (): never => { throw new Error('Planning insertion has no safe free space. Existing Canvas content was left unchanged.'); };
/** The last line of defence: the position is free, nothing else was disturbed and a scene is in exactly its own Chapter. */
function accept(before: Board, after: Board | null, box: PlanningBox, inside: readonly string[], label: number, chapter?: string): Placement | null {
	if (!after || !isFree(after, box, new Set(inside), label) || !keepsArrangement(before, after)) return null;
	if (chapter !== undefined) {
		const around = after.groupsAround(box).filter(group => group.chapter), inner = around[0];
		if (inner?.id !== chapter || around.slice(1).some(group => !boxContains(group.box, inner.box) || boxContains(inner.box, group.box))) return null;
	}
	return placed(before, after, box);
}

/* Clicked and selected places */

function aimedGroups(board: Board, { click, groupId }: Aim): readonly BoardItem[] {
	if (groupId) return [board.require(groupId), ...board.groupsOf(groupId)];
	return click ? board.groupsAround({ x: click.x, y: click.y, width: 0, height: 0 }) : [];
}
/** The clicked spot, else the nearest free one in the same group, else the nearest one just outside it. */
function aimed(board: Board, aim: Aim, size: Size, label: number): Placement | null {
	if (!aim.click && !aim.groupId) return null;
	const groups = aimedGroups(board, aim), area = groups[0] && contentArea(groups[0]);
	const ideal = aim.click ?? { x: area!.left, y: area!.top };
	for (let outer = 0; outer <= groups.length; outer++) {
		const box = nearestFree(board, size, ideal, ids(groups.slice(outer)), label);
		if (box) return placed(board, board, box);
		if (!aim.groupId || outer) continue;
		// A selected group is a target, not a hint: it grows rather than losing the new object.
		const contents = board.contentsOf(aim.groupId);
		const grown = boxAt({ x: contents.length ? Math.max(...contents.map(item => right(item.box))) + GAP : area!.left, y: area!.top }, size);
		const accepted = accept(board, growToHold(board, aim.groupId, grown), grown, groups.map(group => group.id), label);
		if (accepted) return accepted;
	}
	return null;
}

/* Rows of the book */

/** The position directly after (or before) an object in its row. The row opens there when the place is taken. */
function besideInRow(board: Board, anchor: PlanningBox, size: Size, top: number, before: boolean, holders: readonly BoardItem[], label: number): Placement | null {
	const inside = holders.map(group => group.id), holding = new Set(inside);
	const box = boxAt({ x: before ? anchor.x - GAP - size.width : right(anchor) + GAP, y: top }, size);
	const direct = accept(board, board, box, inside, label) ?? (holders[0] ? accept(board, growToHold(board, holders[0].id, box), box, inside, label) : null);
	if (direct) return direct;
	// Before the first object: the row moves right and the new one takes its place.
	const at = before ? anchor.x : right(anchor) + 1, target = before ? { ...box, x: anchor.x } : box;
	const blocking = board.items.filter(item => !holding.has(item.id) && centre(item.box).x >= at
		&& item.box.y - item.label < bottom(target) + GAP && bottom(item.box) + GAP > target.y - label);
	const needed = right(target) + GAP - Math.min(...blocking.map(item => item.box.x));
	for (const by of [needed, size.width + GAP]) {
		if (!(by > 0) || !Number.isFinite(by)) continue;
		const opened = openColumn(board, at, by, anchor, inside);
		const accepted = accept(board, opened && holders[0] ? growToHold(opened, holders[0].id, target) : opened, target, inside, label);
		if (accepted) return accepted;
	}
	return null;
}
function below(board: Board, anchor: PlanningBox, size: Size, holders: readonly BoardItem[], label: number): Placement | null {
	const inside = holders.map(group => group.id), box = boxAt({ x: anchor.x, y: bottom(anchor) + GAP + label }, size);
	for (const opened of [board, openBand(board, bottom(anchor), size.height + GAP + label, inside)]) {
		const accepted = accept(board, opened && holders[0] ? growToHold(opened, holders[0].id, box) : opened, box, inside, label);
		if (accepted) return accepted;
	}
	return null;
}
/** Where a book starts: the middle of an empty Canvas, else under what the author already has there. */
function start(board: Board): Point {
	return board.items.length ? { x: Math.min(...board.items.map(item => item.box.x)), y: Math.max(...board.items.map(item => bottom(item.box))) + 200 } : { x: 0, y: 0 };
}

/** Chapters and scenes without one on the Canvas, with their paths, in manuscript order. */
function spineOf(board: Board, index: (path: string) => number): { path: string; item: BoardItem }[] {
	return board.items.flatMap(item => item.chapter ? [{ path: item.chapter, item }] : item.scene !== null && !board.chapterOf(item.id) ? [{ path: item.scene, item }] : [])
		.filter(({ path }) => index(path) >= 0).sort((a, b) => index(a.path) - index(b.path));
}

/* Chapters */

export interface ChapterRequest extends Aim {
	/** Its manuscript folder; null for a Chapter without one, which goes last. */
	readonly folder: string | null;
	readonly size?: Size;
	/** The Act group of its Act folder: the Chapter goes inside it, also as the Act's only Chapter. */
	readonly actId?: string;
}
/** After the Chapter before it in the book, in the same row and the same Act. */
export function placeChapter(snapshot: PlanningCanvasSnapshot, book: Manuscript, request: ChapterRequest): Placement {
	return chapterOn(Board.read(snapshot), book, request);
}
function chapterOn(board: Board, book: Manuscript, request: ChapterRequest): Placement {
	const size = request.size ?? CHAPTER_SIZE, { folder } = request;
	const clicked = aimed(board, request, size, CHAPTER_LABEL);
	if (clicked) return clicked;
	const index = orderOf(book), own = folder === null ? -1 : index(folder), spine = spineOf(board, index).filter(({ path }) => path !== folder);
	// A connected Chapter for a parent folder holds the Chapters of its subfolders.
	const parents = folder === null ? [] : spine.filter(({ path }) => folder.startsWith(`${path}/`)), parent = parents.at(-1)?.item;
	const order = spine.filter(entry => !parents.includes(entry));
	const previous = order.filter(({ path }) => own < 0 || index(path) < own).at(-1), next = own < 0 ? undefined : order.find(({ path }) => index(path) > own);
	const sameAct = (entry: { path: string } | undefined): boolean => !!entry && (folder === null || parentFolder(entry.path) === parentFolder(folder));
	if (parent && !sameAct(previous) && !sameAct(next)) {
		const inside = aimed(board, { groupId: parent.id }, size, CHAPTER_LABEL);
		if (inside) return inside;
	}
	if (request.actId && !sameAct(previous) && !sameAct(next)) {
		// The Act's first Chapter on the Canvas: where an Act group keeps its Chapters, under its name label.
		const act = board.require(request.actId);
		const inside = aimed(board, { groupId: act.id, click: { x: act.box.x + ACT_PADDING.side, y: act.box.y + ACT_PADDING.top } }, size, CHAPTER_LABEL);
		if (inside) return inside;
	}
	const before = !sameAct(previous) && sameAct(next) || !previous, entry = before ? next : previous;
	if (!entry) {
		const last = board.items.filter(item => item.chapter !== null || item.scene !== null).sort((a, b) => right(b.box) - right(a.box))[0];
		return (last && besideInRow(board, last.box, size, last.box.y, false, [], CHAPTER_LABEL)) ?? placed(board, board, boxAt(start(board), size));
	}
	const anchor = entry.item, groups = board.groupsOf(anchor.id), stays = sameAct(entry);
	// Another Act's Chapter does not join this one: it stands after the whole group.
	const shell = stays || !groups.length ? anchor : groups.at(-1)!, holders = stays ? groups : [];
	// Level with the Chapters of the row, also when the neighbour is a scene without a Chapter.
	const top = anchor.chapter === null ? board.items.find(item => item.chapter !== null && item.box.y <= anchor.box.y && bottom(item.box) >= bottom(anchor.box))?.box.y ?? anchor.box.y : anchor.box.y;
	// Only a Chapter of the same Act shows a column: the last Chapter of the Act before may stand in the row above.
	const earlier = order[order.indexOf(entry) - 1];
	if (!before && stays && sameAct(earlier) && isColumn(board, anchor, earlier?.item)) {
		const lower = below(board, anchor.box, size, holders, CHAPTER_LABEL);
		if (lower) return lower;
	}
	return besideInRow(board, shell.box, size, top, before, holders, CHAPTER_LABEL) ?? below(board, shell.box, size, holders, CHAPTER_LABEL)
		?? placed(board, board, nearestFree(board, size, { x: right(shell.box) + GAP, y: top }, new Set(), CHAPTER_LABEL) ?? noRoom());
}
/** The author stacks Chapters under each other: the one before stands above, and nothing stands beside this one. */
function isColumn(board: Board, { id, box }: BoardItem, other: BoardItem | undefined): boolean {
	return !!other && other.box.x < right(box) && right(other.box) > box.x && bottom(other.box) <= box.y
		&& !board.items.some(item => item.chapter !== null && item.id !== id && item.box.y < bottom(box) && bottom(item.box) > box.y && !boxContains(item.box, box));
}

/* Acts */

/** A Chapter's place with the Act group around it. `box` is the Chapter's; `act` the group's outline. */
export interface ActPlacement extends Placement { readonly act: PlanningBox }
/** Native name label above a group. */
const ACT_LABEL = CHAPTER_LABEL;
/** Between the outlines of two Acts in rows of their own, as `layoutBook` lays out an import. */
const ACT_ROW_GAP = (): number => BOOK_ROW_GAP - ACT_PADDING.bottom - ACT_PADDING.top;
const actOutline = (size: Size): Size => ({ width: size.width + 2 * ACT_PADDING.side, height: ACT_PADDING.top + size.height + ACT_PADDING.bottom });

/**
 * The first Chapter of an Act folder, with the Act group around it (CL-13). Acts stand in rows of their own (CL-12): a new
 * row under the Act before it, else above the Act after it, the rows in between moving down. Next to Chapters that stand in
 * no Act, it follows the Chapter before it in its row, its Chapter level with that row.
 */
export function placeAct(snapshot: PlanningCanvasSnapshot, book: Manuscript, request: { readonly folder: string; readonly size?: Size }): ActPlacement {
	return actOn(Board.read(snapshot), book, request);
}
function actOn(board: Board, book: Manuscript, { folder, size = CHAPTER_SIZE }: { readonly folder: string; readonly size?: Size }): ActPlacement {
	const outline = actOutline(size), index = orderOf(book), own = index(folder), spine = spineOf(board, index).filter(({ path }) => path !== folder);
	const previous = spine.filter(({ path }) => own < 0 || index(path) < own).at(-1), next = own < 0 ? undefined : spine.find(({ path }) => index(path) > own);
	const actOf = (entry: { item: BoardItem } | undefined) => entry && board.groupsOf(entry.item.id).find(group => group.act !== null);
	const result = ({ box, changes }: Placement): ActPlacement =>
		({ act: box, box: boxAt({ x: box.x + ACT_PADDING.side, y: box.y + ACT_PADDING.top }, size), changes });
	// Act groups on the Canvas in story order, empty ones included: an Act whose Chapters all left still stands before or
	// after this one, so the new Act takes its row after it rather than after the last Chapter.
	const ownAct = parentFolder(folder), rank = index(ownAct);
	const acts = rank < 0 ? [] : board.items.filter(item => item.act !== null && item.act !== ownAct && index(item.act) >= 0)
		.sort((a, b) => index(a.act!) - index(b.act!) || byPosition(a, b));
	const actBefore = acts.filter(item => index(item.act!) < rank).at(-1), actAfter = acts.find(item => index(item.act!) > rank);
	// Whichever comes later in the story decides: that Act, or the Chapter before (a Chapter outside the Acts after it).
	const before = actBefore && (!previous || index(actBefore.act!) > index(previous.path)) ? actBefore : actOf(previous);
	const after = previous || before ? undefined : actAfter && (!next || index(actAfter.act!) < index(next.path)) ? actAfter : actOf(next);
	if (before || after) {
		const anchor = (before ?? after)!, gap = ACT_ROW_GAP(), holders = board.groupsOf(anchor.id).map(group => group.id);
		const box = boxAt({ x: anchor.box.x, y: before ? bottom(anchor.box) + gap : anchor.box.y }, outline);
		// The band starts halfway between the rows, so what belongs to the Act before stays with it.
		const at = before ? bottom(anchor.box) + gap / 2 : anchor.box.y - gap / 2;
		const found = accept(board, board, box, holders, ACT_LABEL) ?? accept(board, openBand(board, at, outline.height + gap, holders), box, holders, ACT_LABEL);
		if (found) return result(found);
	}
	const entry = previous ?? next;
	if (!entry) return result(placed(board, board, boxAt(start(board), outline)));
	const anchor = entry.item, shell = board.groupsOf(anchor.id).at(-1) ?? anchor;
	const rowTop = anchor.chapter === null ? board.items.find(item => item.chapter !== null && item.box.y <= anchor.box.y && bottom(item.box) >= bottom(anchor.box))?.box.y ?? anchor.box.y : anchor.box.y;
	const top = rowTop - ACT_PADDING.top;
	return result(besideInRow(board, shell.box, outline, top, !previous, [], ACT_LABEL) ?? below(board, shell.box, outline, [], ACT_LABEL)
		?? placed(board, board, nearestFree(board, outline, { x: right(shell.box) + GAP, y: top }, new Set(), ACT_LABEL) ?? noRoom()));
}

/** The Act group a moved Chapter brings, while it is only planned. */
const NEW_ACT = '\u0000act';
export interface ChapterMove {
	readonly chapterId: string;
	/** The Chapter's manuscript folder, after its move. */
	readonly folder: string;
	/** The Act group it moves into; none moves it to its place outside every Act. */
	readonly actId?: string;
	/** Its Act folder has no group yet and no other Chapter on the Canvas: the Act group comes with it. */
	readonly newAct?: boolean;
}
/**
 * A whole Chapter moves to its new Act: the group, everything it holds, and the loose cards connected only to it and what it
 * holds, when they find room there; the others stay. It takes its place in story order as a new Chapter would, and the
 * place it leaves stays empty. `act` is the outline of a new Act group.
 */
export function moveChapter(snapshot: PlanningCanvasSnapshot, book: Manuscript, request: ChapterMove): Placement & { readonly act?: PlanningBox } {
	const whole = Board.read(snapshot), chapter = whole.require(request.chapterId);
	const contents = whole.contentsOf(chapter.id), inside = new Set([chapter.id, ...contents.map(item => item.id)]);
	const followers = whole.items.filter(item => {
		if (item.group || inside.has(item.id) || !whole.groupsOf(item.id).every(group => group.act !== null)) return false;
		const ends = whole.edges.flatMap(edge => edge.from === item.id ? [edge.to] : edge.to === item.id ? [edge.from] : []);
		return ends.length > 0 && ends.every(id => inside.has(id));
	});
	let board = whole;
	for (const id of [...inside, ...followers.map(item => item.id)]) board = board.without(id);
	const size = { width: chapter.box.width, height: chapter.box.height };
	const target: Placement & { act?: PlanningBox } = request.newAct ? actOn(board, book, { folder: request.folder, size })
		: chapterOn(board, book, { folder: request.folder, size, ...(request.actId ? { actId: request.actId } : {}) });
	const dx = target.box.x - chapter.box.x, dy = target.box.y - chapter.box.y;
	const shifted = ({ box }: BoardItem): PlanningBox => ({ ...box, x: box.x + dx, y: box.y + dy });
	let after = board.withBoxes(new Map(target.changes.map(change => [change.id, change.after])));
	// A new Act group stands on the board while the followers find their places, so none of them ends up half inside it.
	if (target.act) after = after.withItem({ id: NEW_ACT, box: target.act, group: true, chapter: null, act: parentFolder(request.folder), scene: null,
		threadId: null, label: ACT_LABEL, inset: groupContentInset(undefined) });
	for (const item of [chapter, ...contents]) after = after.withItem({ ...item, box: shifted(item) });
	const holder = request.actId ?? (target.act ? NEW_ACT : null);
	for (const item of followers) {
		const box = shifted(item), fits = (board: Board) => isFree(board, box, ids(board.groupsAround(box)));
		if (fits(after)) { after = after.withItem({ ...item, box }); continue; }
		// Under its Chapter in the new Act: the Act grows to hold it, as a selected group does.
		const grown = holder ? growToHold(after, holder, box) : null;
		if (grown && keepsArrangement(after, grown) && fits(grown)) after = grown.withItem({ ...item, box });
	}
	const changes = whole.items.flatMap(item => {
		const now = after.get(item.id)?.box;
		return now && (now.x !== item.box.x || now.y !== item.box.y || now.width !== item.box.width || now.height !== item.box.height)
			? [{ id: item.id, before: item.box, after: now }] : [];
	});
	const act = after.get(NEW_ACT)?.box ?? target.act;
	return { box: target.box, changes, ...(act ? { act } : {}) };
}

/**
 * An Act group drawn around Chapters already on the Canvas, for explicit reconciliation. The row opens at its sides when the
 * group's padding would reach a neighbour. Null when it would cut another object or hold another Chapter or Act.
 */
export function outlineAct(snapshot: PlanningCanvasSnapshot, chapterIds: readonly string[]): ActPlacement | null {
	const start = Board.read(snapshot);
	if (!chapterIds.length) return null;
	const holders = start.groupsOf(chapterIds[0]!), held = holders.map(group => group.id).join('\u0000');
	if (chapterIds.some(id => start.groupsOf(id).map(group => group.id).join('\u0000') !== held)) return null;
	const own = new Set(chapterIds.flatMap(id => [id, ...start.contentsOf(id).map(item => item.id)]));
	const core = (board: Board): PlanningBox => {
		const boxes = chapterIds.map(id => board.require(id).box), x = Math.min(...boxes.map(box => box.x)), y = Math.min(...boxes.map(box => box.y));
		return { x, y, width: Math.max(...boxes.map(right)) - x, height: Math.max(...boxes.map(bottom)) - y };
	};
	const frame = (box: PlanningBox): PlanningBox => ({ x: box.x - ACT_PADDING.side, y: box.y - ACT_PADDING.top,
		width: box.width + 2 * ACT_PADDING.side, height: box.height + ACT_PADDING.top + ACT_PADDING.bottom });
	const others = (board: Board) => board.items.filter(item => !own.has(item.id) && !holders.some(group => group.id === item.id));
	/** How far the row must open on each side for the padding to clear its neighbours. */
	const needs = (board: Board) => {
		const inner = core(board), outer = frame(inner);
		let left = 0, wide = 0;
		for (const item of others(board)) {
			if (item.box.y - item.label >= bottom(outer) + GAP || bottom(item.box) + GAP <= outer.y - ACT_LABEL) continue;
			if (centre(item.box).x < inner.x) left = Math.max(left, right(item.box) + GAP - outer.x);
			else if (centre(item.box).x > right(inner)) wide = Math.max(wide, right(outer) + GAP - item.box.x);
		}
		return { left, wide };
	};
	const holding = holders.map(group => group.id);
	let board: Board | null = start;
	const { left } = needs(board);
	if (left > 0) board = openColumn(board, core(board).x, left, core(board), holding);
	const wide = board && needs(board).wide;
	if (board && wide && wide > 0) board = openColumn(board, right(core(board)) + 1, wide, core(board), holding);
	if (!board) return null;
	const act = frame(core(board));
	for (const item of others(board)) {
		if (boxContains(act, item.box) ? item.chapter !== null || item.act !== null
			: !(item.box.x >= right(act) + GAP || right(item.box) + GAP <= act.x || item.box.y - item.label >= bottom(act) + GAP || bottom(item.box) + GAP <= act.y - ACT_LABEL)) return null;
	}
	// Groups the author drew around the Chapters must still hold the Act.
	const opened = board;
	if (!holders.every(group => { const area = contentArea(opened.require(group.id));
		return act.x >= area.left && act.y >= area.top && right(act) <= area.right && bottom(act) <= area.bottom; })) return null;
	return { act, box: core(board), changes: board.changesFrom(start) };
}

/* Scenes */

export interface SceneRequest extends Aim {
	readonly path: string;
	readonly size: Size;
	/** The connected Chapter group the scene belongs in, or null for a scene outside every Chapter. */
	readonly chapterId: string | null;
	/** The card that moves here, when the scene already has one. */
	readonly cardId?: string;
}
type SceneItem = BoardItem & { readonly scene: string };

/** After the scene before it in the book. A moved card keeps its size; its move is part of the changes. */
export function placeScene(snapshot: PlanningCanvasSnapshot, book: Manuscript, request: SceneRequest): Placement {
	const whole = Board.read(snapshot), { cardId, chapterId } = request;
	const card = cardId === undefined ? undefined : whole.require(cardId), board = card ? whole.without(card.id) : whole;
	const wanted = card ? { ...request, size: { width: card.box.width, height: card.box.height } } : request;
	const result = chapterId === null ? sceneOutside(board, book, wanted, card) : sceneInside(board, book, wanted, board.require(chapterId), card);
	if (!result) throw new Error('Could not place the scene card inside its Chapter group without disturbing other content.');
	return card && (card.box.x !== result.box.x || card.box.y !== result.box.y)
		? { box: result.box, changes: [...result.changes, { id: card.id, before: card.box, after: result.box }] } : result;
}

function sceneOutside(board: Board, book: Manuscript, { path, size, click, groupId }: SceneRequest, card: BoardItem | undefined): Placement | null {
	const outside = (result: Placement | null) => result && !board.withBoxes(new Map(result.changes.map(change => [change.id, change.after])))
		.groupsAround(result.box).some(group => group.chapter) ? result : null;
	if (card) {
		// Out of its Chapter, the card goes to the nearest open space rather than across the Canvas.
		// A scene of an Act folder goes into its Act group when there is room; otherwise the nearest open space.
		if (groupId) {
			const box = nearestFree(board, size, card.box, ids([board.require(groupId), ...board.groupsOf(groupId)]), SCENE_LABEL);
			const kept = box && outside(placed(board, board, box));
			if (kept) return kept;
		}
		const around = board.groupsAround(card.box), acts = around.slice(around.map(group => group.chapter !== null).lastIndexOf(true) + 1);
		const boxes = [...acts.map((_, at) => acts.slice(at)), []].flatMap(groups => nearestFree(board, size, card.box, ids(groups), SCENE_LABEL) ?? []);
		const far = (box: PlanningBox) => Math.hypot(box.x - card.box.x, box.y - card.box.y);
		const box = boxes.sort((a, b) => far(a) - far(b))[0];
		return box ? outside(placed(board, board, box)) : null;
	}
	const aim = outside(aimed(board, { ...click ? { click } : {}, ...groupId ? { groupId } : {} }, size, SCENE_LABEL));
	if (aim) return aim;
	const index = orderOf(book), own = index(path), spine = spineOf(board, index);
	const previous = spine.filter(entry => own < 0 || index(entry.path) < own).at(-1), next = own < 0 ? undefined : spine.find(entry => index(entry.path) > own);
	const anchor = (previous ?? next)?.item ?? board.items.filter(item => item.chapter !== null).sort((a, b) => right(b.box) - right(a.box))[0];
	if (!anchor) return outside(placed(board, board, boxAt(start(board), size)));
	const shell = board.groupsOf(anchor.id).at(-1) ?? anchor, top = anchor.box.y + anchor.inset;
	return outside(besideInRow(board, shell.box, size, top, !previous && !!next, [], SCENE_LABEL)
		?? placed(board, board, nearestFree(board, size, { x: right(shell.box) + GAP, y: top }, new Set(), SCENE_LABEL) ?? noRoom()));
}

/** Scenes of a Chapter as the author arranged them, each row from left to right. */
function rowsOf(cards: readonly SceneItem[]): SceneItem[][] {
	const rows: SceneItem[][] = [];
	for (const card of [...cards].sort((a, b) => a.box.y - b.box.y || a.box.x - b.box.x)) {
		const row = rows.find(items => items.some(({ box }) => card.box.y < centre(box).y && bottom(card.box) > centre(box).y));
		if (row) row.push(card); else rows.push([card]);
	}
	for (const row of rows) row.sort((a, b) => a.box.x - b.box.x);
	return rows;
}

function sceneInside(board: Board, book: Manuscript, { path, size, click }: SceneRequest, chapter: BoardItem, card: BoardItem | undefined): Placement | null {
	const groups = [chapter, ...board.groupsOf(chapter.id)], inside = groups.map(group => group.id);
	const check = (after: Board | null, box: PlanningBox) => accept(board, after, box, inside, 0, chapter.id);
	/** The position as it is, or with the Chapter grown around it. */
	const fit = (box: PlanningBox, from: Board | null = board) => from && (check(from, box) ?? check(growToHold(from, chapter.id, box), box));
	if (card) {
		const kept = keptBeside(board, groups, card.box);
		const accepted = kept && check(kept, card.box);
		if (accepted) return accepted;
	}
	const area = contentArea(chapter);
	if (click) {
		const at = { x: Math.max(click.x, area.left), y: Math.max(click.y, area.top) };
		const spot = nearestFree(board, size, at, new Set(inside));
		// A Chapter too small for the card anywhere grows to hold it where it was clicked.
		const accepted = spot && check(board, spot) || !spot && fit(boxAt(at, size));
		if (accepted) return accepted;
	}
	const contents = board.contentsOf(chapter.id), order = orderOf(book), index = (item: SceneItem) => order(item.scene), own = order(path);
	const scenes = contents.filter((item): item is SceneItem => item.scene !== null && order(item.scene) >= 0 && board.chapterOf(item.id)?.id === chapter.id);
	const first = boxAt({ x: area.left, y: area.top }, size), beyond = () => boxAt({ x: Math.max(...contents.map(item => right(item.box))) + GAP, y: area.top }, size);
	if (!scenes.length) {
		const open = contents.length ? nearestFree(board, size, first, new Set(inside)) : null;
		return (open && check(board, open)) ?? fit(contents.length ? beyond() : first);
	}
	const rows = rowsOf(scenes), reading = rows.flat(), columns = Math.max(...rows.map(row => row.length)), lastRow = rows.at(-1)!, last = lastRow.at(-1)!;
	const stack = rows.length > 1 && columns === 1, grid = rows.length > 1 && !stack, rowStep = size.height + GAP + SCENE_LABEL;
	const ordered = reading.every((item, at) => !at || index(reading[at - 1]!) < index(item));
	const previous = reading.filter(item => own < 0 || index(item) < own).sort((a, b) => index(b) - index(a))[0];
	const next = ordered && own >= 0 ? reading.find(item => index(item) > own) : undefined;
	const after = ({ box }: BoardItem) => boxAt(stack ? { x: box.x, y: bottom(box) + GAP + SCENE_LABEL } : { x: right(box) + GAP, y: box.y }, size);
	const newRow = () => boxAt({ x: rows[0]![0]!.box.x, y: Math.max(...lastRow.map(item => bottom(item.box))) + GAP + SCENE_LABEL }, size);
	const row = previous && rows.find(items => items.includes(previous));
	// A full grid row continues on the next row instead of getting wider.
	const wraps = grid && !next && previous === last && lastRow.length >= columns;
	if (previous && !wraps) {
		const direct = check(board, after(previous));
		if (direct) return direct;
	}
	if (next) {
		// The Chapter still reads in order, so the scenes after the new one make room for it.
		const together = !row || row.includes(next), target = together ? boxAt(next.box, size) : after(previous);
		const opened = stack ? openBand(board, next.box.y, rowStep, inside) : together ? openColumnInside(board, chapter.id, next.box.x, size.width + GAP, grid ? next.box : null) : board;
		const accepted = fit(target, opened);
		if (accepted) return accepted;
	} else if (!ordered) {
		// Out of order, any open place of the Chapter will do.
		const spot = nearestFree(board, size, after(previous ?? last), new Set(inside)), accepted = spot && check(board, spot);
		if (accepted) return accepted;
	}
	return (grid && lastRow.length >= columns ? fit(newRow()) ?? fit(after(last)) : fit(after(last)) ?? fit(newRow())) ?? fit(beyond());
}
/** A moved card just outside its Chapter: the Chapter's outline grown around it, when the groups around it have room. */
function keptBeside(board: Board, groups: readonly BoardItem[], card: PlanningBox): Board | null {
	const { box, inset, id } = groups[0]!;
	if (Math.max(card.x - right(box), box.x - right(card), card.y - bottom(box), box.y - bottom(card)) > BESIDE_CHAPTER) return null;
	const x = Math.min(box.x, card.x - GROUP_PADDING.side), y = Math.min(box.y, card.y - inset);
	const outline = { x, y, width: Math.max(right(box), right(card) + GROUP_PADDING.side) - x, height: Math.max(bottom(box), bottom(card) + GROUP_PADDING.bottom) - y };
	return groups.slice(1).every(group => boxContains(group.box, outline)) ? board.withBoxes(new Map([[id, outline]])) : null;
}

/* Connected cards */

export interface ConnectedRequest {
	readonly size: Size;
	/** The scene, Chapter or plot point the card belongs next to. */
	readonly partner: Link;
	/** Its other connections, such as the Promise of a Payoff. */
	readonly others?: readonly Link[];
}
/** Groups that may hold a card next to `partner` without putting it in a Chapter: the Acts around it, or none. */
function outsideAreas(board: Board, partner: BoardItem): BoardItem[][] {
	const groups = board.groupsOf(partner.id), acts = groups.slice(groups.map(group => group.chapter !== null).lastIndexOf(true) + 1);
	return [...acts.map((_, at) => acts.slice(at)), []];
}
function insideAreas(board: Board, partner: BoardItem): BoardItem[][] {
	const groups = partner.group ? [partner, ...board.groupsOf(partner.id)] : [...board.groupsOf(partner.id)];
	return groups.flatMap((group, at) => group.chapter !== null ? [groups.slice(at)] : []);
}
function cheapest(board: Board, request: Omit<SpotRequest, 'inside'>, areas: readonly (readonly BoardItem[])[]): Spot | null {
	return areas.flatMap(inside => bestSpot(board, { ...request, inside }) ?? []).sort((a, b) => a.cost - b.cost)[0] ?? null;
}
const connected = (before: Board, after: Board, spot: Spot): ConnectedPlacement => ({ ...placed(before, after, spot.box), lines: [spot.line, ...spot.otherLines] });

/** A Promise, Payoff or Idea: free space outside the Chapter, then free space inside it, then room made outside it. */
export function placeConnectedCard(snapshot: PlanningCanvasSnapshot, request: ConnectedRequest): ConnectedPlacement {
	const board = Board.read(snapshot), partner = board.require(request.partner.nodeId), near = (spot: Spot | null): spot is Spot => !!spot && spot.cost <= NEARBY;
	const outside = cheapest(board, request, outsideAreas(board, partner));
	if (near(outside)) return connected(board, board, outside);
	const inside = cheapest(board, request, insideAreas(board, partner));
	if (near(inside)) return connected(board, board, inside);
	const shell = board.chapterOf(partner.id) ?? partner, acts = outsideAreas(board, partner)[0]!;
	const opened = openBand(board, bottom(shell.box), CHAPTER_GAP + request.size.height + GAP + CHAPTER_LABEL, acts.map(group => group.id));
	const spot = opened && cheapest(opened, request, outsideAreas(opened, opened.require(partner.id)));
	if (opened && near(spot)) return connected(board, opened, spot);
	const rest = [outside, inside, anySpot(board, { ...request, inside: [] })].filter(item => item !== null).sort((a, b) => a.cost - b.cost)[0];
	return rest ? connected(board, board, rest) : noRoom();
}

/**
 * The new position of an assigned plot point, next to the scene or Chapter it was just assigned to. Never makes room.
 * `others` in the result follow the card's remaining connections, sorted by edge ID.
 */
export function placeAssignedPlotPoint(snapshot: PlanningCanvasSnapshot, cardId: string, targetId: string): ConnectedPlacement {
	const whole = Board.read(snapshot), card = whole.require(cardId), board = whole.without(cardId), partner = board.require(targetId);
	const others = whole.edges.flatMap(edge => edge.from === cardId && edge.to !== targetId && edge.to !== cardId ? [{ nodeId: edge.to, outgoing: false }]
		: edge.to === cardId && edge.from !== cardId ? [{ nodeId: edge.from, outgoing: true }] : []);
	const request = { size: { width: card.box.width, height: card.box.height }, partner: { nodeId: targetId, outgoing: false }, others, above: 120 };
	const spot = cheapest(board, request, outsideAreas(board, partner)) ?? cheapest(board, request, insideAreas(board, partner)) ?? anySpot(board, { ...request, inside: [] }) ?? noRoom();
	const changes = spot.box.x === card.box.x && spot.box.y === card.box.y ? [] : [{ id: cardId, before: card.box, after: spot.box }];
	return { box: spot.box, changes, lines: [spot.line, ...spot.otherLines] };
}

/* Threads */

export interface ThreadEventRequest extends Aim {
	readonly size: Size;
	readonly threadId: string;
	readonly scene?: Link;
	/** Events of the same Thread it will be connected to. */
	readonly events?: readonly Link[];
	/** The line between two events that the new one takes over. */
	readonly replacedEdgeId?: string | null;
}
const FIRST_LANE = 380, LANE_GAP = 80, LANES = 6;
/** The top edge of a Thread's lane: level with its nearest event in this row, else the first free lane on the roomier side. */
function threadLane(board: Board, threadId: string, beside: PlanningBox, size: Size): number {
	const row = rowAround(board, beside), inRow = board.items.filter(item => rowHolds(board, row, item));
	const away = (item: BoardItem) => Math.abs(centre(item.box).x - centre(beside).x);
	const own = inRow.filter(item => item.threadId === threadId).sort((a, b) => away(a) - away(b))[0];
	if (own) return own.box.y;
	const spine = inRow.filter(item => item.group || item.scene !== null), loose = inRow.filter(item => !item.group && item.scene === null);
	const top = Math.min(beside.y, ...spine.map(item => item.box.y)), low = Math.max(bottom(beside), ...spine.map(item => bottom(item.box)));
	const sides = [true, false].map(above => {
		const cards = loose.filter(item => above ? bottom(item.box) <= top : item.box.y >= low), threads = board.items.filter(item => item.threadId !== null);
		const lanes = Array.from({ length: LANES }, (_, level) => above ? top - FIRST_LANE - size.height - level * (size.height + LANE_GAP) : low + FIRST_LANE + level * (size.height + LANE_GAP));
		const lane = lanes.findIndex(y => !threads.some(item => item.box.y < y + size.height + GAP && bottom(item.box) + GAP > y));
		return { y: lanes[lane < 0 ? LANES - 1 : lane]!, full: lane < 0 || lane > 3, threads: cards.some(item => item.threadId !== null), cards: cards.length + (above ? 0 : 4) };
	});
	// Lanes stay together on one side of the book until it fills up: above, unless that side is clearly busier.
	return sides.sort((a, b) => Number(a.full) - Number(b.full) || Number(b.threads) - Number(a.threads) || a.cards - b.cards)[0]!.y;
}
/** In its Thread's lane, level with its scene. Never makes room. The lines follow the scene, then the events. */
export function placeThreadEvent(snapshot: PlanningCanvasSnapshot, request: ThreadEventRequest): ConnectedPlacement {
	const board = Board.read(snapshot), { size, threadId, scene, events = [] } = request, aim = aimed(board, request, size, 0);
	if (!aim && scene) {
		const partner = board.require(scene.nodeId), lane = threadLane(board, threadId, partner.box, size);
		const wanted = { size, partner: scene, others: events, lane, ...request.replacedEdgeId ? { replacedEdgeId: request.replacedEdgeId } : {} };
		const spot = cheapest(board, wanted, outsideAreas(board, partner)) ?? anySpot(board, { ...wanted, inside: [] });
		return spot ? connected(board, board, spot) : noRoom();
	}
	const last = board.items.filter(item => item.threadId === threadId).sort((a, b) => right(b.box) - right(a.box))[0], chapter = board.items.find(item => item.chapter !== null);
	const ideal = last ? { x: right(last.box) + LANE_GAP, y: last.box.y } : chapter ? { x: chapter.box.x, y: threadLane(board, threadId, chapter.box, size) } : start(board);
	const box = aim?.box ?? nearestFree(board, size, ideal, new Set()) ?? noRoom();
	const after = board.withItem({ ...looseCard('\u0000new', box), threadId });
	return { box, changes: aim?.changes ?? [], lines: [...scene ? [scene] : [], ...events].map(({ nodeId, outgoing }) =>
		outgoing ? connectionSides(after, nodeId, '\u0000new') : connectionSides(after, '\u0000new', nodeId)) };
}
const looseCard = (id: string, box: PlanningBox): BoardItem => ({ id, box, group: false, chapter: null, act: null, scene: null, threadId: null, label: 0, inset: 0 });

/* Plot points */

export interface PlotPointRow extends Aim {
	readonly size: Size;
	/** Story position of each missing plot point, 0–1 of the book, in the structure's order; null when it has none. */
	readonly positions: readonly (number | null)[];
	/** Cards of the same structure that still stand in their row. */
	readonly rowIds?: readonly string[];
}
const ROW_DISTANCE = 640;
/** Spreads unassigned plot points under the book, each below its place in the story. */
export function placePlotPoints(snapshot: PlanningCanvasSnapshot, book: Manuscript, request: PlotPointRow): PlanningBox[] {
	let board = Board.read(snapshot);
	const { size, positions, rowIds = [] } = request, step = size.width + GAP, boxes: PlanningBox[] = [];
	const add = (ideal: Point, inside: ReadonlySet<string> = new Set()) => {
		const box = nearestFree(board, size, ideal, inside) ?? nearestFree(board, size, ideal, new Set()) ?? noRoom();
		boxes.push(box); board = board.withItem(looseCard(`\u0000${boxes.length}`, box));
		return box;
	};
	if (request.click || request.groupId) {
		const groups = aimedGroups(board, request), area = groups[0] && contentArea(groups[0]);
		let ideal: Point = request.click ?? { x: area!.left, y: area!.top };
		for (let at = 0; at < positions.length; at++) { const box = add(ideal, ids(groups)); ideal = { x: box.x + step, y: box.y }; }
		return boxes;
	}
	const spine = board.items.filter(item => item.chapter !== null || item.scene !== null), onCanvas = new Map(board.items.flatMap(item => item.scene === null ? [] : [[item.scene, item] as const])), scenes = book.flatMap(path => onCanvas.get(path) ?? []);
	const left = spine.length ? Math.min(...spine.map(item => item.box.x)) : start(board).x, far = spine.length ? Math.max(...spine.map(item => right(item.box))) : left;
	// Several rows have no common left to right, so the plot points spread over the whole width instead.
	const oneRow = scenes.length > 0 && scenes.every((scene, at) => !at || scene.box.x > scenes[at - 1]!.box.x);
	// The row the structure's cards share most, the lowest on a tie: never the order of the cards in the file.
	const heights = new Map<number, number>();
	for (const id of rowIds) { const y = board.get(id)?.box.y; if (y !== undefined) heights.set(y, (heights.get(y) ?? 0) + 1); }
	const top = [...heights].sort((a, b) => b[1] - a[1] || b[0] - a[0])[0]?.[0]
		?? (board.items.length ? Math.max(...board.items.map(item => bottom(item.box))) + (spine.length ? ROW_DISTANCE : 200) : 0);
	const wanted = spread(positions).map(place => oneRow ? centre(scenes[Math.min(scenes.length - 1, Math.floor(place * scenes.length))]!.box).x - size.width / 2
		: left + place * Math.max(far - left - size.width, step * (positions.length - 1)));
	for (const x of apart(wanted, step)) add({ x, y: top });
	return boxes;
}
/** Plot points without a position of their own stand evenly between their neighbours. */
function spread(positions: readonly (number | null)[]): number[] {
	const known = [{ value: 0, at: -1 }, ...positions.flatMap((value, at) => value === null ? [] : [{ value: Math.min(1, Math.max(0, value)), at }]), { value: 1, at: positions.length }];
	return positions.map((_, at) => {
		const exact = known.find(item => item.at === at), before = known.filter(item => item.at < at).at(-1)!, after = known.find(item => item.at > at)!;
		return exact?.value ?? before.value + (after.value - before.value) * (at - before.at) / (after.at - before.at);
	});
}
/** Keeps the order and at least `step` between neighbours. A crowded stretch is centred on where its cards wanted to be. */
function apart(wanted: readonly number[], step: number): number[] {
	const blocks: { sum: number; count: number }[] = [];
	const place = ({ sum, count }: { sum: number; count: number }) => sum / count;
	for (const [at, x] of wanted.entries()) {
		blocks.push({ sum: x - at * step, count: 1 });
		while (blocks.length > 1 && place(blocks.at(-2)!) > place(blocks.at(-1)!)) { const last = blocks.pop()!, into = blocks.at(-1)!; into.sum += last.sum; into.count += last.count; }
	}
	return blocks.flatMap(block => Array.from({ length: block.count }, () => place(block))).map((x, at) => Math.round(x + at * step));
}

/* A whole book on an empty Canvas */

export interface BookChapter {
	readonly scenes: number;
	/** The Act folder that holds the Chapter, or null for a Chapter directly in the manuscript. */
	readonly act: string | null;
}
export interface BookLayout {
	readonly chapters: readonly PlanningBox[];
	readonly scenes: readonly (readonly PlanningBox[])[];
	/** One outline around each run of Chapters of the same Act, with room for a level of cards under them. */
	readonly acts: readonly { readonly act: string; readonly box: PlanningBox }[];
}
/** Distance between rows of a book: room for Thread lanes above and for cards and plot points below. */
const BOOK_ROW_GAP = 1400;
const ACT_PADDING = { side: 60, top: 55 + CHAPTER_LABEL, bottom: 320 } as const;
/** Without Act folders, a row of the book is as wide as this many one-scene Chapters side by side (owner, 2026-12-15). */
export const BOOK_ROW_SCENES = 50;
/** Where a row of a book without Acts wraps, for scenes of `size`: `BOOK_ROW_SCENES` one-scene Chapters and their gaps. */
export const bookRowWidth = (size: Size): number => BOOK_ROW_SCENES * (2 * GROUP_PADDING.side + size.width + GAP) - GAP;
/**
 * One pass for an import or first use. Every Act is one row, however long. Chapters without an Act wrap at `width`,
 * so a book without Act folders gets several rows of about the same length.
 */
export function layoutBook(chapters: readonly BookChapter[], size: Size, inset: number, width = bookRowWidth(size)): BookLayout {
	const tall = inset + size.height + GROUP_PADDING.bottom, boxes: PlanningBox[] = [], scenes: PlanningBox[][] = [], acts: { act: string; box: PlanningBox }[] = [];
	let x = 0, y = 0, current: string | null = null;
	for (const { scenes: count, act } of chapters) {
		const wide = 2 * GROUP_PADDING.side + Math.max(1, count) * (size.width + GAP) - GAP, sameRow = act === current && (act !== null || x + wide <= width);
		if (x > 0 && !sameRow) { x = 0; y += tall + BOOK_ROW_GAP; }
		if (act !== null) {
			const left = -ACT_PADDING.side, box = { x: left, y: y - ACT_PADDING.top, width: x + wide + ACT_PADDING.side - left, height: ACT_PADDING.top + tall + ACT_PADDING.bottom };
			if (x > 0) acts[acts.length - 1] = { act, box }; else acts.push({ act, box });
		}
		current = act;
		boxes.push({ x, y, width: wide, height: tall });
		scenes.push(Array.from({ length: count }, (_, at) => ({ x: x + GROUP_PADDING.side + at * (size.width + GAP), y: y + inset, ...size })));
		x += wide + GAP;
	}
	return { chapters: boxes, scenes, acts };
}
