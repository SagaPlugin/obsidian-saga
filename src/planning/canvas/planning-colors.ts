import type { SagaCanvasMetadata } from './planning-canvas-adapter';
import { storedCustomBeat } from '../structure/custom-story-structures';
import { plotPointBeat } from '../structure/planning-plot-structures';

/** Native Canvas colors used only when Saga creates or classifies an object. */
export const PLANNING_COLORS = {
	chapter: '#5F78C8',
	scene: '#3F9875',
	promise: '#C08A38',
	payoff: '#C05E61',
	promisePayoffTrain: '#C0744D',
	idea: '#707782',
	/** Presentation only (Saga CSS class, Plot pills); never written to a native `color`. */
	thread: '#8A8F3C',
} as const;

/**
 * The Plot-point ramp: exactly the eight-beat palette, stretched evenly over structures with more or fewer
 * beats (`plotPointColor`), so every structure runs from the same first to the same last shade.
 */
export const PLOT_POINT_COLORS = [
	'#5968BA', '#685CBD', '#7955C1', '#8A50BB',
	'#9A50AC', '#A2549A', '#9C5B88', '#8E627E',
] as const;

/** Defaults applied only by the explicit Saga Type-change operation. */
export function typeChangeColor(type: string): string | undefined {
	if (type === 'Idea') return PLANNING_COLORS.idea;
	if (type === 'Promise') return PLANNING_COLORS.promise;
	if (type === 'Payoff') return PLANNING_COLORS.payoff;
	return undefined;
}

const hexChannels = (hex: string): number[] => [1, 3, 5].map(offset => parseInt(hex.slice(offset, offset + 2), 16));

/** Beat `index` of a structure with `count` beats; the eight-beat structures get the ramp's stops unchanged. */
export function plotPointColor(index: number, count: number = PLOT_POINT_COLORS.length): string | undefined {
	if (!Number.isInteger(index) || !Number.isInteger(count) || index < 0 || index >= count) return undefined;
	const stops = PLOT_POINT_COLORS.length;
	if (count === stops) return PLOT_POINT_COLORS[index];
	const position = count === 1 ? 0 : index / (count - 1) * (stops - 1);
	const lower = Math.floor(position), upper = Math.min(stops - 1, lower + 1), fraction = position - lower;
	const from = hexChannels(PLOT_POINT_COLORS[lower]!), to = hexChannels(PLOT_POINT_COLORS[upper]!);
	return `#${from.map((channel, i) => Math.round(channel + (to[i]! - channel) * fraction)
		.toString(16).padStart(2, '0')).join('').toUpperCase()}`;
}

/** The canonical color of a Plot-point card's beat, or undefined for any other card. */
export function plotPointMarkerColor(marker: SagaCanvasMetadata | null | undefined): string | undefined {
	if (marker?.kind !== 'planning-card' || marker.type !== 'Plot point') return undefined;
	const beat = plotPointBeat(marker.plotPointStructure, marker.plotPointSubtype) ?? storedCustomBeat(marker);
	return beat && plotPointColor(beat.index, beat.count);
}

export function creationColorForMetadata(marker: SagaCanvasMetadata): string | undefined {
	if (marker.kind === 'scene') return PLANNING_COLORS.scene;
	if (marker.kind === 'chapter-group') return PLANNING_COLORS.chapter;
	// Thread cards get their palette from a Saga class, so the native color stays the user's.
	if (marker.kind !== 'planning-card') return undefined;
	if (marker.type === 'Promise') return PLANNING_COLORS.promise;
	if (marker.type === 'Payoff') return PLANNING_COLORS.payoff;
	if (marker.type === 'Plot point') return plotPointMarkerColor(marker);
	return undefined;
}

/** `thread`: the node carries Thread metadata (valid or not); Thread cards are boundaries for Promise/Payoff/Idea logic. */
export type SemanticCanvasEndpoint = Readonly<{ type: string; marker: SagaCanvasMetadata | null; thread?: boolean; unresolvedBeat?: boolean }>;

export interface SemanticCanvasEdge {
	id: string;
	fromNode: string;
	toNode: string;
}

