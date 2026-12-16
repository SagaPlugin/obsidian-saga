import { NODE_HEIGHT, NODE_WIDTH, type GraphPosition } from './relationship-graph';
import type { RelationshipRole } from './relationship-model';

/**
 * Family tree and Hierarchy (docs/lore-relationships.md), pure. Rows come only from authored relationships and their roles'
 * fixed orientation: a Parentage source is the parent, a Hierarchy source the superior; a Partnership asks its two notes
 * to share a row. Nothing is inferred (two parents of one child are not partners), nothing is corrected: a note in a
 * cycle of parentage or command has no row and is shown apart with its reason, and a partnership that cannot share a
 * row (partners who are also ancestor and descendant) stays unaligned and is counted. Disconnected branches lie side by
 * side. Within a row the order is deterministic (barycentre sweeps, partners side by side, then title). A position the
 * author saved keeps its horizontal place; the row always comes from the data, so a position can never assert a
 * generation or rank the data does not hold (owner decision O3).
 */
export type StructuredMode = 'family' | 'hierarchy';
export const STRUCTURED_ROLES: Readonly<Record<StructuredMode, { down: readonly RelationshipRole[]; same: readonly RelationshipRole[] }>> = {
	family: { down: ['parentage'], same: ['partnership'] },
	hierarchy: { down: ['hierarchy'], same: [] },
};
export function structuredRole(mode: StructuredMode, role: RelationshipRole): 'down' | 'same' | null {
	return STRUCTURED_ROLES[mode].down.includes(role) ? 'down' : STRUCTURED_ROLES[mode].same.includes(role) ? 'same' : null;
}
/** A structural relationship between shown notes: `down` from the parent or superior to the child or subordinate. */
export interface StructuredEdge { source: string; target: string; kind: 'down' | 'same' }
export type UnplacedReason = 'unconnected' | 'cycle';
export interface StructuredLayout {
	positions: Map<string, GraphPosition>;
	/** Each placed note's row: generation or level, 0 at the top of its branch. */
	rows: Map<string, number>;
	unplaced: Map<string, UnplacedReason>;
	/** Partnerships whose notes could not share a row. */
	unaligned: number;
	/** The y of each row, and of the strips of notes shown apart, for labels. */
	bands: { y: number; label: string }[];
}
export const ROW_HEIGHT = NODE_HEIGHT + 96;
const SPACING = NODE_WIDTH + 28, BRANCH_GAP = 120;

/** Strongly connected components with more than one note: the notes in cycles of `down` relationships (Tarjan). */
function cyclic(nodes: readonly string[], down: ReadonlyMap<string, string[]>): Set<string> {
	const index = new Map<string, number>(), low = new Map<string, number>(), stack: string[] = [], on = new Set<string>(), result = new Set<string>();
	let counter = 0;
	const visit = (node: string) => {
		index.set(node, counter); low.set(node, counter); counter++; stack.push(node); on.add(node);
		for (const next of down.get(node) ?? []) {
			if (!index.has(next)) { visit(next); low.set(node, Math.min(low.get(node)!, low.get(next)!)); }
			else if (on.has(next)) low.set(node, Math.min(low.get(node)!, index.get(next)!));
		}
		if (low.get(node) === index.get(node)) {
			const component: string[] = [];
			let member: string;
			do { member = stack.pop()!; on.delete(member); component.push(member); } while (member !== node);
			if (component.length > 1) for (const item of component) result.add(item);
		}
	};
	for (const node of nodes) if (!index.has(node)) visit(node);
	return result;
}

