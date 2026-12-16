import { compareBinderPaths } from '../../binder/binder-selection';
import { configuredPathContains } from '../../core/projects';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot, type SagaCanvasMetadata } from '../canvas/planning-canvas-adapter';
import { beatCardState, beatText, chapterFolder, unresolvedBeatClaim } from '../planning-model';
import { sceneCardPath } from '../storylines/planning-thread-projection';
import { isThreadCanvasData } from '../storylines/planning-threads';
import type { PlotPointBeat, StoryCatalogueResolver, StoryStructureDefinition, StoryStructureId } from './planning-plot-structures';
import { sceneName } from './planning-story-structure';

/**
 * The one beat inventory of the active story structure on the registered Canvas, shared by the Beat Sheet and
 * Pacing; Plot and Statistics can consume the same assignments and counts. Pure: it reads a Canvas snapshot and the definition,
 * never project settings or files. Every beat of the definition is listed, in definition order, whether or not
 * its card exists.
 */

export interface BeatTarget { readonly start: number; readonly end: number }

/** Planning state stored on a canonical beat card (D3). Malformed values read as unset; they are never repaired. */
export interface BeatPlanning {
	readonly developed: boolean;
	readonly omitted: boolean;
	readonly target: BeatTarget | null;
	readonly primaryScene: string | null;
}

export function validBeatTarget(value: unknown): BeatTarget | null {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const { start, end } = value as Record<string, unknown>;
	return typeof start === 'number' && typeof end === 'number' && Number.isFinite(start) && Number.isFinite(end)
		&& start >= 0 && end <= 100 && start <= end ? { start, end } : null;
}

export function beatCardPlanning(marker: SagaCanvasMetadata | null): BeatPlanning {
	const card = marker?.kind === 'planning-card' ? marker : null;
	return {
		developed: card?.plotPointDeveloped === true,
		omitted: card?.plotPointOmitted === true,
		target: validBeatTarget({ start: card?.plotPointTargetStart, end: card?.plotPointTargetEnd }),
		primaryScene: typeof card?.plotPointPrimaryScene === 'string' && card.plotPointPrimaryScene ? card.plotPointPrimaryScene : null,
	};
}

/** "55", "50-60" or "50–60" (percent sign optional); '' clears; anything else, or outside 0–100, is invalid. */
export function parseBeatTarget(text: string): BeatTarget | null | 'invalid' {
	const value = text.replace(/%/gu, '').trim();
	if (!value) return null;
	const match = /^(\d+(?:\.\d+)?)\s*(?:[-–—]\s*(\d+(?:\.\d+)?))?$/u.exec(value);
	if (!match) return 'invalid';
	const start = Number(match[1]), end = match[2] === undefined ? start : Number(match[2]);
	return validBeatTarget({ start, end }) ?? 'invalid';
}

export function formatBeatTarget(target: BeatTarget | null | undefined): string {
	return !target ? '' : target.start === target.end ? `${target.start}%` : `${target.start}–${target.end}%`;
}

/**
 * An ordinary Idea: a plain native text card, or a planning card typed Idea (or untyped). Never a beat card
 * (including one with malformed beat identity), a Promise/Payoff or a Thread event.
 */
export function isOrdinaryIdea(node: PlanningCanvasObject): boolean {
	if (node.type !== 'text' || isThreadCanvasData(node.data) || beatCardState(node.data, null)) return false;
	if (node.data.saga === undefined) return true;
	const marker = readSagaCanvasMetadata(node.data);
	return marker?.kind === 'planning-card' && (!marker.type || marker.type === 'Idea');
}

export interface BeatAssignment {
	/** The Scene card or Chapter group the beat points at. */
	readonly nodeId: string;
	/** Every direct beat → target edge (parallel duplicates included), so removal takes them all. */
	readonly edgeIds: readonly string[];
	readonly kind: 'scene' | 'chapter';
	/** Scene file path, or the Chapter's connected folder. */
	readonly path: string;
	readonly name: string;
	readonly sceneId?: string;
	/** An inherited scene only: the assigned Chapter groups that hold it. It has no edge of its own. */
	readonly via?: readonly string[];
}

