import { stripBinderOrderPrefix } from '../binder/binder-items';
import { configuredPathContains, operationalParentPath } from '../core/projects';
import { planningBox as box, boxContains } from './canvas/planning-layout';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from './canvas/planning-canvas-adapter';
import { isCustomId, storedCustomBeat } from './structure/custom-story-structures';
import { LEGACY_PLOT_POINT_STRUCTURE, plotPointBeat, storyStructureDefinition, type PlotPointBeat, type StoryCatalogueResolver, type StoryStructureId } from './structure/planning-plot-structures';

/** The Eight-point plot beats (the only structure before project-selected structures existed). */
export const PLOT_POINTS: readonly PlotPointBeat[] = storyStructureDefinition(LEGACY_PLOT_POINT_STRUCTURE).points;

/** The canonical beat a native text card carries, from any known story structure. */
export function plotPoint(node: PlanningCanvasObject, resolve?: StoryCatalogueResolver): PlotPointBeat | undefined {
	if (node.type !== 'text') return undefined;
	const state = beatCardState(node.data, null, resolve);
	return state && state.status !== 'unresolved' ? state.beat : undefined;
}

export type BeatCardState =
	| { status: 'active' | 'inactive'; beat: PlotPointBeat }
	| { status: 'unresolved' };

/** Keep even a malformed beat identifiable as a conflict, without accepting its metadata for writes. */
export function beatCardState(data: Readonly<Record<string, unknown>>, active: StoryStructureId | null, resolve?: StoryCatalogueResolver): BeatCardState | null {
	const raw = data.saga;
	if (!raw || typeof raw !== 'object') return null;
	const claimsBeat = 'type' in raw && raw.type === 'Plot point';
	if (!claimsBeat) {
		const hasBeatIdentity = 'kind' in raw && raw.kind === 'planning-card'
			&& ('plotPointSubtype' in raw && !!raw.plotPointSubtype || 'plotPointStructure' in raw && !!raw.plotPointStructure);
		return hasBeatIdentity ? { status: 'unresolved' } : null;
	}
	const marker = readSagaCanvasMetadata(data);
	if (marker?.kind !== 'planning-card') return { status: 'unresolved' };
	const stored = isCustomId(marker.plotPointStructure) ? storedCustomBeat(marker) : undefined;
	if (isCustomId(marker.plotPointStructure) && !stored) return { status: 'unresolved' };
	const beat = plotPointBeat(marker.plotPointStructure, marker.plotPointSubtype, resolve) ?? stored;
	return beat ? { status: !beat.storedOnly && beat.structure === active ? 'active' : 'inactive', beat } : { status: 'unresolved' };
}

export function beatAssignmentLabel(beat: PlotPointBeat, active: StoryStructureId | null): string {
	return !beat.storedOnly && beat.structure === active ? beat.label : `${beat.label} · Inactive (${beat.structureName ?? storyStructureDefinition(beat.structure).name})`;
}

/** Keep the exact native name line and line ending, including author whitespace. */
export function beatText(text: string, label: string): { nameLine: string | null; separator: string; synopsis: string } {
	const first = /^([^\r\n]*)(\r\n|\r|\n)?/u.exec(text)!;
	return first[1]!.trim() === label
		? { nameLine: first[1]!, separator: first[2] ?? '', synopsis: text.slice(first[0].length) }
		: { nameLine: null, separator: '', synopsis: text };
}

export function withBeatSynopsis(text: string, label: string, synopsis: string): string {
	const { nameLine, separator } = beatText(text, label);
	return nameLine === null ? synopsis : nameLine + (separator || (synopsis ? '\n' : '')) + synopsis;
}

/** Catalogue identity still claimed by an unresolved native beat marker. */
export function unresolvedBeatClaim(node: PlanningCanvasObject, resolve?: StoryCatalogueResolver): PlotPointBeat | undefined {
	const raw = node.data.saga as Readonly<Record<string, unknown>> | undefined;
	return typeof raw?.plotPointSubtype === 'string' && (raw.plotPointStructure === undefined || typeof raw.plotPointStructure === 'string')
		? plotPointBeat(raw.plotPointStructure, raw.plotPointSubtype, resolve) : undefined;
}

