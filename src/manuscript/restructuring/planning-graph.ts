import { PLANNING_COLORS } from '../../planning/canvas/planning-colors';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../../planning/canvas/planning-canvas-adapter';
import { type PlanningGeometryChange } from '../../planning/canvas/planning-layout';
import { SCENE_CARD_SIZE, scenePlotPoints } from '../../planning/planning-model';
import { CHAPTER_FIELD_KEYS, CHAPTER_PLANNING_FIELDS, normalizeChapterTone, readChapterFields, type ChapterField, type ChapterMarker } from '../../planning/chapters/chapter-fields';
import { chapterFolderTitle, chapterSyncStep, newScenePlacement, refreshedEdgeSides, type EdgeSidesChange } from '../../planning/scenes/planning-chapter-sync';
import type { StoryCatalogueResolver } from '../../planning/structure/planning-plot-structures';
import { manuscriptTitle, type ManuscriptImpacts } from './impact';
import type { ManuscriptTopology } from './topology';

/** Native Canvas text fields are author data of any shape; only strings are shown. */
const caption = (value: unknown, fallback: string) => typeof value === 'string' && value.trim() ? value : fallback;

interface GraphContext {
	root: string; topology: ManuscriptTopology;
	/** Verified scene identities by original path and the continuation's final path. */
	identities: ReadonlyMap<string, string>; splitScene: string | null;
	hasChildFolder: (path: string) => boolean;
	allocate: (key: string) => string;
	resolveStory?: StoryCatalogueResolver;
}

/**
 * The surviving Chapter's changed planning fields. Texts join in manuscript order, distinct ones only. The merged
 * Chapter ends where the last one did, so the last ending type given stays. Different tones are the author's choice.
 */
function mergeChapterFields(chapters: readonly (readonly [string, PlanningCanvasObject])[], survivor: ChapterMarker, finalPath: string,
	review: ManuscriptImpacts): Partial<Record<ChapterField, string>> {
	const sources = chapters.map(([path, node]) => {
		const marker = readSagaCanvasMetadata(node.data) as ChapterMarker;
		const invalid = CHAPTER_FIELD_KEYS.find(key => marker[key] !== undefined && typeof marker[key] !== 'string');
		if (invalid) throw new Error('Correct the invalid Chapter ' + invalid + ' on the Planning Canvas before merging ' + manuscriptTitle(path) + '.');
		return readChapterFields(marker);
	});
	const merged = { ...readChapterFields(survivor) };
	for (const key of ['summary', ...CHAPTER_PLANNING_FIELDS.map(field => field.key)] as const)
		merged[key] = [...new Set(sources.map(source => source[key]).filter(Boolean))].join('\n\n');
	merged.endingType = sources.map(source => source.endingType).filter(Boolean).at(-1) ?? '';
	const tones = new Map(sources.flatMap(source => source.tone ? [[normalizeChapterTone(source.tone).toLocaleLowerCase(), source.tone] as const] : []));
	merged.tone = tones.size < 2 ? [...tones.values()][0] ?? '' : review.choose({ group: 'Chapter planning', key: 'chapter-tone/' + survivor.chapterId, subject: 'Emotional tone',
		consequence: 'Choose the tone of “' + manuscriptTitle(finalPath) + '”.', options: [...[...tones.values()].map(tone => ({ value: tone, label: tone })), { value: '', label: 'Unset' }] });
	const before = readChapterFields(survivor);
	// Choosing Unset stores empty text, which reads as unset.
	return Object.fromEntries(CHAPTER_FIELD_KEYS.filter(key => merged[key] !== before[key]).map(key => [key, merged[key]]));
}

/** Project the native objects themselves. Node identity, user metadata and edge styling
 * survive contraction. Layout and inherited beat membership use the same functions as scene sync.
 */
