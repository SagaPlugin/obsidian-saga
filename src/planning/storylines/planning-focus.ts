import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { containingGroups } from '../planning-model';
import { isThreadCanvasData } from './planning-threads';
import { sceneCardPath } from './planning-thread-projection';

/**
 * Canvas Focus is presentation only: these IDs become CSS classes on one live view and are never
 * written to the Canvas, the scene notes, or settings.
 */
export type PlanningFocusTarget = Readonly<{ kind: 'plotline' | 'thread' | 'promise'; id: string }>;

export interface PlanningFocusIds {
	/** Fully emphasized objects (the focused entity's scene cards, plus a Thread's own cards). */
	match: ReadonlySet<string>;
	/** Objects kept visible for orientation. */
	context: ReadonlySet<string>;
	/** Edges kept visible. */
	edges: ReadonlySet<string>;
}

export function sameFocusTarget(left: PlanningFocusTarget | null | undefined, right: PlanningFocusTarget | null | undefined): boolean {
	return !!left && !!right && left.kind === right.kind && left.id === right.id;
}

/**
 * Text cards on a train that links two different matched scenes. As in PlanningGraph, text cards are
 * traversable, scenes end a train and every other node is a boundary; direction is ignored because
 * Thread participation counts edges either way. Side branches are pruned (a non-scene node with at
 * most one neighbor cannot lie on a path between two scenes), then each remaining text component
 * counts only when it touches at least two distinct matched scenes.
 */
function connectingTrainCards(snapshot: PlanningCanvasSnapshot, match: ReadonlySet<string>): Set<string> {
	const text = new Set(snapshot.nodes.filter(node => node.type === 'text').map(node => node.id));
	const neighbors = new Map<string, Set<string>>();
	const link = (from: string, to: string): void => {
		const set = neighbors.get(from) ?? new Set<string>();
		set.add(to); neighbors.set(from, set);
	};
	for (const edge of snapshot.edges) {
		const from = edge.data.fromNode, to = edge.data.toNode;
		if (typeof from !== 'string' || typeof to !== 'string' || from === to) continue;
		if (!(text.has(from) || match.has(from)) || !(text.has(to) || match.has(to)) || !text.has(from) && !text.has(to)) continue;
		link(from, to); link(to, from);
	}
	const removed = new Set<string>();
	const pending = [...text].filter(id => (neighbors.get(id)?.size ?? 0) <= 1);
	while (pending.length) {
		const id = pending.pop()!;
		if (removed.has(id)) continue;
		removed.add(id);
		for (const next of neighbors.get(id) ?? []) {
			const set = neighbors.get(next)!;
			set.delete(id);
			if (text.has(next) && !removed.has(next) && set.size <= 1) pending.push(next);
		}
	}
	const cards = new Set<string>(), seen = new Set<string>();
	for (const start of text) {
		if (removed.has(start) || seen.has(start)) continue;
		const component: string[] = [], scenes = new Set<string>(), stack = [start];
		seen.add(start);
		while (stack.length) {
			const id = stack.pop()!;
			component.push(id);
			for (const next of neighbors.get(id) ?? []) {
				if (match.has(next)) scenes.add(next);
				else if (!seen.has(next)) { seen.add(next); stack.push(next); }
			}
		}
		if (scenes.size >= 2) for (const id of component) cards.add(id);
	}
	return cards;
}

/**
 * Plotline Focus: match = managed scene cards of member scenes; context = every group fully containing
 * a match (Chapters/Acts/generic groups), every text card with a direct edge to a match, and every text
 * card on a train linking two matches; edges = edges whose two ends are both emphasized.
 */
export function plotlineFocus(snapshot: PlanningCanvasSnapshot, memberScenePaths: ReadonlySet<string>): PlanningFocusIds {
	const match = new Set<string>();
	for (const node of snapshot.nodes) {
		const path = node.linkedFilePath ?? node.filePath;
		if (node.type === 'file' && path && memberScenePaths.has(path) && readSagaCanvasMetadata(node.data)?.kind === 'scene')
			match.add(node.id);
	}
	const context = new Set<string>();
	if (match.size) {
		for (const id of match) for (const group of containingGroups(snapshot, id)) context.add(group.id);
		const text = new Set(snapshot.nodes.filter(node => node.type === 'text').map(node => node.id));
		for (const edge of snapshot.edges) {
			const from = edge.data.fromNode, to = edge.data.toNode;
			if (typeof from !== 'string' || typeof to !== 'string') continue;
			if (match.has(from) && text.has(to)) context.add(to);
			if (match.has(to) && text.has(from)) context.add(from);
		}
		for (const id of connectingTrainCards(snapshot, match)) context.add(id);
	}
	return { match, context, edges: emphasizedEdges(snapshot, match, context) };
}

