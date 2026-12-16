import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { planningDisplayName } from '../canvas/planning-card';
import type { PromiseRelationship } from './planning-graph';
import { manuscriptName, promiseStatus, type PromiseStatus } from '../../statistics/project-statistics';

/** A Canvas object a tracked Promise points at; `path` is set for a scene card. */
export interface PromiseRef { nodeId: string; name: string; tooltip: string; path: string | null }

/** One Promise card as the Plot panel and Project statistics show it, derived from its `PlanningGraph` relationship. */
export interface PromiseRow extends PromiseRef {
	promiseId: string;
	cardId: string;
	title: string;
	status: PromiseStatus;
	payoffIds: readonly string[];
	issues: readonly string[];
	/** What makes the relationship need attention; empty for a resolved or plainly unresolved Promise. */
	problems: readonly string[];
	introductions: readonly PromiseRef[];
	payoffs: readonly PromiseRef[];
	payoffScenes: readonly PromiseRef[];
}

/** A Promise or Payoff card the graph cannot track: no Promise reaches the Payoff, or its Saga metadata is unreadable. */
export interface PromiseCardProblem extends PromiseRef { problem: string }

export interface PromiseTracking { promises: readonly PromiseRow[]; problems: readonly PromiseCardProblem[] }

type Relation = Pick<PromiseRelationship, 'payoffIds' | 'issues'>;

const scenePathOrder = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });

/** The graph's issues in the Plot panel's words. */
export function promiseIssueLabels(relation: Pick<Relation, 'issues'>): string[] {
	return relation.issues.map(issue => issue === 'ambiguous' ? 'Ambiguous payoff path' : issue[0]!.toLocaleUpperCase() + issue.slice(1));
}

function promiseRef(node: PlanningCanvasObject): PromiseRef {
	const { label, tooltip } = planningDisplayName(node);
	return { nodeId: node.id, name: node.filePath ? manuscriptName(node.filePath) : label, tooltip, path: node.filePath ?? null };
}

/** Promise/Payoff text cards whose relationship the graph cannot report on its own. Counted beside Promises, never as one. */
export function promiseCardProblems(snapshot: PlanningCanvasSnapshot, relationships: readonly Pick<Relation, 'payoffIds'>[]): PromiseCardProblem[] {
	const claimed = new Set(relationships.flatMap(item => item.payoffIds));
	const problems: PromiseCardProblem[] = [];
	for (const node of snapshot.nodes) {
		if (node.type !== 'text') continue;
		const marker = readSagaCanvasMetadata(node.data);
		if (marker?.kind === 'planning-card' && marker.type === 'Payoff' && !claimed.has(node.id)) problems.push({ ...promiseRef(node), problem: 'No Promise path resolved' });
		else if (!marker && isMalformedPromiseCard(node)) problems.push({ ...promiseRef(node), problem: 'Malformed Saga metadata' });
	}
	return problems;
}

function isMalformedPromiseCard(node: PlanningCanvasObject): boolean {
	const raw = node.data.saga;
	if (!raw || typeof raw !== 'object') return false;
	const { kind, type } = raw as Record<string, unknown>;
	return kind === 'planning-card' && (type === 'Promise' || type === 'Payoff');
}

/**
 * Derives the tracked Promises from a Canvas snapshot and the graph's relationships for that same snapshot. Display
 * names, status and locations are computed here, never stored; the Canvas and its edges stay authoritative. Promises
 * run in manuscript order of their first introducing scene, with unplaced ones last.
 */
export function promiseTracking(snapshot: PlanningCanvasSnapshot, relationships: readonly PromiseRelationship[]): PromiseTracking {
	const nodes = new Map(snapshot.nodes.map(node => [node.id, node] as const));
	const refs = (ids: readonly string[]) => ids.flatMap(id => { const node = nodes.get(id); return node ? [promiseRef(node)] : []; });
	const scenes = (ids: readonly string[]) => refs(ids).sort((left, right) => scenePathOrder(left.path ?? '', right.path ?? ''));
	const promises = relationships.flatMap((relation): PromiseRow[] => {
		const node = nodes.get(relation.promiseId);
		const marker = node ? readSagaCanvasMetadata(node.data) : null;
		if (!node || marker?.kind !== 'planning-card') return [];
		return [{ ...promiseRef(node), promiseId: relation.promiseId, cardId: marker.cardId, title: marker.title?.trim() ?? '',
			status: promiseStatus(relation), payoffIds: relation.payoffIds, issues: relation.issues,
			problems: promiseIssueLabels({ issues: relation.issues.filter(issue => issue !== 'unresolved') }),
			introductions: scenes(relation.introducingSceneIds), payoffs: refs(relation.payoffIds), payoffScenes: scenes(relation.payoffSceneIds) }];
	}).sort((left, right) => {
		const first = left.introductions[0]?.path, second = right.introductions[0]?.path;
		if (first && second) return scenePathOrder(first, second) || left.name.localeCompare(right.name);
		return first ? -1 : second ? 1 : left.name.localeCompare(right.name);
	});
	return { promises, problems: promiseCardProblems(snapshot, relationships) };
}
