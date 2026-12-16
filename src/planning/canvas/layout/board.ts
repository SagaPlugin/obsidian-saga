import { boxContains, boxesOverlap, groupContentInset, planningBox, type PlanningBox, type PlanningGeometryChange } from '../planning-layout';
import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../planning-canvas-adapter';
import { sceneCardPath } from '../../storylines/planning-thread-projection';

/** Space kept between cards, and between a card and a group it is not in. */
export const GAP = 20;
/** Native name labels hang above file cards and groups and grow when zoomed out, so cards above them keep this much more. */
const FILE_LABEL = 40, GROUP_LABEL = 60;
/** Padding of content inside a group, as the groups Saga grows have always had. */
export const GROUP_PADDING = { side: 40, bottom: 25 } as const;

export interface Point { readonly x: number; readonly y: number }
export interface Size { readonly width: number; readonly height: number }
export interface BoardItem {
	readonly id: string;
	readonly box: PlanningBox;
	readonly group: boolean;
	/** The manuscript folder of a Chapter group, '' for a Chapter without a folder, null for anything else. */
	readonly chapter: string | null;
	/**
	 * The manuscript folder of an Act group, null for anything else. Never a Chapter. An Act group without a folder (after
	 * Disconnect folder, or a copy) is an ordinary group (owner decision).
	 */
	readonly act: string | null;
	/** Path of a managed scene card. */
	readonly scene: string | null;
	readonly threadId: string | null;
	/** Room its native name label needs above it. */
	readonly label: number;
	/** Where content may start below the top of a group. */
	readonly inset: number;
}
export interface BoardEdge { readonly id: string; readonly from: string; readonly to: string; readonly data: Readonly<Record<string, unknown>> }

export const right = (box: PlanningBox): number => box.x + box.width;
export const bottom = (box: PlanningBox): number => box.y + box.height;
export const centre = (box: PlanningBox): Point => ({ x: box.x + box.width / 2, y: box.y + box.height / 2 });
export const boxAt = (point: Point, size: Size): PlanningBox => ({ x: Math.round(point.x), y: Math.round(point.y), width: size.width, height: size.height });
/** Stable reading order, so results never depend on the order of nodes in the file. */
export const byPosition = (a: BoardItem, b: BoardItem): number => a.box.y - b.box.y || a.box.x - b.box.x || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);

/**
 * One validated reading of a Canvas snapshot that placement plans against. Planning never changes the snapshot:
 * `withChanges` returns another board, and `changesFrom` lists what differs from the original.
 */