/** Beats of `structure` that have no canonical card on the Canvas yet, in canonical order. */
export function missingPlotPoints(snapshot: PlanningCanvasSnapshot,
	structure: StoryStructureId = LEGACY_PLOT_POINT_STRUCTURE, resolve?: StoryCatalogueResolver): readonly PlotPointBeat[] {
	const present = new Set<string>();
	for (const node of snapshot.nodes) {
		if (node.type !== 'text') continue;
		const state = beatCardState(node.data, structure, resolve);
		if (state?.status === 'active') present.add(state.beat.subtype);
		if (state?.status !== 'unresolved') continue;
		// An invalid card ID can still claim a known beat. A second card would make recovery ambiguous.
		const claimed = unresolvedBeatClaim(node, resolve);
		if (claimed?.structure === structure) throw new Error(`Resolve the conflicting ${claimed.label} card (${node.id}) before adding missing plot points.`);
	}
	return storyStructureDefinition(structure, resolve).points.filter(item => !present.has(item.subtype));
}

/** Canonical Plot-point cards that belong to any structure other than `structure`. */
export function otherStructurePlotPoints(snapshot: PlanningCanvasSnapshot, structure: StoryStructureId | null):
	readonly { node: PlanningCanvasObject; beat: PlotPointBeat }[] {
	return snapshot.nodes.flatMap(node => {
		const beat = plotPoint(node);
		return beat && beat.structure !== structure ? [{ node, beat }] : [];
	});
}

/** Only direct edges in the canonical Plot point → target direction carry assignments. */
export function connectedPlotPoints(snapshot: PlanningCanvasSnapshot, targetId: string, resolve?: StoryCatalogueResolver): readonly { node: PlanningCanvasObject; label: string; beat: PlotPointBeat }[] {
	const byId = new Map(snapshot.nodes.map(node => [node.id, node]));
	const seen = new Set<string>();
	const result: { node: PlanningCanvasObject; label: string; beat: PlotPointBeat }[] = [];
	for (const edge of snapshot.edges) {
		if (edge.data.toNode !== targetId || typeof edge.data.fromNode !== 'string') continue;
		const node = byId.get(edge.data.fromNode);
		const point = node && plotPoint(node, resolve);
		if (!node || !point || seen.has(node.id)) continue;
		seen.add(node.id); result.push({ node, label: point.label, beat: point });
	}
	return result.sort((a, b) => a.beat.index - b.beat.index);
}

/** A connected Chapter a scene inherits a plot point from: its group and display name. */
export interface InheritingChapter { readonly id: string; readonly name: string }

/**
 * A scene's plot-point context: each beat once, with whether the scene is directly assigned (a Plot point → Scene
 * edge) and the connected Chapters it inherits the beat from. Read-only context, never an assignment: the Beat
 * Sheet, Pacing, Statistics and primary scenes keep reading direct edges (`beatInventory`, `plotPointTargets`).
 */
export interface ScenePlotPoint {
	readonly node: PlanningCanvasObject;
	readonly label: string;
	readonly beat: PlotPointBeat;
	readonly direct: boolean;
	readonly chapters: readonly InheritingChapter[];
}

/** The Chapter's Canvas label, else its folder's Binder title. */
export function chapterDisplayName(node: PlanningCanvasObject, folder: string): string {
	const label = typeof node.data.label === 'string' ? node.data.label.trim() : '';
	return label || stripBinderOrderPrefix(folder.split('/').pop() ?? folder);
}

/**
 * Direct assignments plus those inherited from every Chapter group connected to a folder holding the scene, at any
 * depth. Inheritance follows the manuscript hierarchy (`chapterFolder`), not card containment on the Canvas, so it
 * follows scene moves, folder renames and Chapter connections without being stored anywhere.
 */
export function scenePlotPoints(snapshot: PlanningCanvasSnapshot, sceneNodeId: string, scenePath: string, manuscriptRoot: string,
	resolve?: StoryCatalogueResolver): readonly ScenePlotPoint[] {
	const chapters = new Map<string, InheritingChapter>();
	for (const node of snapshot.nodes) {
		const folder = node.type === 'group' ? chapterFolder(node, manuscriptRoot) : null;
		if (folder && configuredPathContains(folder, scenePath)) chapters.set(node.id, { id: node.id, name: chapterDisplayName(node, folder) });
	}
	const byId = new Map(snapshot.nodes.map(node => [node.id, node] as const));
	const points = new Map<string, { node: PlanningCanvasObject; beat: PlotPointBeat; direct: boolean; chapters: InheritingChapter[] }>();
	// The canonical Plot point → target direction only, as `connectedPlotPoints`.
	for (const edge of snapshot.edges) {
		const { fromNode, toNode } = edge.data;
		if (typeof fromNode !== 'string' || typeof toNode !== 'string') continue;
		const chapter = chapters.get(toNode);
		if (toNode !== sceneNodeId && !chapter) continue;
		const node = byId.get(fromNode);
		const beat = node && plotPoint(node, resolve);
		if (!node || !beat) continue;
		let entry = points.get(node.id);
		if (!entry) points.set(node.id, entry = { node, beat, direct: false, chapters: [] });
		if (!chapter) entry.direct = true;
		else if (!entry.chapters.includes(chapter)) entry.chapters.push(chapter);
	}
	return [...points.values()].map(({ node, beat, direct, chapters: from }) => ({ node, label: beat.label, beat, direct, chapters: from }))
		.sort((a, b) => a.beat.index - b.beat.index);
}

