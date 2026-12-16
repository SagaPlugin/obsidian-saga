import { plotPoint } from '../planning-model';
import type { PlanningCanvasObject, PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { readSagaCanvasMetadata } from '../canvas/planning-canvas-adapter';
import { planningDisplayName } from '../canvas/planning-card';
import type { PlanningGraph } from './planning-graph';

export interface PayoffCard {
	nodeId: string;
	cardId: string | null;
	label: string;
	tooltip: string;
}
export interface PayoffChoice extends PayoffCard { endpoints: PayoffCard[] }
export interface PayoffSelection { promise: PayoffChoice; endpoint: PayoffCard }

/** Keep native node identity even for unmarked Ideas, which have no Saga card ID. */
export function payoffChoices(snapshot: PlanningCanvasSnapshot, graph: PlanningGraph): PayoffChoice[] {
	const ideas = new Set<string>();
	let hasPromise = false;
	for (const node of snapshot.nodes) {
		if (node.type !== 'text') continue;
		const marker = readSagaCanvasMetadata(node.data);
		if (marker?.kind === 'planning-card' && marker.type === 'Promise') hasPromise = true;
		if (node.data.saga === undefined || marker?.kind === 'planning-card' && (!marker.type || marker.type === 'Idea' || !!plotPoint(node))) ideas.add(node.id);
	}
	graph.update(snapshot);
	if (!hasPromise) return [];
	const nodes = new Map<string, PlanningCanvasObject>(snapshot.nodes.map(node => [node.id, node]));
	const refs = new Map<string, PayoffCard>();
	const ref = (id: string): PayoffCard => {
		const previous = refs.get(id);
		if (previous) return previous;
		const node = nodes.get(id)!;
		const marker = readSagaCanvasMetadata(node.data);
		const card = { nodeId: node.id, cardId: marker?.kind === 'planning-card' ? marker.cardId : null, ...planningDisplayName(node) };
		refs.set(id, card);
		return card;
	};
	const byName = (a: PayoffCard, b: PayoffCard) => a.label.localeCompare(b.label) || a.nodeId.localeCompare(b.nodeId);
	return Array.from(graph.payoffContinuations(ideas), ([id, endpoints]) => ({
		...ref(id), endpoints: endpoints.map(ref).sort(byName),
	})).sort(byName);
}

export function currentPayoffEndpoint(choices: PayoffChoice[], selection: PayoffSelection): string {
	const same = (a: PayoffCard, b: PayoffCard) => a.nodeId === b.nodeId && a.cardId === b.cardId;
	const promise = choices.find(candidate => same(candidate, selection.promise));
	if (!promise || !promise.endpoints.some(end => same(end, selection.endpoint))
		|| selection.promise.endpoints.length === 1 && promise.endpoints.length !== 1)
		throw new Error('The Promise or its continuation changed. Reopen Add payoff to choose again.');
	return selection.endpoint.nodeId;
}
