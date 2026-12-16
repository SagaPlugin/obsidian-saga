import { binderCoreTitle } from '../../binder/binder-items';
import { orderBinderPaths } from '../../binder/binder-selection';
import { configuredPathContains } from '../../core/projects';
import { readSagaCanvasMetadata, type CanvasSide, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { boxContains, boxesOverlap, CHAPTER_CONTENT_INSET, planningBox, type PlanningBox, type PlanningGeometryChange } from '../canvas/planning-layout';
import { Board } from '../canvas/layout/board';
import { refreshedSides, type ConnectionSides } from '../canvas/layout/connections';
import { layoutBook, moveChapter, outlineAct, placeAct, placeChapter, placeScene } from '../canvas/layout/placement';
import { actFolder, chapterAtCard, chapterFolder, chapterForScenePath, containingGroups, SCENE_CARD_SIZE, validChapterFolderPath } from '../planning-model';
import { sceneCardPath } from '../storylines/planning-thread-projection';

export function chapterFolderTitle(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1);
	return binderCoreTitle(name, true) || name;
}

/** Chapter padding used by the insertion layout: children start 40 in and below the Summary band; groups grow to +40 / +25. */
const PADDING = { left: 40, top: CHAPTER_CONTENT_INSET, right: 40, bottom: 25 } as const;

/**
 * One reconciliation step for a scene path. `create` adds a Chapter group connected to `folderPath`;
 * `move` applies a preflighted geometry plan that puts the scene card where its folder says it belongs.
 */
export type ChapterSyncStep =
	| { kind: 'none' }
	| { kind: 'issue'; message: string }
	| { kind: 'create'; folderPath: string; title: string; box: PlanningBox; changes: PlanningGeometryChange[]; act?: NewActGroup }
	| { kind: 'move'; nodeId: string; changes: PlanningGeometryChange[]; sides: EdgeSidesChange[]; act?: NewActGroup };
/** An Act group created in the same write as the step, before its Chapter group, connected to `folderPath`. */
export interface NewActGroup { folderPath: string; title: string; box: PlanningBox }
/** Explicit reconciliation of one Act folder: `act` draws its group around Chapters already on the Canvas. */
export type ActOutlineStep = { kind: 'none' } | { kind: 'issue'; message: string } | { kind: 'act'; act: NewActGroup; changes: PlanningGeometryChange[] };
/** New sides for an existing connection, applied only while it still has the sides it was planned from. */
export interface EdgeSidesChange { id: string; before: ConnectionSides; after: ConnectionSides }

const NONE: ChapterSyncStep = { kind: 'none' };

const parentOf = (path: string): string => path.slice(0, Math.max(0, path.lastIndexOf('/')));
/**
 * The Act folder of a Chapter folder: its parent, unless that is the manuscript root. Only the folder directly above the
 * Chapters is an Act; folders above that are ignored.
 */
export function actFolderOf(root: string, folder: string): string | null {
	const act = parentOf(folder);
	return validChapterFolderPath(root, act) ? act : null;
}
const actGroups = (snapshot: PlanningCanvasSnapshot, root: string, act: string): PlanningCanvasObject[] =>
	snapshot.nodes.filter(node => actFolder(node, root) === act);
const chaptersOfAct = (snapshot: PlanningCanvasSnapshot, root: string, act: string): PlanningCanvasObject[] =>
	snapshot.nodes.filter(node => { const folder = chapterFolder(node, root); return !!folder && parentOf(folder) === act; });
/** The one Act group of an Act folder; none when there is none or several (those are reported by the Chapter steps). */
const soleActGroup = (snapshot: PlanningCanvasSnapshot, root: string, act: string): PlanningCanvasObject | undefined => {
	const groups = actGroups(snapshot, root, act);
	return groups.length === 1 ? groups[0] : undefined;
};
const severalActs = (act: string): ChapterSyncStep => ({ kind: 'issue', message: `Several Act groups are connected to ${act}; connect only one.` });
/**
 * An Act group with its folder. One without a folder (after Disconnect folder, or a copy) is an ordinary group, so the
 * Chapters in it are in no Act (owner decision).
 */