/** "Chapter 3" / "Chapter 3 and Act I". */
export function inheritingChapterNames(chapters: readonly InheritingChapter[]): string {
	const names = chapters.map(chapter => chapter.name);
	return names.length > 1 ? `${names.slice(0, -1).join(', ')} and ${names.at(-1)!}` : names[0] ?? '';
}

/** A scene plot-point pill's tooltip: the label, then where the scene's context comes from when a Chapter supplies it. */
export function scenePlotPointTitle(point: Pick<ScenePlotPoint, 'direct' | 'chapters'>, label: string): string {
	if (!point.chapters.length) return label;
	const from = inheritingChapterNames(point.chapters);
	return point.direct ? `${label} · Assigned to this scene, also from ${from}` : `${label} · From ${from}`;
}

export function chapterFolder(node: PlanningCanvasObject, manuscriptRoot: string): string | null {
	const marker = readSagaCanvasMetadata(node.data);
	if (node.type !== 'group' || marker?.kind !== 'chapter-group' || !marker.folderPath) return null;
	return validChapterFolderPath(manuscriptRoot, marker.folderPath)
		? marker.folderPath : null;
}

/**
 * A plot-point card still exactly where Saga last put it (CL-06): an assignment may then move it next to its target. A card
 * without the numbers, or anywhere else, was placed by the author and stays.
 */
export function placedBySaga(node: PlanningCanvasObject): boolean {
	const marker = readSagaCanvasMetadata(node.data);
	if (node.type !== 'text' || marker?.kind !== 'planning-card' || marker.type !== 'Plot point') return false;
	const { plotPointPlacedX: x, plotPointPlacedY: y } = marker;
	return typeof x === 'number' && typeof y === 'number' && Number.isFinite(x) && Number.isFinite(y) && node.data.x === x && node.data.y === y;
}

/** The manuscript folder an Act group is connected to, or null. An Act group is never a Chapter: see `chapterFolder`. */
export function actFolder(node: PlanningCanvasObject, manuscriptRoot: string): string | null {
	const marker = readSagaCanvasMetadata(node.data);
	if (node.type !== 'group' || marker?.kind !== 'act-group' || !marker.folderPath) return null;
	return validChapterFolderPath(manuscriptRoot, marker.folderPath) ? marker.folderPath : null;
}

export function validChapterFolderPath(manuscriptRoot: string, folderPath: string): boolean {
	return folderPath !== manuscriptRoot && configuredPathContains(manuscriptRoot, folderPath)
		&& !configuredPathContains(operationalParentPath(manuscriptRoot, 'Trash'), folderPath)
		&& !configuredPathContains(operationalParentPath(manuscriptRoot, 'Snapshots'), folderPath);
}

export function containingGroups(snapshot: PlanningCanvasSnapshot, targetId: string): readonly PlanningCanvasObject[] {
	const node = snapshot.nodes.find(item => item.id === targetId);
	if (!node) return [];
	const target = box(node);
	if (!target) return [];
	return snapshot.nodes.filter(group => {
		if (group.type !== 'group' || group.id === targetId) return false;
		const outer = box(group);
		return !!outer && boxContains(outer, target);
	}).sort((a, b) => Number(a.data.width) * Number(a.data.height) - Number(b.data.width) * Number(b.data.height) || a.id.localeCompare(b.id));
}

export function chapterForSelection(snapshot: PlanningCanvasSnapshot): PlanningCanvasObject | null {
	for (const id of snapshot.selectedIds) {
		const node = snapshot.nodes.find(item => item.id === id);
		if (!node) continue;
		if (readSagaCanvasMetadata(node.data)?.kind === 'chapter-group') return node;
		const chapter = containingGroups(snapshot, id).find(item => readSagaCanvasMetadata(item.data)?.kind === 'chapter-group');
		if (chapter) return chapter;
	}
	return null;
}

