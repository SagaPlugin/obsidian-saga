import { beatCardState } from '../planning-model';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot, type SagaCanvasMetadata } from './planning-canvas-adapter';
import { creationColorForMetadata, semanticIdeaTrainEdgeIds, semanticRelationshipColor } from './planning-colors';
import type { PlanningBox } from './planning-layout';
import { DEFAULT_SIDES, type ConnectionSides } from './layout/connections';
import { isThreadCanvasData } from '../storylines/planning-threads';

const semanticEndpoint = (object: PlanningCanvasObject) => ({ type: object.type, marker: readSagaCanvasMetadata(object.data),
	thread: isThreadCanvasData(object.data), unresolvedBeat: beatCardState(object.data, null)?.status === 'unresolved' });

/** The default colour a new native edge between two existing objects gets, as the live adapter assigns it. */
export function semanticEdgeColor(from: PlanningCanvasObject, to: PlanningCanvasObject): string | undefined {
	return semanticRelationshipColor(semanticEndpoint(from), semanticEndpoint(to));
}

/**
 * Serialized native objects for one manuscript-menu insertion, identical on disk and in a live Canvas. `sides` are the
 * planned sides of from → card and card → to, in that order; a missing entry keeps native right → left.
 */
export function connectedTextAddition(snapshot: PlanningCanvasSnapshot, text: string, box: PlanningBox, marker: SagaCanvasMetadata,
	from: PlanningCanvasObject, to?: PlanningCanvasObject, sides: readonly ConnectionSides[] = []) {
	const cardColor = creationColorForMetadata(marker);
	const taken = new Set([...snapshot.nodes, ...snapshot.edges].map(item => item.id));
	const fresh = () => {
		let id: string;
		do { id = crypto.randomUUID().replace(/-/gu, '').slice(0, 16); } while (taken.has(id));
		taken.add(id);
		return id;
	};
	const node = { id: fresh(), type: 'text', text, ...box, saga: marker, ...(cardColor ? { color: cardColor } : {}) };
	const card = { type: node.type, marker };
	const endpoint = (object: PlanningCanvasObject) => ({ type: object.type, marker: readSagaCanvasMetadata(object.data),
		unresolvedBeat: beatCardState(object.data, null)?.status === 'unresolved' });
	const edge = (fromNode: string, toNode: string, { fromSide, toSide }: ConnectionSides, color?: string) => ({
		id: fresh(), fromNode, fromSide, fromEnd: 'none', toNode, toSide, toEnd: 'arrow', ...(color ? { color } : {}),
	});
	const edges = [edge(from.id, node.id, sides[0] ?? DEFAULT_SIDES, semanticRelationshipColor(endpoint(from), card))];
	if (to) edges.push(edge(node.id, to.id, sides[1] ?? DEFAULT_SIDES, semanticRelationshipColor(card, endpoint(to))));
	const trainEdgeIds = new Set<string>();
	const fromMarker = readSagaCanvasMetadata(from.data);
	if (to && !(fromMarker?.kind === 'planning-card' && fromMarker.type === 'Promise')) {
		const semanticNodes = snapshot.nodes.map(item => ({ id: item.id, ...endpoint(item), thread: isThreadCanvasData(item.data) }));
		const semanticEdges = snapshot.edges.flatMap(item => {
			const { fromNode, toNode } = item.data;
			return typeof fromNode === 'string' && typeof toNode === 'string' ? [{ id: item.id, fromNode, toNode }] : [];
		});
		const train = semanticIdeaTrainEdgeIds([...semanticNodes, { id: node.id, ...card }], [...semanticEdges, ...edges], [node.id]);
		for (const item of snapshot.edges) if (train.has(item.id) && item.data.color === undefined) trainEdgeIds.add(item.id);
	}
	return { nodes: [node] as const, edges, trainEdgeIds };
}
export type ConnectedTextAddition = ReturnType<typeof connectedTextAddition>;