const connectedAct = (group: PlanningCanvasObject): boolean => { const marker = readSagaCanvasMetadata(group.data); return marker?.kind === 'act-group' && !!marker.folderPath; };
/** A group the author drew: no Saga marker, or an Act marker without a folder. */
const ordinaryGroup = (group: PlanningCanvasObject): boolean => { const marker = readSagaCanvasMetadata(group.data); return !marker || marker.kind === 'act-group' && !marker.folderPath; };
/** The innermost connected Act group a Chapter stands in, if any. */
const actAround = (snapshot: PlanningCanvasSnapshot, id: string): PlanningCanvasObject | undefined =>
	containingGroups(snapshot, id).find(connectedAct);

/** The folder whose Chapter group a scene belongs in, or null for a scene directly in the manuscript root. */
export function sceneChapterFolder(root: string, path: string): string | null {
	const index = path.lastIndexOf('/');
	const folder = index < 0 ? '/' : path.slice(0, index);
	return validChapterFolderPath(root, folder) ? folder : null;
}

function withChanges(snapshot: PlanningCanvasSnapshot, changes: readonly PlanningGeometryChange[]): PlanningCanvasSnapshot {
	const after = new Map(changes.map(change => [change.id, change.after]));
	return { ...snapshot, nodes: snapshot.nodes.map(node => after.has(node.id) ? { ...node, data: { ...node.data, ...after.get(node.id) } } : node) };
}
function padded(box: PlanningBox): PlanningBox {
	return { x: box.x - PADDING.left, y: box.y - PADDING.top,
		width: box.width + PADDING.left + PADDING.right, height: box.height + PADDING.top + PADDING.bottom };
}
function union(a: PlanningBox, b: PlanningBox): PlanningBox {
	const x = Math.min(a.x, b.x), y = Math.min(a.y, b.y);
	return { x, y, width: Math.max(a.x + a.width, b.x + b.width) - x, height: Math.max(a.y + a.height, b.y + b.height) - y };
}
/** True when `box` touches nothing but `allowed` nodes and groups that fully contain it (and may contain it). */
function freeFor(snapshot: PlanningCanvasSnapshot, box: PlanningBox, allowed: ReadonlySet<string>,
	mayContain: (group: PlanningCanvasObject) => boolean): boolean {
	return snapshot.nodes.every(node => {
		if (allowed.has(node.id)) return true;
		const other = planningBox(node);
		if (!other) return false;
		if (!boxesOverlap(box, other)) return true;
		return node.type === 'group' && boxContains(other, box) && !boxContains(box, other) && mayContain(node);
	});
}
/**
 * The paths the layout planner orders the book by: every scene card, connected Chapter and Act group on the Canvas and `extra`, with
 * their folders below the manuscript root, in Binder order. Read from the Canvas alone, so the review of a split or merge
 * plans exactly as its execution does.
 */
export function canvasBook(snapshot: PlanningCanvasSnapshot, root: string, extra: readonly string[] = []): string[] {
	const paths: string[] = [];
	const add = (path: string): void => {
		for (let at = path; at.length > root.length && configuredPathContains(root, at); at = at.slice(0, at.lastIndexOf('/'))) paths.push(at);
	};
	for (const node of snapshot.nodes) {
		// Act groups count too, also without Chapters on the Canvas: a new Act takes its place among them.
		const scene = sceneCardPath(node), folder = chapterFolder(node, root) ?? actFolder(node, root);
		if (scene) add(scene);
		if (folder) add(folder);
	}
	for (const path of extra) add(path);
	return orderBinderPaths(paths);
}

/**
 * Where a new scene card goes (`placeScene`): in its Chapter after the scene before it, else outside every Chapter after
 * the Chapter or scene before it, or at a clicked position. `changes` make room for it and are applied in the same write.
 */
export function newScenePlacement(snapshot: PlanningCanvasSnapshot, path: string, root: string, preferredChapterId?: string,
	preferredOrigin?: { x: number; y: number }):
	{ x: number; y: number; changes: PlanningGeometryChange[]; chapterId?: string; groupWidth?: number; groupHeight?: number } {
	const preferred = snapshot.nodes.find(node => node.id === preferredChapterId);
	const preferredFolder = preferred && chapterFolder(preferred, root);
	const chapter = preferred && preferredFolder && configuredPathContains(preferredFolder, path)
		? preferred : chapterForScenePath(snapshot, root, path);
	// A scene directly in an Act folder stands in the Act group, outside its Chapters.
	const act = chapter || preferredOrigin ? undefined : soleActGroup(snapshot, root, parentOf(path));
	const { box, changes } = placeScene(snapshot, canvasBook(snapshot, root, [path]), { path, size: SCENE_CARD_SIZE, chapterId: chapter?.id ?? null,
		...(preferredOrigin ? { click: preferredOrigin } : {}), ...(act ? { groupId: act.id } : {}) });
	const group = chapter && (changes.find(change => change.id === chapter.id)?.after ?? planningBox(chapter));
	return { x: box.x, y: box.y, changes: [...changes],
		...(chapter && group ? { chapterId: chapter.id, groupWidth: group.width, groupHeight: group.height } : {}) };
}