export interface BeatIdea { readonly nodeId: string; readonly title: string; readonly preview: string }

export type BeatDevelopment = 'undeveloped' | 'in-development' | 'developed';

export interface BeatEntry {
	readonly beat: PlotPointBeat;
	/** One card; no card (neutral); or several cards / a malformed card claiming the beat, which is never edited. */
	readonly status: 'card' | 'missing' | 'conflict';
	readonly node: PlanningCanvasObject | null;
	readonly conflictNodeIds: readonly string[];
	/** The card's complete native text and its synopsis below the name line (§5.1). */
	readonly text: string;
	readonly synopsis: string;
	readonly planning: BeatPlanning;
	readonly development: BeatDevelopment | null;
	/** Direct Plot point → Scene/Chapter assignments in manuscript order (Chapters before their scenes). */
	readonly assignments: readonly BeatAssignment[];
	/**
	 * Scene cards an assigned Chapter's folder holds that are not directly assigned, in manuscript order: context
	 * (Chapter inheritance), never counted, placed or removed as assignments. Each may be chosen as primary scene.
	 */
	readonly inherited: readonly BeatAssignment[];
	readonly ideas: readonly BeatIdea[];
	readonly primary: { readonly sceneId: string; readonly status: 'valid' | 'unassigned' | 'not-moment'; readonly assignment?: BeatAssignment } | null;
}

export interface BeatInventoryCounts {
	readonly total: number;
	/** Beats minus explicitly omitted ones; missing beats stay expected. */
	readonly expected: number;
	readonly developed: number;
	readonly inDevelopment: number;
	readonly assigned: number;
	readonly omitted: number;
	readonly missing: number;
	readonly conflicts: number;
}

export interface BeatInventory {
	readonly definition: StoryStructureDefinition;
	readonly beats: readonly BeatEntry[];
	/** Beat cards of other structures or of beats a revision removed (§5.2), with their stored names. */
	readonly inactive: readonly { readonly node: PlanningCanvasObject; readonly beat: PlotPointBeat }[];
	/** Malformed beat cards that claim no beat of this definition. */
	readonly unresolved: readonly string[];
	readonly counts: BeatInventoryCounts;
}