/**
 * Find Idea-to-Idea connectors that lie on a directed Promise-to-Payoff path.
 * The result is derived from the current Canvas snapshot, so it remains aligned
 * with the native directed edges without keeping another relationship index.
 */
export function semanticIdeaTrainEdgeIds(nodes: readonly (SemanticCanvasEndpoint & { id: string })[],
	edges: readonly SemanticCanvasEdge[], payoffIds?: readonly string[]): ReadonlySet<string> {
	const byId = new Map(nodes.map(node => [node.id, node]));
	const outgoing = new Map<string, string[]>(), incoming = new Map<string, string[]>();
	for (const edge of edges) {
		const next = outgoing.get(edge.fromNode) ?? [];
		next.push(edge.toNode); outgoing.set(edge.fromNode, next);
		const previous = incoming.get(edge.toNode) ?? [];
		previous.push(edge.fromNode); incoming.set(edge.toNode, previous);
	}
	const isCardType = (id: string, type: 'Promise' | 'Payoff'): boolean => {
		const node = byId.get(id);
		return node?.type === 'text' && node.marker?.kind === 'planning-card' && node.marker.type === type;
	};
	// Match PlanningGraph: all native text cards other than typed Promise/Payoff
	// nodes are traversable Idea nodes, including ordinary unmarked text cards.
	// Thread cards are boundaries: a train stops there and never colors through them.
	const isIdea = (id: string): boolean => {
		const node = byId.get(id);
		return node?.type === 'text' && !node.thread && !node.unresolvedBeat && !isCardType(id, 'Promise') && !isCardType(id, 'Payoff');
	};
	const reachableIdeas = (starts: readonly string[], adjacency: Map<string, string[]>): Set<string> => {
		const ideas = new Set<string>(), visited = new Set<string>(), pending = [...starts];
		while (pending.length) {
			const id = pending.pop()!;
			if (visited.has(id)) continue;
			visited.add(id);
			if (isIdea(id)) ideas.add(id);
			else if (!isCardType(id, 'Promise') && !isCardType(id, 'Payoff')) continue;
			for (const next of adjacency.get(id) ?? []) {
				if ((isIdea(next) || isCardType(next, 'Promise') || isCardType(next, 'Payoff')) && !visited.has(next)) pending.push(next);
			}
		}
		return ideas;
	};
	const fromPromise = reachableIdeas(nodes.filter(node => isCardType(node.id, 'Promise')).map(node => node.id), outgoing);
	const toPayoff = reachableIdeas(payoffIds ?? nodes.filter(node => isCardType(node.id, 'Payoff')).map(node => node.id), incoming);
	return new Set(edges.filter(edge => isIdea(edge.fromNode) && isIdea(edge.toNode)
		&& fromPromise.has(edge.fromNode) && toPayoff.has(edge.toNode)).map(edge => edge.id));
}

export function semanticRelationshipColor(from: SemanticCanvasEndpoint, to: SemanticCanvasEndpoint): string | undefined {
	// An edge touching a Thread card is an ordinary native connection with no Saga meaning.
	if (from.thread || to.thread || from.unresolvedBeat || to.unresolvedBeat) return undefined;
	const marker = from.marker;
	if (from.type === 'text' && marker?.kind === 'planning-card' && marker.type === 'Plot point'
		&& ((to.type === 'file' && to.marker?.kind === 'scene')
			|| (to.type === 'group' && to.marker?.kind === 'chapter-group'))) {
		const color = plotPointMarkerColor(marker);
		if (color) return color;
	}
	for (const endpoint of [from, to]) {
		const card = endpoint.type === 'text' && endpoint.marker?.kind === 'planning-card' ? endpoint.marker : null;
		if (card?.type === 'Promise') return PLANNING_COLORS.promise;
		if (card?.type === 'Payoff') return PLANNING_COLORS.payoff;
	}
	return undefined;
}

/** Preserve a native/user color; this helper is called only on Saga creation paths. */
export function withCreationColor<T extends Record<string, unknown>>(data: T, color?: string): T {
	return color && data.color === undefined ? { ...data, color } : data;
}
