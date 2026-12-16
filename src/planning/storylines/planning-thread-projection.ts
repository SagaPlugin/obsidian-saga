import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { isThreadCanvasData } from './planning-threads';
import { linkTargetName, parsePlotlineEntry } from './planning-plotline-membership';

/**
 * Thread participation and the `saga-scene-threads` projection. A scene participates in a Thread when a
 * direct edge (either direction) joins its managed card to a card of that Thread; trains through other
 * cards never count. The Canvas is the source of truth; everything here is derived and writes nothing.
 */

/** Saga's creation flows only: Introduction is Scene → card, every other role card → Scene. */
export function threadEdgeEnds(role: string, sceneNodeId: string, cardNodeId: string): { fromNode: string; toNode: string } {
	return role === 'introduction' ? { fromNode: sceneNodeId, toNode: cardNodeId } : { fromNode: cardNodeId, toNode: sceneNodeId };
}

/**
 * Top-left of a card dropped at the end of a native connection: `side` is the new card's side that faces
 * the source (what native Canvas passes as `position` when it creates a card there).
 */
export function connectionDropOrigin(point: { x: number; y: number }, side: string, size: { width: number; height: number }): { x: number; y: number } {
	if (side === 'right') return { x: point.x - size.width, y: point.y - size.height / 2 };
	if (side === 'top') return { x: point.x - size.width / 2, y: point.y };
	if (side === 'bottom') return { x: point.x - size.width / 2, y: point.y - size.height };
	return { x: point.x, y: point.y - size.height / 2 };
}

export interface SceneThreadParticipation {
	/** Thread IDs of the valid Thread cards directly connected to the scene, sorted, without duplicates. */
	threadIds: readonly string[];
	/** The scene touches a card with malformed Thread metadata, so its Thread set is not fully known. */
	unresolved: boolean;
}

const NONE: SceneThreadParticipation = { threadIds: [], unresolved: false };

type NodeClass = { kind: 'scene'; path: string } | { kind: 'thread'; threadId: string } | { kind: 'malformed' };

/** Live path first: it can lead the serialized path during a rename. */
export function sceneCardPath(node: PlanningCanvasObject): string | null {
	const marker = node.type === 'file' ? readSagaCanvasMetadata(node.data) : null;
	if (marker?.kind !== 'scene' || marker.pendingCopyOf || marker.pendingDelete) return null;
	return node.linkedFilePath ?? node.filePath ?? null;
}

function classify(node: PlanningCanvasObject): NodeClass | null {
	const path = sceneCardPath(node);
	if (path) return { kind: 'scene', path };
	if (!isThreadCanvasData(node.data)) return null;
	const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
	return marker?.kind === 'thread-event' ? { kind: 'thread', threadId: marker.threadId } : { kind: 'malformed' };
}

const classKey = (value: NodeClass | null | undefined): string => !value ? ''
	: value.kind === 'scene' ? `scene\0${value.path}` : value.kind === 'thread' ? `thread\0${value.threadId}` : 'malformed';

/**
 * Scene path → participating Threads for one Canvas file. `update` diffs nodes and edges like
 * `PlanningGraph` and recomputes only scenes touched by a changed node or edge, returning the paths whose
 * derived value changed (these, and only these, need a projection write).
 */
export class ThreadIndex {
	private scope = '';
	private classes = new Map<string, NodeClass>();
	private edges = new Map<string, readonly [string, string]>();
	private incident = new Map<string, Set<string>>();
	private scenesByPath = new Map<string, Set<string>>();
	private values = new Map<string, SceneThreadParticipation>();

	get(path: string): SceneThreadParticipation { return this.values.get(path) ?? NONE; }
	/** Participating scenes per Thread ID (Storylines counts). */
	sceneCounts(): Map<string, number> {
		const counts = new Map<string, number>();
		for (const value of this.values.values()) for (const id of value.threadIds) counts.set(id, (counts.get(id) ?? 0) + 1);
		return counts;
	}
	reset(): void {
		this.scope = ''; this.classes.clear(); this.edges.clear(); this.incident.clear(); this.scenesByPath.clear(); this.values.clear();
	}