export function ideaSummary(node: PlanningCanvasObject): BeatIdea {
	const text = typeof node.data.text === 'string' ? node.data.text : '';
	const marker = readSagaCanvasMetadata(node.data);
	const title = marker?.kind === 'planning-card' ? marker.title?.trim() : '';
	const lines = text.split(/\r\n|\r|\n/u);
	const first = lines.findIndex(line => line.trim());
	const heading = first < 0 ? '' : lines[first]!.trim().replace(/^#{1,6}\s+/u, '');
	const rest = (title ? text : lines.slice(first + 1).join(' ')).replace(/\s+/gu, ' ').trim();
	return { nodeId: node.id, title: title || heading || 'Untitled idea', preview: rest.length > 200 ? `${rest.slice(0, 199).trimEnd()}…` : rest };
}

/** Scene cards and connected Chapter groups an assignment may target, in manuscript order. */
export function assignableTargets(snapshot: PlanningCanvasSnapshot, manuscriptRoot: string): BeatAssignment[] {
	const targets: BeatAssignment[] = [];
	const seen = new Set<string>();
	for (const node of snapshot.nodes) {
		const path = sceneCardPath(node), folder = path ? null : chapterFolder(node, manuscriptRoot);
		const key = path ? `scene:${path}` : folder ? `chapter:${folder}` : null;
		if (!key || seen.has(key)) continue;
		seen.add(key);
		const marker = readSagaCanvasMetadata(node.data);
		targets.push(path
			? { nodeId: node.id, edgeIds: [], kind: 'scene', path, name: sceneName(path), ...(marker?.kind === 'scene' && { sceneId: marker.sceneId }) }
			: { nodeId: node.id, edgeIds: [], kind: 'chapter', path: folder!, name: folder!.split('/').pop() ?? folder! });
	}
	return targets.sort((a, b) => compareBinderPaths(a.path, b.path) || a.nodeId.localeCompare(b.nodeId));
}

export function beatInventory(snapshot: PlanningCanvasSnapshot, definition: StoryStructureDefinition, manuscriptRoot: string,
	resolve?: StoryCatalogueResolver): BeatInventory {
	const structure: StoryStructureId = definition.id;
	const claims = new Map<string, { nodes: PlanningCanvasObject[]; malformed: string[] }>();
	const claim = (subtype: string) => {
		let entry = claims.get(subtype);
		if (!entry) claims.set(subtype, entry = { nodes: [], malformed: [] });
		return entry;
	};
	const inactive: { node: PlanningCanvasObject; beat: PlotPointBeat }[] = [];
	const unresolved: string[] = [];
	const subtypes = new Set(definition.points.map(point => point.subtype));
	for (const node of snapshot.nodes) {
		if (node.type !== 'text') continue;
		const state = beatCardState(node.data, structure, resolve);
		if (!state) continue;
		if (state.status === 'active' && subtypes.has(state.beat.subtype)) { claim(state.beat.subtype).nodes.push(node); continue; }
		if (state.status === 'inactive' || state.status === 'active') { inactive.push({ node, beat: state.beat }); continue; }
		// A malformed card that still names a beat of this structure makes that beat a conflict, never a fresh card.
		const claimed = unresolvedBeatClaim(node, resolve);
		if (claimed?.structure === structure && subtypes.has(claimed.subtype)) claim(claimed.subtype).malformed.push(node.id);
		else unresolved.push(node.id);
	}

	const byId = new Map(snapshot.nodes.map(node => [node.id, node] as const));
	const order = new Map(snapshot.nodes.map((item, index) => [item.id, index] as const));
	const cardIds = new Set([...claims.values()].flatMap(claim => claim.nodes.map(node => node.id)));
	const incident = new Map<string, PlanningCanvasSnapshot['edges'][number][]>();
	for (const edge of snapshot.edges) {
		const { fromNode, toNode } = edge.data;
		if (typeof fromNode !== 'string' || typeof toNode !== 'string' || fromNode === toNode) continue;
		for (const id of [fromNode, toNode]) if (cardIds.has(id)) {
			const list = incident.get(id);
			if (list) list.push(edge); else incident.set(id, [edge]);
		}
	}
	const targetOf = (node: PlanningCanvasObject): Omit<BeatAssignment, 'edgeIds'> | null => {
		const path = sceneCardPath(node);
		if (path) {
			const marker = readSagaCanvasMetadata(node.data);
			return { nodeId: node.id, kind: 'scene', path, name: sceneName(path), ...(marker?.kind === 'scene' && { sceneId: marker.sceneId }) };
		}
		const folder = chapterFolder(node, manuscriptRoot);
		return folder ? { nodeId: node.id, kind: 'chapter', path: folder, name: folder.split('/').pop() ?? folder } : null;
	};

	// Scene cards an assigned Chapter can hand its beat down to.
	const sceneCards = snapshot.nodes.flatMap(node => {
		const target = sceneCardPath(node) ? targetOf(node) : null;
		return target ? [target] : [];
	});

	const beats = definition.points.map((beat): BeatEntry => {
		const found = claims.get(beat.subtype);
		const conflictNodeIds = found ? [...found.nodes.map(node => node.id), ...found.malformed] : [];
		const empty = { node: null, text: '', synopsis: '', planning: beatCardPlanning(null), development: null,
			assignments: [], inherited: [], ideas: [], primary: null } as const;
		if (!found) return { beat, status: 'missing', conflictNodeIds: [], ...empty };
		if (conflictNodeIds.length > 1 || found.malformed.length) return { beat, status: 'conflict', conflictNodeIds, ...empty };
		const node = found.nodes[0]!;
		const text = typeof node.data.text === 'string' ? node.data.text : '';
		const synopsis = beatText(text, beat.label).synopsis;
		const planning = beatCardPlanning(readSagaCanvasMetadata(node.data));
		const targets = new Map<string, { target: Omit<BeatAssignment, 'edgeIds'>; edgeIds: string[] }>();
		const ideas = new Map<string, BeatIdea>();
		for (const edge of incident.get(node.id) ?? []) {
			const { fromNode, toNode } = edge.data;
			if (typeof fromNode !== 'string' || typeof toNode !== 'string' || fromNode === toNode) continue;
			const other = fromNode === node.id ? byId.get(toNode) : toNode === node.id ? byId.get(fromNode) : undefined;
			if (!other) continue;
			// Only the canonical Plot point → Scene/Chapter direction assigns; an Idea may connect either way.
			const target = fromNode === node.id ? targetOf(other) : null;
			if (target) {
				const existing = targets.get(other.id);
				if (existing) existing.edgeIds.push(edge.id); else targets.set(other.id, { target, edgeIds: [edge.id] });
			} else if (!ideas.has(other.id) && isOrdinaryIdea(other)) ideas.set(other.id, ideaSummary(other));
		}
		const assignments = [...targets.values()].map(({ target, edgeIds }) => ({ ...target, edgeIds }))
			.sort((a, b) => compareBinderPaths(a.path, b.path) || a.nodeId.localeCompare(b.nodeId));
		const direct = new Set(assignments.map(item => item.nodeId));
		const inherited = new Map<string, { target: Omit<BeatAssignment, 'edgeIds'>; via: string[] }>();
		for (const chapter of assignments) if (chapter.kind === 'chapter') for (const scene of sceneCards) {
			if (direct.has(scene.nodeId) || !configuredPathContains(chapter.path, scene.path)) continue;
			const existing = inherited.get(scene.nodeId);
			if (existing) existing.via.push(chapter.nodeId); else inherited.set(scene.nodeId, { target: scene, via: [chapter.nodeId] });
		}
		const held = [...inherited.values()].map(({ target, via }) => ({ ...target, edgeIds: [], via }))
			.sort((a, b) => compareBinderPaths(a.path, b.path) || a.nodeId.localeCompare(b.nodeId));
		// A primary scene may be any directly assigned or inherited scene; it is only ever the author's explicit choice.
		const primaryAssignment = planning.primaryScene ? [...assignments, ...held].find(item => item.kind === 'scene' && item.sceneId === planning.primaryScene) : undefined;
		return {
			beat, status: 'card', node, conflictNodeIds: [], text, synopsis, planning,
			development: planning.developed ? 'developed' : synopsis.trim() ? 'in-development' : 'undeveloped',
			assignments,
			inherited: held,
			ideas: [...ideas.values()].sort((a, b) => order.get(a.nodeId)! - order.get(b.nodeId)!),
			primary: planning.primaryScene ? {
				sceneId: planning.primaryScene,
				status: beat.kind !== 'Moment' ? 'not-moment' : primaryAssignment ? 'valid' : 'unassigned',
				...(primaryAssignment && { assignment: primaryAssignment }),
			} : null,
		};
	});

	const counted = beats.filter(entry => entry.status === 'card' && !entry.planning.omitted);
	const omitted = beats.filter(entry => entry.status === 'card' && entry.planning.omitted).length;
	return {
		definition, beats, inactive, unresolved,
		counts: {
			total: beats.length,
			expected: beats.length - omitted,
			developed: counted.filter(entry => entry.development === 'developed').length,
			inDevelopment: counted.filter(entry => entry.development === 'in-development').length,
			assigned: counted.filter(entry => entry.assignments.length).length,
			omitted,
			missing: beats.filter(entry => entry.status === 'missing').length,
			conflicts: beats.filter(entry => entry.status === 'conflict').length,
		},
	};
}
