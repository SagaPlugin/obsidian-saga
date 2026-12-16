import { planningDisplayName } from '../canvas/planning-card';
import type { PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { sceneCardPath } from '../storylines/planning-thread-projection';
import { beatText, chapterFolder, plotPoint } from '../planning-model';
import { LEGACY_PLOT_POINT_STRUCTURE, type StoryStructureId, type StoryCatalogueResolver, type StoryStructureDefinition } from './planning-plot-structures';

/** Only the outgoing framework (including pre-selection legacy Eight-point cards) can be removed. */
export function structureSwitchImpact(snapshot: PlanningCanvasSnapshot, previous: StoryStructureId | null, next: StoryStructureId, manuscriptRoot: string,
	resolve?: StoryCatalogueResolver, revision?: StoryStructureDefinition) {
	const remaining = revision && new Set(revision.points.map(b => b.subtype));
	const cards = snapshot.nodes.flatMap(node => {
		const beat = plotPoint(node, resolve);
		if (!beat || beat.storedOnly || beat.structure !== (previous ?? LEGACY_PLOT_POINT_STRUCTURE)) return [];
		return (remaining ? !remaining.has(beat.subtype) : beat.structure !== next) ? [{ node, beat }] : [];
	});
	const ids = new Set(cards.map(({ node }) => node.id));
	const nodes = new Map(snapshot.nodes.map(node => [node.id, node]));
	const edges = snapshot.edges.filter(({ data }) => ids.has(String(data.fromNode)) || ids.has(String(data.toNode)));
	const assignments = new Set<string>();
	for (const { data } of edges) {
		if (!ids.has(String(data.fromNode))) continue;
		const target = nodes.get(String(data.toNode));
		if (target && (sceneCardPath(target) || chapterFolder(target, manuscriptRoot)))
			assignments.add(JSON.stringify([data.fromNode, data.toNode]));
	}
	const synopses = cards.map(({ node, beat }) => beatText(typeof node.data.text === 'string' ? node.data.text : '', beat.label).synopsis);
	const authored = synopses.filter(synopsis => synopsis.trim()).length;
	const ambiguous = new Set(cards.map(({ beat }) => beat.subtype)).size !== cards.length;
	// Compare author text, markers, geometry and incident edges again before a destructive native mutation.
	const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id);
	const signature = JSON.stringify([previous, cards.map(({ node }) => node).sort(byId).map(node => [node.id, node.data]),
		[...edges].sort(byId).map(edge => [edge.id, edge.data]), [...assignments].sort()], (_key, value: unknown): unknown => {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
		return Object.fromEntries(Object.entries(value).sort(([a], [b]) => a.localeCompare(b)));
	});
	const endpointName = (id: unknown) => {
		const node = typeof id === 'string' && nodes.get(id);
		return node ? planningDisplayName(node).label : 'Missing endpoint';
	};
	const connections = edges.map(({ data }) => `${endpointName(data.fromNode)} → ${endpointName(data.toNode)}`);
	return { cards, authored, synopses, connections, edgeCount: edges.length, assignments: assignments.size, ambiguous, signature };
}