/** The card must end up with exactly `chapterId` (or no Chapter) as its unambiguous innermost connected Chapter. */
function lands(snapshot: PlanningCanvasSnapshot, root: string, cardId: string, changes: readonly PlanningGeometryChange[],
	chapterId: string | null): boolean {
	const result = chapterAtCard(withChanges(snapshot, changes), cardId, root);
	return !result.ambiguous && (result.chapter?.id ?? null) === chapterId;
}

/**
 * Plans a Chapter group for `folder`. When the folder's existing scene cards can be enclosed where they are
 * without touching other content, the group is drawn around them (no card moves); otherwise it uses the
 * shared insertion layout, inside the deepest connected ancestor Chapter when there is one.
 */
export function chapterCreationStep(snapshot: PlanningCanvasSnapshot, root: string, folder: string):
	Extract<ChapterSyncStep, { kind: 'create' | 'issue' }> {
	const title = chapterFolderTitle(folder);
	const parent = chapterForScenePath(snapshot, root, folder);
	const parentBox = parent && planningBox(parent);
	const members = snapshot.nodes.filter(node => {
		const path = sceneCardPath(node);
		return !!path && sceneChapterFolder(root, path) === folder;
	});
	const boxes = members.map(planningBox);
	if (boxes.length && boxes.every((box): box is PlanningBox => !!box)) {
		const box = padded(boxes.reduce(union));
		// Only groups whose folder is an ancestor (or ordinary groups such as Acts) may surround the new Chapter.
		const mayContain = (group: PlanningCanvasObject): boolean => {
			const connected = chapterFolder(group, root);
			return !connected || configuredPathContains(connected, folder);
		};
		if ((!parentBox || boxContains(parentBox, box))
			&& freeFor(snapshot, box, new Set(members.map(node => node.id)), mayContain))
			return { kind: 'create', folderPath: folder, title, box, changes: [] };
	}
	// Otherwise in story order: after the Chapter before it, in its row and Act, or inside an ancestor Chapter.
	// The row opens where the place is taken; the cards then move in by the next steps.
	try {
		const book = canvasBook(snapshot, root, [folder]), act = parent ? null : actFolderOf(root, folder);
		if (act) {
			const groups = actGroups(snapshot, root, act);
			if (groups.length > 1) return severalActs(act) as Extract<ChapterSyncStep, { kind: 'issue' }>;
			if (groups[0]) {
				const { box, changes } = placeChapter(snapshot, book, { folder, actId: groups[0].id });
				return { kind: 'create', folderPath: folder, title, box, changes: [...changes] };
			}
			// The first Chapter of an Act folder brings its Act group (CL-13). An Act whose Chapters are already on the
			// Canvas without one is left as it is: only explicit reconciliation adds it.
			if (!chaptersOfAct(snapshot, root, act).length) {
				const placement = placeAct(snapshot, book, { folder });
				return { kind: 'create', folderPath: folder, title, box: placement.box, changes: [...placement.changes],
					act: { folderPath: act, title: chapterFolderTitle(act), box: placement.act } };
			}
		}
		const { box, changes } = placeChapter(snapshot, book, { folder });
		return { kind: 'create', folderPath: folder, title, box, changes: [...changes] };
	} catch (error) {
		return { kind: 'issue', message: `Could not add a Chapter group for ${folder}: ${error instanceof Error ? error.message : String(error)}` };
	}
}

/**
 * Moves an existing card (same node, ID, size and edges) into `chapterId`, or out of every Chapter for null, through
 * `placeScene`: a card at most 160px outside its Chapter stays and the group grows around it; otherwise the card goes
 * after the scene before it, and the Chapter or row makes room. Null when that is not safe.
 */