export class Board {
	private readonly byId: Map<string, BoardItem>;
	private readonly parents = new Map<string, readonly BoardItem[]>();
	private partners: Map<string, BoardItem[]> | null = null;
	private readonly groups: readonly BoardItem[];
	private constructor(readonly items: readonly BoardItem[], readonly edges: readonly BoardEdge[]) {
		this.byId = new Map(items.map(item => [item.id, item]));
		this.groups = items.filter(item => item.group);
	}
	/** Refuses invalid geometry and duplicate IDs; nothing is repaired. */
	static read(snapshot: PlanningCanvasSnapshot): Board {
		const ids = new Set<string>();
		const items = snapshot.nodes.map((node): BoardItem => {
			const box = planningBox(node);
			if (!box) throw new Error('Planning contains invalid geometry; repair that native object before inserting cards.');
			if (ids.has(node.id)) throw new Error('Planning contains duplicate native node IDs; insertion was left unchanged.');
			ids.add(node.id);
			const marker = readSagaCanvasMetadata(node.data), group = node.type === 'group';
			return { id: node.id, box, group, chapter: group && marker?.kind === 'chapter-group' ? marker.folderPath ?? '' : null,
				act: group && marker?.kind === 'act-group' && marker.folderPath ? marker.folderPath : null,
				scene: sceneCardPath(node), threadId: marker?.kind === 'thread-event' ? marker.threadId : null,
				label: group ? GROUP_LABEL : node.type === 'file' ? FILE_LABEL : 0, inset: group ? groupContentInset(node) : 0 };
		}).sort(byPosition);
		const edges = snapshot.edges.flatMap(({ id, data }) => typeof data.fromNode === 'string' && typeof data.toNode === 'string'
			&& ids.has(data.fromNode) && ids.has(data.toNode) ? [{ id, from: data.fromNode, to: data.toNode, data }] : [])
			.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
		return new Board(items, edges);
	}
	get(id: string): BoardItem | undefined { return this.byId.get(id); }
	require(id: string): BoardItem {
		const item = this.byId.get(id);
		if (!item) throw new Error('The Planning Canvas changed; the connected object is no longer there.');
		return item;
	}
	without(id: string): Board { return new Board(this.items.filter(item => item.id !== id), this.edges.filter(edge => edge.from !== id && edge.to !== id)); }
	withItem(item: BoardItem): Board { return new Board([...this.items, item].sort(byPosition), this.edges); }
	withBoxes(boxes: ReadonlyMap<string, PlanningBox>): Board {
		return boxes.size ? new Board(this.items.map(item => boxes.has(item.id) ? { ...item, box: boxes.get(item.id)! } : item).sort(byPosition), this.edges) : this;
	}
	changesFrom(before: Board): PlanningGeometryChange[] {
		return this.items.flatMap(item => {
			const old = before.get(item.id)?.box;
			return old && (old.x !== item.box.x || old.y !== item.box.y || old.width !== item.box.width || old.height !== item.box.height)
				? [{ id: item.id, before: old, after: item.box }] : [];
		});
	}
	/** Groups that fully hold the item, innermost first. */
	groupsOf(id: string): readonly BoardItem[] {
		const known = this.parents.get(id);
		if (known) return known;
		const item = this.require(id);
		const groups = this.groupsAround(item.box).filter(group => group.id !== id && !boxContains(item.box, group.box));
		this.parents.set(id, groups);
		return groups;
	}
	/** Scenes and Chapters directly connected to a card, in either direction. */
	partnersOf(id: string): readonly BoardItem[] {
		if (!this.partners) {
			this.partners = new Map();
			for (const { from, to } of this.edges) for (const [card, other] of [[from, this.byId.get(to)], [to, this.byId.get(from)]] as const) {
				if (!other || other.scene === null && other.chapter === null) continue;
				const known = this.partners.get(card);
				if (known) known.push(other); else this.partners.set(card, [other]);
			}
		}
		return this.partners.get(id) ?? [];
	}
	groupsAround(box: PlanningBox): BoardItem[] {
		return this.groups.filter(group => boxContains(group.box, box))
			.sort((a, b) => a.box.width * a.box.height - b.box.width * b.box.height || byPosition(a, b));
	}
	chapterOf(id: string): BoardItem | undefined { return this.groupsOf(id).find(group => group.chapter !== null); }
	contentsOf(groupId: string): BoardItem[] {
		const group = this.require(groupId);
		return this.items.filter(item => item.id !== groupId && boxContains(group.box, item.box) && !boxContains(item.box, group.box));
	}
}

/** The area of a group that may hold content. */
export function contentArea(group: BoardItem): { left: number; top: number; right: number; bottom: number } {
	return { left: group.box.x + GROUP_PADDING.side, top: group.box.y + group.inset,
		right: right(group.box) - GROUP_PADDING.side, bottom: bottom(group.box) - GROUP_PADDING.bottom };
}

/** A new box with its label clears everything, and lies fully inside the `inside` groups and fully outside all others. */
export function isFree(board: Pick<Board, 'items'>, box: PlanningBox, inside: ReadonlySet<string>, label = 0, ignore?: ReadonlySet<string>): boolean {
	return board.items.every(item => {
		if (ignore?.has(item.id)) return true;
		if (item.group && inside.has(item.id)) {
			const area = contentArea(item);
			return box.x >= area.left && box.y >= area.top && right(box) <= area.right && bottom(box) <= area.bottom;
		}
		return box.x >= right(item.box) + GAP || right(box) + GAP <= item.box.x
			|| box.y - label >= bottom(item.box) + GAP || bottom(box) + GAP + item.label <= item.box.y;
	});
}