export function restructurePlanningGraph(before: PlanningCanvasSnapshot, context: GraphContext, review: ManuscriptImpacts): PlanningCanvasSnapshot {
	const { topology, root, identities } = context;
	const nodes = new Map(before.nodes.map(n => [n.id, n]));
	const objects = new Set([...before.nodes, ...before.edges].map(n => n.id));
	if (objects.size !== before.nodes.length + before.edges.length) throw new Error('Resolve duplicate Planning object IDs.');
	const scenes = new Map<string, PlanningCanvasObject>(), chapters = new Map<string, PlanningCanvasObject>();
	const replace = new Map<string, string>(), ids = new Map<string, string>();
	const activeScenes = new Set<string>();
	const unique = (key: string) => {
		const id = context.allocate(key);
		if (!id || objects.has(id)) throw new Error('New Planning object identity is occupied.');
		objects.add(id);
		return id;
	};
	for (const node of before.nodes) {
		const marker = readSagaCanvasMetadata(node.data);
		if (node.data.saga && !marker) throw new Error('Resolve the unsupported Planning marker on ' + node.id);
		if (marker?.kind === 'scene') {
			const path = node.filePath;
			if (!path || node.type !== 'file' || marker.pendingCopyOf || marker.pendingDelete || scenes.has(path)
				|| node.linkedFilePath && node.linkedFilePath !== path || identities.has(path) && marker.sceneId !== identities.get(path))
				throw new Error('Reconcile the Planning scene at ' + (path ?? node.id));
			scenes.set(path, node);
		} else if (marker?.kind === 'chapter-group' && marker.folderPath) {
			if (node.type !== 'group' || chapters.has(marker.folderPath)) throw new Error('Resolve duplicate or invalid Planning Chapters at ' + marker.folderPath);
			chapters.set(marker.folderPath, node);
		}
	}
	for (const [from, to] of topology.absorbed) {
		const source = scenes.get(from) ?? chapters.get(from), target = scenes.get(to) ?? chapters.get(to);
		if (!source) continue;
		if (!target) throw new Error('Reconcile the missing destination Planning card for ' + to);
		replace.set(source.id, target.id);
		if (scenes.has(from)) {
			const a = identities.get(from), b = identities.get(to);
			if (!a || !b) throw new Error('Verify both scene IDs before transferring Planning connections.');
			ids.set(a, b);
		} else {
			// A retired Chapter can contain independently authored material. Disclose exactly which objects stay in place.
			const box = source.data;
			const children = before.nodes.filter(item => item !== source && ['x', 'y', 'width', 'height'].every(key => typeof item.data[key] === 'number' && typeof box[key] === 'number')
				&& Number(item.data.x) >= Number(box.x) && Number(item.data.y) >= Number(box.y)
				&& Number(item.data.x) + Number(item.data.width) <= Number(box.x) + Number(box.width)
				&& Number(item.data.y) + Number(item.data.height) <= Number(box.y) + Number(box.height)
				&& readSagaCanvasMetadata(item.data)?.kind !== 'scene');
			if (children.length) review.add({ group: 'Planning Canvas', key: 'group/' + source.id, subject: manuscriptTitle(from),
				consequence: 'Retire this group. Its independent cards stay on the Canvas: ' + children.map(n => caption(n.data.label, caption(n.data.text, n.filePath ?? n.id))).join(', ') });
		}
		nodes.delete(source.id);
	}
	for (const [path, node] of scenes) {
		if (context.splitScene !== path) continue;
		const connections = before.edges.filter(edge => edge.data.fromNode === node.id || edge.data.toNode === node.id);
		if (connections.length) review.add({ group: 'Planning Canvas', key: 'split/' + node.id, subject: manuscriptTitle(path), consequence:
			'The following connections stay with the original scene: ' + connections.map(edge => {
				const peer = nodes.get(String(edge.data.fromNode === node.id ? edge.data.toNode : edge.data.fromNode));
				return peer ? caption(peer.data.label, caption(peer.data.text, peer.filePath ?? edge.id)) : edge.id;
			}).join(', ') });
	}
	for (const [id, node] of nodes) {
		const marker = readSagaCanvasMetadata(node.data);
		if (node.filePath) {
			const file = topology.activePath(node.filePath);
			if (file !== node.filePath) {
				nodes.set(id, { ...node, filePath: file, linkedFilePath: file, data: { ...node.data, file } });
				if (marker?.kind === 'scene') activeScenes.add(file);
			}
		}
		if (marker?.kind === 'planning-card' && marker.plotPointPrimaryScene && ids.has(marker.plotPointPrimaryScene)) {
			nodes.set(id, { ...node, data: { ...node.data, saga: { ...marker, plotPointPrimaryScene: ids.get(marker.plotPointPrimaryScene) } } });
			review.add({ group: 'Planning Canvas', key: 'primary/' + id, subject: caption(node.data.text, id), consequence: 'The surviving scene becomes the primary scene.' });
		}
		if (marker?.kind === 'chapter-group' && marker.folderPath) {
			const folderPath = topology.activePath(marker.folderPath);
			const contributors = [...chapters].filter(([p]) => (topology.absorbed.get(p) ?? p) === marker.folderPath)
				.sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }));
			const merged = contributors.length > 1 ? mergeChapterFields(contributors, marker, folderPath, review) : {};
			if (folderPath !== marker.folderPath || Object.keys(merged).length)
				nodes.set(id, { ...node, data: { ...node.data, saga: { ...marker, ...merged, folderPath } } });
		}
		// An Act group is never a Chapter: it is neither merged nor retired, and only follows its folder.
		if (marker?.kind === 'act-group' && marker.folderPath) {
			const folderPath = topology.activePath(marker.folderPath);
			if (folderPath !== marker.folderPath) nodes.set(id, { ...node, data: { ...node.data, saga: { ...marker, folderPath } } });
		}
	}
	const edges: PlanningCanvasObject[] = [];
	// Connections moved to a surviving card; they take new sides once the projection is laid out (CL-10).
	const retargeted = new Set<string>();
	for (const edge of before.edges) {
		const a = edge.data.fromNode, b = edge.data.toNode;
		if (typeof a !== 'string' || typeof b !== 'string' || !objects.has(a) || !objects.has(b)) throw new Error('Resolve the Planning edge ' + edge.id);
		const fromNode = replace.get(a) ?? a, toNode = replace.get(b) ?? b;
		if (!nodes.has(fromNode) || !nodes.has(toNode)) throw new Error('Missing endpoint for Planning edge ' + edge.id);
		if (a !== b && fromNode === toNode) {
			review.add({ group: 'Planning Canvas', key: 'edge/' + edge.id, subject: caption(edge.data.label, edge.id),
				consequence: 'This connection between the merged items would point back to the same item and will be removed.' });
		} else if (fromNode === a && toNode === b) edges.push(edge);
		else { edges.push({ ...edge, data: { ...edge.data, fromNode, toNode } }); retargeted.add(edge.id); }
	}
	const snapshot = (): PlanningCanvasSnapshot => ({ ...before, nodes: [...nodes.values()], edges });
	const geometry = (changes: readonly PlanningGeometryChange[]) => {
		for (const change of changes) {
			const n = nodes.get(change.id);
			if (!n) throw new Error('Planning geometry changed.');
			nodes.set(n.id, { ...n, data: { ...n.data, ...change.after } });
		}
	};
	const sides = (changes: readonly EdgeSidesChange[]) => {
		for (const { id, before: was, after } of changes) {
			const at = edges.findIndex(edge => edge.id === id), edge = edges[at];
			if (edge && edge.data.fromSide === was.fromSide && edge.data.toSide === was.toSide) edges[at] = { ...edge, data: { ...edge.data, ...after } };
		}
	};
	if (topology.continuation) {
		const path = topology.continuation, sceneId = identities.get(path);
		if (!sceneId) throw new Error('The Planning continuation is missing its scene ID.');
		const id = unique('scene-node'), placement = newScenePlacement(snapshot(), path, root);
		geometry(placement.changes);
		nodes.set(id, { id, type: 'file', filePath: path, data: { id, type: 'file', file: path, x: placement.x, y: placement.y, ...SCENE_CARD_SIZE, color: PLANNING_COLORS.scene, saga: { kind: 'scene', sceneId } } });
		activeScenes.add(path);
	}
	for (const path of activeScenes) {
		for (let iteration = 0; ; iteration++) {
			const step = chapterSyncStep(snapshot(), root, path, context.hasChildFolder);
			if (step.kind === 'none') break;
			if (step.kind === 'issue') throw new Error(step.message);
			if (iteration > 2) throw new Error('Could not establish an unambiguous Planning Chapter for ' + path);
			geometry(step.changes);
			if (step.kind === 'move') sides(step.sides);
			if (step.act) {
				const id = unique('act-node/' + step.act.folderPath);
				nodes.set(id, { id, type: 'group', data: { id, type: 'group', ...step.act.box, label: step.act.title,
					saga: { kind: 'act-group', actId: context.allocate('act-id/' + step.act.folderPath), folderPath: step.act.folderPath } } });
			}
			if (step.kind === 'create') {
				const id = unique('chapter-node/' + step.folderPath);
				nodes.set(id, { id, type: 'group', data: { id, type: 'group', ...step.box, color: PLANNING_COLORS.chapter, label: chapterFolderTitle(step.folderPath),
					saga: { kind: 'chapter-group', chapterId: context.allocate('chapter-id/' + step.folderPath), folderPath: step.folderPath } } });
			}
		}
	}
	sides(refreshedEdgeSides(snapshot(), retargeted));
	const final = snapshot();
	for (const [path, node] of scenes) {
		const endpoint = replace.get(node.id) ?? node.id, next = topology.activePath(path);
		const original = scenePlotPoints(before, node.id, path, root, context.resolveStory);
		const result = scenePlotPoints(final, endpoint, next, root, context.resolveStory);
		const lost = original.filter(p => !result.some(r => r.node.id === p.node.id));
		const gained = result.filter(p => !original.some(r => r.node.id === p.node.id));
		if (lost.length || gained.length) review.add({ group: 'Planning inheritance', key: 'inheritance/' + node.id, subject: manuscriptTitle(path),
			consequence: [lost.length ? 'Loses ' + lost.map(p => p.label).join(', ') : '', gained.length ? 'Gains ' + gained.map(p => p.label).join(', ') : ''].filter(Boolean).join('. ') });
	}
	return final;
}