/**
 * Thread Focus: match = every valid card of the Thread (by `threadId`, never topology) plus the scene
 * cards directly connected to one of them in either direction (participation); context = every group
 * fully containing a match; edges = edges whose two ends are both emphasized (Thread trains, scene
 * attachments). Other cards connected to the Thread stay dimmed.
 */
export function threadFocus(snapshot: PlanningCanvasSnapshot, threadId: string): PlanningFocusIds {
	const cards = new Set<string>();
	for (const node of snapshot.nodes) {
		const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		if (marker?.kind === 'thread-event' && marker.threadId === threadId) cards.add(node.id);
	}
	const match = new Set(cards), byId = new Map(snapshot.nodes.map(node => [node.id, node]));
	for (const edge of snapshot.edges) {
		const from = edge.data.fromNode, to = edge.data.toNode;
		if (typeof from !== 'string' || typeof to !== 'string') continue;
		const other = cards.has(from) ? to : cards.has(to) ? from : null;
		const node = other ? byId.get(other) : undefined;
		if (node && sceneCardPath(node)) match.add(node.id);
	}
	const context = new Set<string>();
	for (const id of match) for (const group of containingGroups(snapshot, id)) context.add(group.id);
	return { match, context, edges: emphasizedEdges(snapshot, match, context) };
}

/**
 * Promise Focus, from the graph's relationship for this snapshot: match = the Promise card, its Payoff cards, and the
 * scenes introducing it and paying it off; context = every group fully containing a match and the cards on a directed
 * path of this relationship; edges = edges whose two ends are both emphasized. Direction matters here, unlike a Plotline's
 * trains: another Promise between the same two scenes links them too, but isn't on any path through this Promise.
 */
export function promiseFocus(snapshot: PlanningCanvasSnapshot, relationship: Readonly<{ promiseId: string; payoffIds: readonly string[];
	introducingSceneIds: readonly string[]; payoffSceneIds: readonly string[] }>): PlanningFocusIds {
	const present = new Set(snapshot.nodes.map(node => node.id));
	const match = new Set([relationship.promiseId, ...relationship.payoffIds, ...relationship.introducingSceneIds, ...relationship.payoffSceneIds].filter(id => present.has(id)));
	const context = promisePathCards(snapshot, relationship);
	for (const id of match) context.delete(id);
	for (const id of match) for (const group of containingGroups(snapshot, id)) context.add(group.id);
	return { match, context, edges: emphasizedEdges(snapshot, match, context) };
}

/**
 * Cards on a directed path scene → Promise, Promise → Payoff or Payoff → scene, walking as PlanningGraph does: edges are
 * followed in their direction, text cards are traversable, and scenes, groups and Thread cards end a walk. A card counts
 * when it is reachable forward from one end and backward from the other, so side branches and parallel lines drop out.
 */
function promisePathCards(snapshot: PlanningCanvasSnapshot, relationship: Readonly<{ promiseId: string; payoffIds: readonly string[];
	introducingSceneIds: readonly string[]; payoffSceneIds: readonly string[] }>): Set<string> {
	const cards = new Set(snapshot.nodes.filter(node => node.type === 'text' && !isThreadCanvasData(node.data)).map(node => node.id));
	const outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>();
	for (const edge of snapshot.edges) {
		const from = edge.data.fromNode, to = edge.data.toNode;
		if (typeof from !== 'string' || typeof to !== 'string') continue;
		outgoing.set(from, [...outgoing.get(from) ?? [], to]);
		incoming.set(to, [...incoming.get(to) ?? [], from]);
	}
	const reach = (starts: readonly string[], adjacency: ReadonlyMap<string, readonly string[]>): Set<string> => {
		const visited = new Set<string>(), pending = [...starts];
		while (pending.length) for (const next of adjacency.get(pending.pop()!) ?? [])
			if (cards.has(next) && !visited.has(next)) { visited.add(next); pending.push(next); }
		return visited;
	};
	const path = new Set<string>();
	const between = (from: readonly string[], to: readonly string[]): void => {
		const ahead = reach(from, outgoing), behind = reach(to, incoming);
		for (const id of ahead) if (behind.has(id)) path.add(id);
	};
	between(relationship.introducingSceneIds, [relationship.promiseId]);
	between([relationship.promiseId], relationship.payoffIds);
	between(relationship.payoffIds, relationship.payoffSceneIds);
	return path;
}

function emphasizedEdges(snapshot: PlanningCanvasSnapshot, match: ReadonlySet<string>, context: ReadonlySet<string>): Set<string> {
	const edges = new Set<string>();
	for (const edge of snapshot.edges) {
		const from = edge.data.fromNode, to = edge.data.toNode;
		if (typeof from === 'string' && typeof to === 'string' && (match.has(from) || context.has(from)) && (match.has(to) || context.has(to)))
			edges.add(edge.id);
	}
	return edges;
}