	update(snapshot: Pick<PlanningCanvasSnapshot, 'projectId' | 'canvasPath' | 'nodes' | 'edges'>): string[] {
		const scope = `${snapshot.projectId}\0${snapshot.canvasPath}`;
		const changedPaths = new Set<string>();
		if (scope !== this.scope) {
			for (const path of this.values.keys()) changedPaths.add(path);
			this.reset(); this.scope = scope;
		}
		const classes = new Map<string, NodeClass>();
		for (const node of snapshot.nodes) { const value = classify(node); if (value) classes.set(node.id, value); }
		const edges = new Map<string, readonly [string, string]>();
		for (const edge of snapshot.edges) {
			const { fromNode, toNode } = edge.data;
			if (typeof fromNode === 'string' && typeof toNode === 'string') edges.set(edge.id, [fromNode, toNode]);
		}
		const seeds = new Set<string>();
		for (const id of new Set([...classes.keys(), ...this.classes.keys()]))
			if (classKey(classes.get(id)) !== classKey(this.classes.get(id))) seeds.add(id);
		for (const id of new Set([...edges.keys(), ...this.edges.keys()])) {
			const next = edges.get(id), previous = this.edges.get(id);
			if (next?.[0] === previous?.[0] && next?.[1] === previous?.[1]) continue;
			for (const endpoint of [...(next ?? []), ...(previous ?? [])]) seeds.add(endpoint);
			for (const endpoint of previous ?? []) this.incident.get(endpoint)?.delete(id);
			if (next) { this.edges.set(id, next); for (const endpoint of next) this.link(endpoint, id); }
			else this.edges.delete(id);
		}
		if (!seeds.size) return [...changedPaths];
		// A changed Thread card affects every scene it touches; a changed scene card affects its old and new path.
		const affected = new Set<string>();
		const visit = (id: string): void => {
			for (const value of [this.classes.get(id), classes.get(id)]) if (value?.kind === 'scene') affected.add(value.path);
			for (const edgeId of this.incident.get(id) ?? []) {
				const [from, to] = this.edges.get(edgeId)!;
				const other = from === id ? to : from;
				for (const value of [this.classes.get(other), classes.get(other)]) if (value?.kind === 'scene') affected.add(value.path);
			}
		};
		for (const id of seeds) visit(id);
		for (const id of seeds) {
			const previous = this.classes.get(id), next = classes.get(id);
			if (previous?.kind === 'scene') this.scenesByPath.get(previous.path)?.delete(id);
			if (next) this.classes.set(id, next); else this.classes.delete(id);
			if (next?.kind === 'scene') {
				const ids = this.scenesByPath.get(next.path) ?? new Set<string>();
				ids.add(id); this.scenesByPath.set(next.path, ids);
			}
		}
		for (const path of affected) {
			const next = this.derive(path), previous = this.get(path);
			if (next.unresolved === previous.unresolved && next.threadIds.join('\0') === previous.threadIds.join('\0')) continue;
			if (next.threadIds.length || next.unresolved) this.values.set(path, next); else this.values.delete(path);
			changedPaths.add(path);
		}
		for (const [path, ids] of this.scenesByPath) if (!ids.size) this.scenesByPath.delete(path);
		return [...changedPaths];
	}

	private link(nodeId: string, edgeId: string): void {
		const ids = this.incident.get(nodeId) ?? new Set<string>();
		ids.add(edgeId); this.incident.set(nodeId, ids);
	}

	private derive(path: string): SceneThreadParticipation {
		const threadIds = new Set<string>();
		let unresolved = false;
		for (const sceneId of this.scenesByPath.get(path) ?? []) for (const edgeId of this.incident.get(sceneId) ?? []) {
			const [from, to] = this.edges.get(edgeId)!;
			const other = this.classes.get(from === sceneId ? to : from);
			if (other?.kind === 'thread') threadIds.add(other.threadId);
			else if (other?.kind === 'malformed') unresolved = true;
		}
		return { threadIds: [...threadIds].sort(), unresolved };
	}
}