function moveCard(snapshot: PlanningCanvasSnapshot, root: string, path: string, card: PlanningCanvasObject, cardBox: PlanningBox,
	chapterId: string | null): Extract<ChapterSyncStep, { kind: 'move' }> | null {
	try {
		// Out of every Chapter, a scene of an Act folder prefers its Act group.
		const act = chapterId === null ? soleActGroup(snapshot, root, parentOf(path)) : undefined;
		const { changes } = placeScene(snapshot, canvasBook(snapshot, root), { path, size: { width: cardBox.width, height: cardBox.height }, chapterId, cardId: card.id,
			...(act ? { groupId: act.id } : {}) });
		if (!lands(snapshot, root, card.id, changes, chapterId)) return null;
		return { kind: 'move', nodeId: card.id, changes: [...changes], sides: changes.some(change => change.id === card.id) ? movedSides(snapshot, card.id, changes) : [] };
	} catch { return null; }
}
function moveInto(snapshot: PlanningCanvasSnapshot, root: string, path: string, card: PlanningCanvasObject, cardBox: PlanningBox,
	chapter: PlanningCanvasObject): ChapterSyncStep {
	if (!planningBox(chapter)) return { kind: 'issue', message: 'The connected Chapter group has invalid geometry.' };
	return moveCard(snapshot, root, path, card, cardBox, chapter.id)
		?? { kind: 'issue', message: 'Could not place the scene card inside its Chapter group without disturbing other content.' };
}
function moveOut(snapshot: PlanningCanvasSnapshot, root: string, path: string, card: PlanningCanvasObject, cardBox: PlanningBox): ChapterSyncStep {
	return moveCard(snapshot, root, path, card, cardBox, null)
		?? { kind: 'issue', message: 'Could not move the scene card out of its Chapter group without disturbing other content.' };
}

const isSide = (value: unknown): value is CanvasSide => value === 'left' || value === 'right' || value === 'top' || value === 'bottom';
/**
 * New sides for connections whose ends Saga moved, where other sides now face each other clearly (CL-10). Only
 * connections that store their sides take part: native Canvas already chooses sides for the others. A Canvas the
 * planner cannot read keeps every side.
 */
export function refreshedEdgeSides(snapshot: PlanningCanvasSnapshot, edgeIds: ReadonlySet<string>): EdgeSidesChange[] {
	if (!edgeIds.size) return [];
	let board: Board;
	try { board = Board.read(snapshot); } catch { return []; }
	return snapshot.edges.flatMap(edge => {
		const { fromNode, toNode, fromSide, toSide } = edge.data;
		if (!edgeIds.has(edge.id) || typeof fromNode !== 'string' || typeof toNode !== 'string' || fromNode === toNode
			|| !isSide(fromSide) || !isSide(toSide) || !board.get(fromNode) || !board.get(toNode)) return [];
		const before = { fromSide, toSide }, after = refreshedSides(board, fromNode, toNode, before);
		return after ? [{ id: edge.id, before, after }] : [];
	});
}
/** `refreshedEdgeSides` for the connections of one card Saga moved by `changes`. */
function movedSides(snapshot: PlanningCanvasSnapshot, cardId: string, changes: readonly PlanningGeometryChange[]): EdgeSidesChange[] {
	return refreshedEdgeSides(withChanges(snapshot, changes),
		new Set(snapshot.edges.filter(edge => edge.data.fromNode === cardId || edge.data.toNode === cardId).map(edge => edge.id)));
}

/**
 * The next step that makes a scene's card agree with its manuscript folder. Only a **lowest-level** folder
 * (no child folders; `hasChildFolder` answers from the vault) that directly holds scenes gets a Chapter group
 * created: an Act folder above Chapter folders never does, even when a scene lands in it. A folder that
 * already has a connected group keeps it (a user may connect an Act on purpose). Otherwise a scene's card
 * belongs in the deepest connected Chapter of an ancestor folder, or outside every connected Chapter (as in
 * the manuscript root). Existing groups are never converted, renamed or removed.
 */