/** Resolve one strictly innermost native group beneath a Canvas-space point. */
export function groupAtPosition(snapshot: PlanningCanvasSnapshot, position: { x: number; y: number },
	eligible: (group: PlanningCanvasObject) => boolean = () => true): PlanningCanvasObject | null {
	const groups = snapshot.nodes.filter(node => {
		if (node.type !== 'group' || !eligible(node)) return false;
		const bounds = box(node);
		return !!bounds && bounds.x <= position.x && position.x <= bounds.x + bounds.width
			&& bounds.y <= position.y && position.y <= bounds.y + bounds.height;
	}).sort((a, b) => {
		const left = box(a)!, right = box(b)!;
		return left.width * left.height - right.width * right.height || a.id.localeCompare(b.id);
	});
	const first = groups[0], inner = first && box(first);
	return inner && groups.slice(1).every(group => {
		const outer = box(group)!;
		return boxContains(outer, inner) && !boxContains(inner, outer);
	}) ? first : null;
}

export type PlotMode = 'scene' | 'card' | 'chapter' | 'relationship';
/** AnalysisContext supplies the writing paths; the existing active-note store selects a mounted scene. */
export function plotScenePath(paths: readonly string[], activeNotePath: string, manuscript: boolean): string | null {
	if (!paths.length) return null;
	return manuscript && paths.includes(activeNotePath) ? activeNotePath : paths[0]!;
}
/**
 * A pinned object wins over everything until it is unpinned. Otherwise the writing surface's scene
 * (when preferred), then the live Canvas selection, then the active scene. Nothing selected and no
 * active scene is the neutral state (null); a deselected object is never kept.
 */
export function plotTarget(snapshot: PlanningCanvasSnapshot, pinnedId: string | null, activeScenePath = '', preferScene = false):
	{ mode: PlotMode; object: PlanningCanvasObject } | null {
	const find = (id: string) => snapshot.nodes.find(node => node.id === id) ?? snapshot.edges.find(edge => edge.id === id);
	const pinned = pinnedId ? find(pinnedId) : undefined;
	const scene = snapshot.nodes.find(node => node.type === 'file' && node.filePath === activeScenePath
		&& readSagaCanvasMetadata(node.data)?.kind === 'scene');
	if (!pinned && preferScene && !scene) return null;
	const object = pinned
		?? (preferScene ? scene : undefined)
		?? snapshot.selectedIds.map(find).find((item): item is PlanningCanvasObject => !!item)
		?? scene;
	if (!object) return null;
	const marker = readSagaCanvasMetadata(object.data);
	return { object, mode: object.type === 'edge' ? 'relationship'
		: marker?.kind === 'scene' ? 'scene' : marker?.kind === 'chapter-group' ? 'chapter' : 'card' };
}

export const SCENE_CARD_SIZE = { width: 300, height: 220 } as const;

/** Deepest connected folder wins; two groups for the same folder are ambiguous. */
export function chapterForScenePath(snapshot: PlanningCanvasSnapshot, root: string, path: string): PlanningCanvasObject | null {
	const matches = snapshot.nodes.flatMap(node => {
		const folder = chapterFolder(node, root);
		return folder && configuredPathContains(folder, path) ? [{ node, folder }] : [];
	}).sort((a, b) => b.folder.length - a.folder.length);
	return matches.length && (matches.length === 1 || matches[0]!.folder.length > matches[1]!.folder.length)
		? matches[0]!.node : null;
}

/** Return only an unambiguous innermost connected Chapter under the card bbox. */
export function chapterAtCard(snapshot: PlanningCanvasSnapshot, nodeId: string, root: string):
	{ chapter: PlanningCanvasObject | null; ambiguous: boolean } {
	const chapters = containingGroups(snapshot, nodeId).filter(node => !!chapterFolder(node, root));
	if (!chapters.length) return { chapter: null, ambiguous: false };
	const first = box(chapters[0]!);
	if (!first || chapters.slice(1).some(chapter => {
		const outer = box(chapter);
		return !outer || !boxContains(outer, first) || boxContains(first, outer);
	})) return { chapter: null, ambiguous: true };
	return { chapter: chapters[0]!, ambiguous: false };
}