/** Thread cards directly connected to one scene card, in snapshot order (Scene details). */
export function sceneThreadCards(snapshot: Pick<PlanningCanvasSnapshot, 'nodes' | 'edges'>, sceneNodeId: string): PlanningCanvasObject[] {
	const neighbors = new Set(snapshot.edges.flatMap(edge => edge.data.fromNode === sceneNodeId ? [edge.data.toNode]
		: edge.data.toNode === sceneNodeId ? [edge.data.fromNode] : []));
	return snapshot.nodes.filter(node => neighbors.has(node.id) && node.type === 'text'
		&& readSagaCanvasMetadata(node.data)?.kind === 'thread-event');
}

export interface ThreadRename { oldPath: string; id: string }

/**
 * The `saga-scene-threads` value for one scene. Entries that resolve to a wanted Thread keep their text and
 * position; entries for other Threads, duplicates and (unless `keepUnknown`) anything that is not a link to
 * a valid Thread note are removed; wanted Threads without an entry are appended in `wanted` order. An
 * unresolved link naming a renamed Thread's old path or basename is relinked in place (alias kept).
 * `keepUnknown` is set when the scene touches a card whose Thread cannot be linked (no valid note,
 * malformed metadata): what might be that Thread's link is then kept rather than guessed away.
 * Returns null when nothing changes.
 */
export function projectThreadEntries(entries: readonly string[], wanted: readonly string[], keepUnknown: boolean,
	resolve: (target: string) => { resolves: boolean; threadId: string | null }, renames: readonly ThreadRename[],
	link: (threadId: string, alias: string | null) => string): string[] | null {
	const want = new Set(wanted), seen = new Set<string>(), next: string[] = [];
	for (const raw of entries) {
		const parsed = parsePlotlineEntry(raw);
		const resolved = parsed ? resolve(parsed.target) : { resolves: false, threadId: null };
		let id = resolved.threadId, text = raw;
		if (!id && parsed && !resolved.resolves) {
			const target = parsed.target.replace(/\.md$/iu, '').toLocaleLowerCase(), name = linkTargetName(parsed.target).toLocaleLowerCase();
			const rename = renames.find(item => want.has(item.id) && (item.oldPath.replace(/\.md$/iu, '').toLocaleLowerCase() === target
				|| linkTargetName(item.oldPath).toLocaleLowerCase() === name));
			if (rename) { id = rename.id; text = link(rename.id, parsed.alias); }
		}
		if (id) { if (want.has(id) && !seen.has(id)) { seen.add(id); next.push(text); } }
		else if (keepUnknown) next.push(raw);
	}
	for (const id of wanted) if (!seen.has(id)) next.push(link(id, null));
	return next.length === entries.length && next.every((value, index) => value === entries[index]) ? null : next;
}

/**
 * Threads resolved on this Canvas: a valid card with the Resolution role joined by a direct edge (either
 * direction) to a managed scene card or a Chapter group. Pending copies/deletes and trains never count.
 */
export function resolvedThreadIds(snapshot: Pick<PlanningCanvasSnapshot, 'nodes' | 'edges'>): Set<string> {
	const byId = new Map(snapshot.nodes.map(node => [node.id, node]));
	const resolution = (node: PlanningCanvasObject | undefined) => {
		const marker = node?.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		return marker?.kind === 'thread-event' && marker.role === 'resolution' ? marker.threadId : null;
	};
	const anchor = (node: PlanningCanvasObject | undefined) => !!node && (!!sceneCardPath(node)
		|| node.type === 'group' && readSagaCanvasMetadata(node.data)?.kind === 'chapter-group');
	const resolved = new Set<string>();
	for (const edge of snapshot.edges) {
		const from = byId.get(String(edge.data.fromNode)), to = byId.get(String(edge.data.toNode));
		const id = resolution(from) && anchor(to) ? resolution(from) : resolution(to) && anchor(from) ? resolution(to) : null;
		if (id) resolved.add(id);
	}
	return resolved;
}