export function chapterSyncStep(snapshot: PlanningCanvasSnapshot, root: string, path: string,
	hasChildFolder: (folder: string) => boolean = () => false): ChapterSyncStep {
	const cards = snapshot.nodes.filter(node => sceneCardPath(node) === path);
	if (cards.length !== 1) return NONE;
	const card = cards[0]!, cardBox = planningBox(card);
	if (!cardBox) return { kind: 'issue', message: 'The scene card has invalid geometry.' };
	const folder = sceneChapterFolder(root, path);
	const current = chapterAtCard(snapshot, card.id, root);
	const chapters = folder ? snapshot.nodes.filter(node => chapterFolder(node, root) === folder) : [];
	if (chapters.length > 1) return { kind: 'issue', message: `Several Chapter groups are connected to ${folder}; connect only one.` };
	if (folder && !chapters.length && !hasChildFolder(folder)) return chapterCreationStep(snapshot, root, folder);
	const target = chapters[0] ?? chapterForScenePath(snapshot, root, path);
	if (!target) return current.chapter || current.ambiguous ? moveOut(snapshot, root, path, card, cardBox) : NONE;
	if (!current.ambiguous && current.chapter?.id === target.id) return NONE;
	return moveInto(snapshot, root, path, card, cardBox, target);
}

/**
 * A Chapter that stands outside its Act's group, or in another Act's group: the whole Chapter follows into its Act group
 * (CL-13). Leaving another Act's group for an Act folder without one, it brings that Act's group, unless a Chapter of its
 * Act already stands outside every other Act's group; then it goes to its place in story order beside it. Several Chapters
 * moved together therefore end up in one new Act group. A Chapter inside a connected ancestor Chapter, or that stands in no
 * Act group while its Act has none, stays where it is. Used after a folder move and by explicit reconciliation.
 */
export function chapterActStep(snapshot: PlanningCanvasSnapshot, root: string, chapterId: string): ChapterSyncStep {
	const node = snapshot.nodes.find(item => item.id === chapterId), folder = node && chapterFolder(node, root);
	if (!node || !folder) return NONE;
	if (snapshot.nodes.some(other => { const path = other.id !== node.id && chapterFolder(other, root); return !!path && path !== folder && configuredPathContains(path, folder); }))
		return NONE;
	const act = actFolderOf(root, folder), targets = act ? actGroups(snapshot, root, act) : [];
	if (act && targets.length > 1) return severalActs(act);
	const target = targets[0], current = actAround(snapshot, node.id);
	if (target && current?.id === target.id) return NONE;
	const leaving = !!current && (!act || actFolder(current, root) !== act);
	if (!target && !leaving) return NONE;
	// Chapters of this Act that already stand on the Canvas outside other Acts' groups; those still in another Act moved with it.
	// Read only when it decides something: a Chapter leaving another Act for an Act folder without a group.
	const settled = (): boolean => !!act && chaptersOfAct(snapshot, root, act).some(other => {
		const around = other.id !== node.id && actAround(snapshot, other.id);
		return other.id !== node.id && (!around || actFolder(around, root) === act);
	});
	const newAct = !!act && !target && leaving && !settled();
	const failed: ChapterSyncStep = { kind: 'issue', message: `Could not move the Chapter ${folder} to its Act without disturbing other content.` };
	try {
		const placed = moveChapter(snapshot, canvasBook(snapshot, root), { chapterId: node.id, folder, ...(target ? { actId: target.id } : {}), ...(newAct ? { newAct } : {}) });
		const scenes = snapshot.nodes.filter(card => !!sceneCardPath(card) && chapterAtCard(snapshot, card.id, root).chapter?.id === node.id);
		if (!scenes.every(card => lands(snapshot, root, card.id, placed.changes, node.id))) return failed;
		return { kind: 'move', nodeId: node.id, changes: [...placed.changes], sides: [],
			...(placed.act && act ? { act: { folderPath: act, title: chapterFolderTitle(act), box: placed.act } } : {}) };
	} catch { return failed; }
}

/**
 * Explicit reconciliation of one Act folder: an Act whose Chapters stand on the Canvas without an Act group gets one drawn
 * around them, the row opening at its sides when needed. An Act connected as a Chapter, or whose Chapters already stand
 * together in a group the author drew, is left alone: such a group is connected to its folder in Plot.
 */