export function structuredLayout(keys: readonly string[], edges: readonly StructuredEdge[], options: {
	mode: StructuredMode; title: (key: string) => string; saved?: ReadonlyMap<string, { x: number }>;
}): StructuredLayout {
	const shown = new Set(keys), saved = options.saved ?? new Map<string, { x: number }>();
	const byTitle = (a: string, b: string) => options.title(a).localeCompare(options.title(b)) || a.localeCompare(b);
	const valid = edges.filter(edge => shown.has(edge.source) && shown.has(edge.target) && edge.source !== edge.target);
	const involved = new Set(valid.flatMap(edge => [edge.source, edge.target]));
	const unplaced = new Map<string, UnplacedReason>();
	for (const key of keys) if (!involved.has(key)) unplaced.set(key, 'unconnected');
	const down = new Map<string, string[]>();
	for (const edge of valid) if (edge.kind === 'down') down.set(edge.source, [...down.get(edge.source) ?? [], edge.target]);
	const nodes = [...involved].sort(byTitle);
	for (const key of cyclic(nodes, down)) unplaced.set(key, 'cycle');
	const placed = nodes.filter(key => !unplaced.has(key));
	const placedSet = new Set(placed);
	const downEdges = valid.filter(edge => edge.kind === 'down' && placedSet.has(edge.source) && placedSet.has(edge.target));
	const sameEdges = valid.filter(edge => edge.kind === 'same' && placedSet.has(edge.source) && placedSet.has(edge.target));
	const parents = new Map<string, string[]>(), children = new Map<string, string[]>();
	for (const edge of downEdges) { parents.set(edge.target, [...parents.get(edge.target) ?? [], edge.source]); children.set(edge.source, [...children.get(edge.source) ?? [], edge.target]); }
	// A topological order of the acyclic rest (Kahn, ties by title).
	const order: string[] = [], indegree = new Map(placed.map(key => [key, parents.get(key)?.length ?? 0]));
	const ready = placed.filter(key => !indegree.get(key));
	while (ready.length) {
		ready.sort(byTitle);
		const key = ready.shift()!; order.push(key);
		for (const child of children.get(key) ?? []) { indegree.set(child, indegree.get(child)! - 1); if (!indegree.get(child)) ready.push(child); }
	}
	const descends = (from: string, to: string) => {
		const seen = new Set<string>(), queue = [from];
		while (queue.length) { const key = queue.pop()!; if (key === to) return true; if (seen.has(key)) continue; seen.add(key); queue.push(...children.get(key) ?? []); }
		return false;
	};
	// Longest-path rows with floors; partners raise the lower of the two, unless they are ancestor and descendant.
	const floors = new Map<string, number>(), rows = new Map<string, number>();
	let unaligned = 0;
	for (let round = 0; round < 32; round++) {
		rows.clear();
		for (const key of order) rows.set(key, Math.max(floors.get(key) ?? 0, ...(parents.get(key) ?? []).map(parent => rows.get(parent)! + 1)));
		let changed = false;
		unaligned = 0;
		for (const edge of sameEdges) {
			const a = rows.get(edge.source)!, b = rows.get(edge.target)!;
			if (a === b) continue;
			const [low, high] = a < b ? [edge.source, edge.target] : [edge.target, edge.source];
			if (descends(low, high) || descends(high, low) || round === 31) { unaligned++; continue; }
			floors.set(low, Math.max(a, b)); changed = true;
		}
		if (!changed) break;
	}
	// Branches: connected placed notes, laid out side by side, largest first.
	const neighbours = new Map<string, string[]>();
	for (const edge of [...downEdges, ...sameEdges]) {
		neighbours.set(edge.source, [...neighbours.get(edge.source) ?? [], edge.target]); neighbours.set(edge.target, [...neighbours.get(edge.target) ?? [], edge.source]);
	}
	const branches: string[][] = [], seen = new Set<string>();
	for (const start of placed) {
		if (seen.has(start)) continue;
		const branch: string[] = [], queue = [start]; seen.add(start);
		while (queue.length) { const key = queue.shift()!; branch.push(key); for (const next of neighbours.get(key) ?? []) if (!seen.has(next)) { seen.add(next); queue.push(next); } }
		branches.push(branch);
	}
	branches.sort((a, b) => b.length - a.length || byTitle([...a].sort(byTitle)[0]!, [...b].sort(byTitle)[0]!));
	const positions = new Map<string, GraphPosition>();
	let left = 0, deepest = 0;
	for (const branch of branches) {
		const top = Math.min(...branch.map(key => rows.get(key)!));
		for (const key of branch) rows.set(key, rows.get(key)! - top);
		const levels: string[][] = [];
		for (const key of branch.sort(byTitle)) (levels[rows.get(key)!] ??= []).push(key);
		const slot = new Map<string, number>();
		const index = () => { for (const level of levels) level?.forEach((key, i) => slot.set(key, i)); };
		index();
		const centre = (keys: readonly string[]) => keys.length ? keys.reduce((sum, key) => sum + slot.get(key)!, 0) / keys.length : null;
		for (let sweep = 0; sweep < 4; sweep++) {
			for (let level = 1; level < levels.length; level++) levels[level]?.sort((a, b) => (centre(parents.get(a) ?? []) ?? slot.get(a)!) - (centre(parents.get(b) ?? []) ?? slot.get(b)!) || byTitle(a, b));
			index();
			for (let level = levels.length - 2; level >= 0; level--) levels[level]?.sort((a, b) => (centre(children.get(a) ?? []) ?? slot.get(a)!) - (centre(children.get(b) ?? []) ?? slot.get(b)!) || byTitle(a, b));
			index();
		}
		// Partners side by side: each partner follows the first of its partners in the row.
		for (const level of levels) if (level) for (const edge of sameEdges) {
			const a = level.indexOf(edge.source), b = level.indexOf(edge.target);
			if (a < 0 || b < 0 || Math.abs(a - b) === 1) continue;
			const [anchor, move] = a < b ? [edge.source, edge.target] : [edge.target, edge.source];
			level.splice(level.indexOf(move), 1); level.splice(level.indexOf(anchor) + 1, 0, move);
		}
		const width = Math.max(...levels.map(level => level?.length ?? 0)) * SPACING;
		for (const [row, level] of levels.entries()) if (level) {
			const offset = left + (width - level.length * SPACING) / 2 + SPACING / 2;
			level.forEach((key, i) => positions.set(key, { x: saved.get(key)?.x ?? offset + i * SPACING, y: row * ROW_HEIGHT }));
			deepest = Math.max(deepest, row);
		}
		left += width + BRANCH_GAP;
	}
	// Notes shown apart, in their own strips below the branches, with their reason as the label.
	const bands: StructuredLayout['bands'] = [];
	let y = (deepest + 1) * ROW_HEIGHT + 40;
	const labels: Record<UnplacedReason, string> = {
		unconnected: options.mode === 'family' ? 'Not in the family tree: no parentage or partnership among these notes' : 'Not in the hierarchy: no Hierarchy relationship among these notes',
		cycle: options.mode === 'family' ? 'In a cycle of parentage: shown apart, unchanged' : 'In a cycle of command: shown apart, unchanged',
	};
	for (const reason of ['cycle', 'unconnected'] as const) {
		const strip = [...unplaced].filter(([, why]) => why === reason).map(([key]) => key).sort(byTitle);
		if (!strip.length) continue;
		bands.push({ y: y - NODE_HEIGHT / 2 - 18, label: labels[reason] });
		strip.forEach((key, i) => positions.set(key, { x: saved.get(key)?.x ?? SPACING / 2 + i * SPACING, y }));
		y += ROW_HEIGHT;
	}
	// Keep saved and computed cards of one row from covering each other: computed ones give way to the right.
	const byRow = new Map<number, string[]>();
	for (const [key, position] of positions) byRow.set(position.y, [...byRow.get(position.y) ?? [], key]);
	for (const row of byRow.values()) {
		row.sort((a, b) => positions.get(a)!.x - positions.get(b)!.x || byTitle(a, b));
		for (let i = 1; i < row.length; i++) {
			const before = positions.get(row[i - 1]!)!, current = positions.get(row[i]!)!;
			if (current.x - before.x < SPACING && !saved.has(row[i]!)) current.x = before.x + SPACING;
		}
	}
	for (const position of positions.values()) position.x = Math.round(position.x);
	return { positions, rows, unplaced, unaligned, bands };
}
