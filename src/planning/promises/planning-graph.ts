import { beatCardState } from '../planning-model';
import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { isThreadCanvasData } from '../storylines/planning-threads';
import { promiseStatus } from '../../statistics/project-statistics';

type Kind = 'scene' | 'promise' | 'payoff' | 'idea' | 'boundary' | 'conflict';
export interface PromiseRelationship {
	promiseId: string;
	payoffIds: readonly string[];
	introducingSceneIds: readonly string[];
	payoffSceneIds: readonly string[];
	issues: readonly ('unresolved' | 'ambiguous' | 'cycle' | 'broken endpoint')[];
}

/**
 * Native directed edges are truth. Geometry, selection and text edits do not invalidate relationships.
 * Thread cards (any Thread `saga.kind`) are boundaries, never intermediates, so a Thread train cannot
 * resolve, fork or cycle a Promise.
 */
export class PlanningGraph {
	private scope = '';
	private nodes = new Map<string, Kind>();
	private edges = new Map<string, readonly [string, string]>();
	private outgoing = new Map<string, Set<string>>();
	private incoming = new Map<string, Set<string>>();
	private relationships = new Map<string, PromiseRelationship>();
	private revision = 0;
	get computationCount(): number { return this.revision; }
	all(): readonly PromiseRelationship[] { return [...this.relationships.values()]; }
	forScene(id: string): readonly PromiseRelationship[] {
		return this.all().filter(item => item.introducingSceneIds.includes(id) || item.payoffSceneIds.includes(id));
	}
	/** Ordinary Ideas and recognized beat cards can extend this creation path. Tracking still traverses all graph text cards. */
	payoffContinuations(continuationCards: ReadonlySet<string>): Map<string, string[]> {
		const result = new Map<string, string[]>(), blocked = new Set<string>();
		// An endpoint shared with an already resolved or invalid Promise cannot safely acquire a Payoff.
		const pending = this.all().filter(item => promiseStatus(item) !== 'unresolved').map(item => item.promiseId);
		while (pending.length) {
			const id = pending.pop()!;
			if (blocked.has(id) || this.nodes.get(id) === 'scene' || this.nodes.get(id) === 'boundary') continue;
			blocked.add(id);
			for (const next of this.outgoing.get(id) ?? []) pending.push(next);
		}
		for (const { promiseId } of this.relationships.values()) {
			if (blocked.has(promiseId)) continue;
			const endpoints: string[] = [], visited = new Set<string>(), chain = [promiseId];
			while (chain.length) {
				const id = chain.pop()!;
				if (visited.has(id) || blocked.has(id)) continue;
				visited.add(id);
				let terminal = true;
				for (const next of this.outgoing.get(id) ?? []) {
					const kind = this.nodes.get(next);
					if (kind === 'boundary' || kind === 'scene') continue;
					terminal = false;
					if (continuationCards.has(next)) chain.push(next);
				}
				if (terminal) endpoints.push(id);
			}
			if (endpoints.length) result.set(promiseId, endpoints);
		}
		return result;
	}
	update(snapshot: PlanningCanvasSnapshot): void {
		const scope = `${snapshot.projectId}\0${snapshot.canvasPath}`;
		if (scope !== this.scope) {
			this.scope = scope; this.nodes.clear(); this.edges.clear(); this.outgoing.clear(); this.incoming.clear(); this.relationships.clear();
		}
		const nodes = new Map<string, Kind>(snapshot.nodes.map(node => {
			const marker = readSagaCanvasMetadata(node.data);
			const kind: Kind = node.type === 'file' && marker?.kind === 'scene' ? 'scene'
				: node.type !== 'text' || isThreadCanvasData(node.data) ? 'boundary'
				: beatCardState(node.data, null)?.status === 'unresolved' ? 'conflict'
				: marker?.kind === 'planning-card' && marker.type === 'Promise' ? 'promise'
				: marker?.kind === 'planning-card' && marker.type === 'Payoff' ? 'payoff' : 'idea';
			return [node.id, kind];
		}));
		const edges = new Map<string, readonly [string, string]>(snapshot.edges.map(edge => [edge.id,
			[typeof edge.data.fromNode === 'string' ? edge.data.fromNode : `missing:${edge.id}:from`,
				typeof edge.data.toNode === 'string' ? edge.data.toNode : `missing:${edge.id}:to`]]));
		const seeds = new Set<string>();
		for (const id of new Set([...nodes.keys(), ...this.nodes.keys()])) if (nodes.get(id) !== this.nodes.get(id)) seeds.add(id);
		const changedEdges = [...new Set([...edges.keys(), ...this.edges.keys()])].filter(id => {
			const a = edges.get(id), b = this.edges.get(id); return a?.[0] !== b?.[0] || a?.[1] !== b?.[1];
		});
		for (const id of changedEdges) for (const endpoint of [...(edges.get(id) ?? []), ...(this.edges.get(id) ?? [])]) seeds.add(endpoint);
		if (!seeds.size) return;
		const affected = this.component(seeds);
		this.nodes = nodes;
		// Only touched adjacency buckets are rebuilt; parallel edges retain their connection.
		const touched = new Set<string>();
		for (const id of changedEdges) {
			for (const endpoint of [...(edges.get(id) ?? []), ...(this.edges.get(id) ?? [])]) touched.add(endpoint);
			const next = edges.get(id); if (next) this.edges.set(id, next); else this.edges.delete(id);
		}
		for (const id of touched) { this.outgoing.delete(id); this.incoming.delete(id); }
		for (const [from, to] of this.edges.values()) {
			if (touched.has(from)) { if (!this.outgoing.has(from)) this.outgoing.set(from, new Set()); this.outgoing.get(from)!.add(to); }
			if (touched.has(to)) { if (!this.incoming.has(to)) this.incoming.set(to, new Set()); this.incoming.get(to)!.add(from); }
		}
		for (const id of this.component(seeds)) affected.add(id);
		for (const id of affected) this.relationships.delete(id);
		for (const id of affected) if (this.nodes.get(id) === 'promise') {
			this.revision++;
			const forward = this.walk(id, this.outgoing), backward = this.walk(id, this.incoming);
			const payoffIds = [...forward.visited].filter(node => this.nodes.get(node) === 'payoff').sort();
			const payoffScenes = new Set<string>();
			for (const payoff of payoffIds) {
				for (const scene of this.walk(payoff, this.outgoing).scenes) payoffScenes.add(scene);
			}
			const issues: PromiseRelationship['issues'][number][] = [];
			if (!payoffIds.length) issues.push('unresolved');
			if (payoffIds.length > 1) issues.push('ambiguous');
			if (forward.cycle || backward.cycle) issues.push('cycle');
			if (forward.broken || backward.broken) issues.push('broken endpoint');
			this.relationships.set(id, { promiseId: id, payoffIds, introducingSceneIds: [...backward.scenes].sort(),
				payoffSceneIds: [...payoffScenes].sort(), issues });
		}
	}
	private component(seeds: Set<string>): Set<string> {
		const visited = new Set(seeds), pending = [...seeds];
		while (pending.length) {
			const id = pending.pop()!;
			for (const next of [...(this.outgoing.get(id) ?? []), ...(this.incoming.get(id) ?? [])])
				if (!visited.has(next)) { visited.add(next); pending.push(next); }
		}
		return visited;
	}
	private walk(start: string, adjacency: Map<string, Set<string>>):
		{ visited: Set<string>; scenes: Set<string>; cycle: boolean; broken: boolean } {
		const visited = new Set<string>(), active = new Set<string>(), scenes = new Set<string>();
		let cycle = false, broken = false;
		const stack: { id: string; exit: boolean }[] = [{ id: start, exit: false }];
		while (stack.length) {
			const { id, exit } = stack.pop()!;
			if (exit) { active.delete(id); continue; }
			if (active.has(id)) { cycle = true; continue; }
			if (visited.has(id)) continue;
			visited.add(id);
			const kind = this.nodes.get(id);
			if (!kind) { broken = true; continue; }
			if (kind === 'scene') { scenes.add(id); continue; }
			if (kind === 'boundary' || kind === 'conflict') continue;
			active.add(id); stack.push({ id, exit: true });
			for (const next of adjacency.get(id) ?? []) stack.push({ id: next, exit: false });
		}
		return { visited, scenes, cycle, broken };
	}
}