/**
 * Nearest free top-left corner to `ideal`, moving nothing. A closest point lies at the ideal height or on the edge of a
 * blocked area; at each such height the blocked stretches are merged and the ideal x goes to its nearest open end.
 */
export function nearestFree(board: Board, size: Size, ideal: Point, inside: ReadonlySet<string>, label = 0): PlanningBox | null {
	type Area = { left: number; right: number; top: number; bottom: number };
	const blocked: Area[] = [];
	for (const item of board.items) {
		const outer: Area = { left: item.box.x - size.width - GAP, right: right(item.box) + GAP,
			top: item.box.y - size.height - GAP - item.label, bottom: bottom(item.box) + GAP + label };
		if (!item.group || !inside.has(item.id)) { blocked.push(outer); continue; }
		const area = contentArea(item), far = Number.MAX_SAFE_INTEGER;
		if (area.right - area.left < size.width || area.bottom - area.top < size.height) return null;
		blocked.push({ left: -far, right: area.left, top: -far, bottom: far }, { left: area.right - size.width, right: far, top: -far, bottom: far },
			{ left: -far, right: far, top: -far, bottom: area.top }, { left: -far, right: far, top: area.bottom - size.height, bottom: far });
	}
	let best: { x: number; y: number; distance: number } | undefined;
	for (const y of new Set([ideal.y, ...blocked.flatMap(area => [area.top, area.bottom])])) {
		if (Math.abs(y) >= Number.MAX_SAFE_INTEGER || best && Math.abs(y - ideal.y) > best.distance) continue;
		const merged: { left: number; right: number }[] = [];
		for (const area of blocked.filter(item => item.top < y && y < item.bottom).sort((a, b) => a.left - b.left)) {
			const previous = merged[merged.length - 1];
			if (previous && area.left < previous.right) previous.right = Math.max(previous.right, area.right);
			else merged.push({ left: area.left, right: area.right });
		}
		const stretch = merged.find(item => item.left < ideal.x && ideal.x < item.right);
		for (const x of stretch ? [stretch.left, stretch.right] : [ideal.x]) {
			if (Math.abs(x) >= Number.MAX_SAFE_INTEGER) continue;
			const distance = Math.hypot(x - ideal.x, y - ideal.y);
			if (!best || distance < best.distance || distance === best.distance && (y > best.y || y === best.y && x > best.x)) best = { x, y, distance };
		}
	}
	return best ? boxAt(best, size) : null;
}

/** Nothing that was apart overlaps now, and every object is held by exactly the groups that held it before. */
export function keepsArrangement(before: Board, after: Board): boolean {
	// Objects that moved by the same distance cannot have changed towards each other, so only the rest is compared.
	const together = new Map<string, BoardItem[]>();
	for (const item of after.items) {
		const old = before.require(item.id).box, { box } = item;
		const key = old.width === box.width && old.height === box.height ? `${box.x - old.x},${box.y - old.y}` : item.id;
		const known = together.get(key);
		if (known) known.push(item); else together.set(key, [item]);
	}
	const sets = [...together.values()];
	for (let a = 0; a < sets.length; a++) for (let b = a + 1; b < sets.length; b++) for (const item of sets[a]!) {
		const old = before.require(item.id).box;
		for (const other of sets[b]!) {
			const was = before.require(other.id).box;
			if (item.group && boxContains(old, was) !== boxContains(item.box, other.box)
				|| other.group && boxContains(was, old) !== boxContains(other.box, item.box)
				|| boxesOverlap(item.box, other.box) && !boxesOverlap(old, was)) return false;
		}
	}
	return true;
}