export function actOutlineStep(snapshot: PlanningCanvasSnapshot, root: string, act: string): ActOutlineStep {
	const none: ActOutlineStep = { kind: 'none' };
	if (actGroups(snapshot, root, act).length || snapshot.nodes.some(node => chapterFolder(node, root) === act)) return none;
	const chapters = chaptersOfAct(snapshot, root, act);
	// An Act is never drawn inside another Act: such Chapters move to their own Act first (`chapterActStep`).
	if (!chapters.length || chapters.some(node => actAround(snapshot, node.id))) return none;
	const ids = new Set(chapters.map(node => node.id));
	const drawn = containingGroups(snapshot, chapters[0]!.id).some(group => ordinaryGroup(group)
		&& chapters.every(node => containingGroups(snapshot, node.id).includes(group))
		&& !snapshot.nodes.some(other => !ids.has(other.id) && chapterFolder(other, root) && containingGroups(snapshot, other.id).includes(group)));
	if (drawn) return none;
	let outline: ReturnType<typeof outlineAct> = null;
	try { outline = outlineAct(snapshot, chapters.map(node => node.id)); } catch { /* Reported below. */ }
	if (!outline) return { kind: 'issue', message: `Could not add an Act group for ${act} without cutting other content. Draw a group around its Chapters and connect it in Plot.` };
	return { kind: 'act', act: { folderPath: act, title: chapterFolderTitle(act), box: outline.act }, changes: [...outline.changes] };
}

/** A whole book laid out in one pass: Act groups first, then Chapter groups, then scene cards, each at its final place. */
export interface BookPass { acts: NewActGroup[]; chapters: NewActGroup[]; scenes: { path: string; x: number; y: number }[] }
/** Space between what the author already has on the Canvas and a book laid out below it, past a group's name label. */
const BOOK_BELOW = 260;
/**
 * First use or an import on a Canvas that holds nothing of the book yet (CL-12, CL-13): every Chapter folder's scenes are laid
 * out in one pass by `layoutBook`, in Binder order. Each Act folder gets one row with its group around it; Chapters without
 * an Act wrap at the width of fifty one-scene Chapters, and a Chapter outside the Acts, such as a Prologue, gets its own row. The book goes below anything
 * the author already has. Scenes outside every Chapter are left to the ordinary pass. Null for any Canvas that already holds
 * a scene card, a file card of a scene, a connected Chapter or Act group, or invalid geometry: those keep item-by-item
 * placement, and an existing arrangement is never laid out again.
 */
export function bookLayoutStep(snapshot: PlanningCanvasSnapshot, root: string, scenePaths: readonly string[],
	hasChildFolder: (folder: string) => boolean): BookPass | null {
	const tracked = new Set(scenePaths), boxes: PlanningBox[] = [];
	for (const node of snapshot.nodes) {
		const box = planningBox(node);
		if (!box || readSagaCanvasMetadata(node.data)?.kind === 'scene' || node.type === 'file' && tracked.has(node.filePath ?? '')
			|| chapterFolder(node, root) || actFolder(node, root)) return null;
		boxes.push(box);
	}
	const folders = new Map<string, string[]>();
	for (const path of orderBinderPaths(scenePaths)) {
		const folder = sceneChapterFolder(root, path);
		if (!folder || hasChildFolder(folder)) continue;
		const list = folders.get(folder);
		if (list) list.push(path); else folders.set(folder, [path]);
	}
	if (!folders.size) return null;
	const chapters = orderBinderPaths([...folders.keys()]).map(folder => ({ folder, scenes: folders.get(folder)!, act: actFolderOf(root, folder) }));
	const plan = layoutBook(chapters.map(({ scenes, act }) => ({ scenes: scenes.length, act })), SCENE_CARD_SIZE, CHAPTER_CONTENT_INSET);
	const outline = [...plan.chapters, ...plan.acts.map(({ box }) => box)];
	const dx = boxes.length ? Math.min(...boxes.map(box => box.x)) - Math.min(...outline.map(box => box.x)) : 0;
	const dy = boxes.length ? Math.max(...boxes.map(box => box.y + box.height)) + BOOK_BELOW - Math.min(...outline.map(box => box.y)) : 0;
	const moved = (box: PlanningBox): PlanningBox => ({ ...box, x: box.x + dx, y: box.y + dy });
	return {
		acts: plan.acts.map(({ act, box }) => ({ folderPath: act, title: chapterFolderTitle(act), box: moved(box) })),
		chapters: chapters.map(({ folder }, at) => ({ folderPath: folder, title: chapterFolderTitle(folder), box: moved(plan.chapters[at]!) })),
		scenes: chapters.flatMap(({ scenes }, at) => scenes.map((path, index) => { const box = moved(plan.scenes[at]![index]!); return { path, x: box.x, y: box.y }; })),
	};
}
