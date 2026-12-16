import type { StoryStructureId, StoryCatalogueResolver } from './planning-plot-structures';
import { chapterFolder, beatCardState, unresolvedBeatClaim } from '../planning-model';
import { sceneCardPath } from '../storylines/planning-thread-projection';
import { configuredPathContains } from '../../core/projects';
import type { PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { chapterPlan } from './chapter-plan';

/** The one Story structure Base per project folder (at the folder's root, next to `Plotlines.base`). */
export const STORY_STRUCTURE_BASE_FILE = 'Story structure.base';
/** Saga's registered Bases view type; with Saga disabled, the file's native table view still works. */
export const STORY_STRUCTURE_VIEW = 'saga-story-structure';

const quoted = (value: string) => JSON.stringify(value);

/**
 * Derived only: scenes that carry `saga-scene-tension`. The view charts the whole manuscript by word count
 * (positions never depend on the query); the query only decides which Tension points are drawn. The native
 * "Scenes" table is the fallback when Saga is disabled. `projectKey` is the shared `sagaProject` view key.
 */
export function buildStoryStructureBase(projectId: string, projectKey: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.hasProperty("saga-scene-tension")')}`,
		'views:',
		`  - type: ${STORY_STRUCTURE_VIEW}`,
		'    name: Story structure',
		`    ${projectKey}: ${quoted(projectId)}`,
		'  - type: table',
		'    name: Scenes',
		'    order:',
		'      - file.name',
		'      - saga-scene-tension',
		'      - saga-summary',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

/** Whether a direct child of the project folder already occupies the Base's name (case-insensitive, any kind). */
export function storyStructureBaseTaken(childNames: readonly string[]): boolean {
	const key = STORY_STRUCTURE_BASE_FILE.toLocaleLowerCase();
	return childNames.some(name => name.toLocaleLowerCase() === key);
}

/** One tracked manuscript scene, in manuscript order, with its body word count and valid Tension (or null). */
export interface StorySceneInput { path: string; words: number; tension: number | null; goal?: number | null }

export type PacingBasis = 'current' | 'target' | 'planned' | 'chapters' | 'order';

export interface StoryTensionPoint {
	path: string;
	tension: number;
	/** 0–1 manuscript progress at the midpoint of the scene's word range. */
	position: number;
	/** Word offset of that midpoint. */
	word: number;
}

export interface StoryPlotPointMarker {
	nodeId: string;
	label: string;
	/** Beat index within its story structure (canonical color/order). */
	index: number;
	/** Beat count of its story structure (spreads the Plot-point palette). */
	count: number;
	position: number;
	word: number;
	target: { kind: 'scene'; path: string; name: string } | { kind: 'chapter'; nodeId: string; name: string };
	/** Distinct Scene/Chapter targets of this Plot point (charted or not); with one, a click reveals that target. */
	targetCount: number;
	start: number;
	end: number;
	/** Actual descendant intervals when other tracked scenes interrupt a chapter in full-path order. */
	intervals?: { start: number; end: number }[];
}

export interface StoryStructure {
	plotPointNotice?: string;
	basis: PacingBasis;
	denominator: number | null;
	projectGoal: number | null;
	goalCount: number;
	chapterCoverage?: ReturnType<typeof chapterPlan>['coverage'];
	tensionCount: number;
	shownTensionCount: number;
	/** End of the displayed axis in units of the basis (1 = 100%). */
	axisEnd: number;
	totalWords: number;
	sceneCount: number;
	/** Scenes with Tension that the Base shows, in manuscript order; missing Tension is omitted, never zero. */
	tension: readonly StoryTensionPoint[];
	/** Progress span between the first and last Tension point; outside it there is no Tension data (never inferred). */
	measured: { from: number; to: number } | null;
	/** One marker per connected Scene/Chapter target, sorted by position; a Plot point may appear more than once. */
	plotPoints: readonly StoryPlotPointMarker[];
	/** Plot points on the Canvas that have no chartable target (none connected, or targets without words). */
	unplaced: readonly string[];
}

export const sceneName = (path: string): string => (path.split('/').pop() ?? path).replace(/\.md$/iu, '');

/**
 * Plot point → Scene/Chapter targets, by the canonical edge direction (`connectedPlotPoints`), so the chart
 * shows exactly the assignments Plot and the scene cards show. A Chapter counts only when connected to a
 * manuscript folder (`chapterFolder`).
 */
export function plotPointTargets(snapshot: PlanningCanvasSnapshot, manuscriptRoot: string, active: StoryStructureId | null, resolve?: StoryCatalogueResolver) {
	type Target = { kind: 'scene'; path: string } | { kind: 'chapter'; nodeId: string; folderPath: string; name: string };
	const points = new Map<string, { nodeId: string; label: string; index: number; count: number; targets: Target[] }>();
	const owners = new Map<string, string>();
	const malformedClaims = new Set<string>();
	const conflicts: string[] = [];
	for (const node of snapshot.nodes) {
		const state = node.type === 'text' && beatCardState(node.data, active, resolve);
		if (!state) continue;
		if (state.status === 'unresolved') {
			conflicts.push(`Unresolved plot point (${node.id}).`);
			const claim = unresolvedBeatClaim(node, resolve);
			if (claim && claim.structure === active) malformedClaims.add(claim.subtype);
			continue;
		}
		if (state.status !== 'active') continue;
		const point = state.beat, existing = owners.get(point.subtype);
		if (existing) {
			if (points.delete(existing)) conflicts.push(`Duplicate cards for ${point.label}.`);
			continue;
		}
		owners.set(point.subtype, node.id);
		points.set(node.id, { nodeId: node.id, label: point.label, index: point.index, count: point.count, targets: [] });
	}
	for (const subtype of malformedClaims) {
		const id = owners.get(subtype);
		if (id) points.delete(id);
	}
	const incoming = new Map<string, Set<string>>();
	for (const { data } of snapshot.edges) {
		if (typeof data.fromNode !== 'string' || typeof data.toNode !== 'string' || !points.has(data.fromNode)) continue;
		const sources = incoming.get(data.toNode) ?? new Set<string>();
		sources.add(data.fromNode); incoming.set(data.toNode, sources);
	}
	// Keep the established target order regardless of when the author connected the edges.
	for (const node of snapshot.nodes) {
		const sources = incoming.get(node.id);
		if (!sources) continue;
		const path = sceneCardPath(node), folder = path ? null : chapterFolder(node, manuscriptRoot);
		for (const id of sources) {
			const entry = points.get(id)!;
			if (path) entry.targets.push({ kind: 'scene', path });
			else if (folder) entry.targets.push({ kind: 'chapter', nodeId: node.id, folderPath: folder,
				name: typeof node.data.label === 'string' && node.data.label.trim() ? node.data.label : sceneName(folder) });
		}
	}
	return { points: [...points.values()].sort((a, b) => a.index - b.index), conflicts };
}

/**
 * Pure derivation of the chart. A scene occupies `[start, start + words)` of the manuscript; its position is
 * that range's midpoint. A Chapter's range spans its descendant scenes. Nothing here is persisted.
 * `shown`, when given, is the Base query result: Tension points outside it are not drawn (positions still
 * count every scene).
 */
export function storyStructure(scenes: readonly StorySceneInput[], plotPoints: ReturnType<typeof plotPointTargets>['points'],
	shown: ReadonlySet<string> | null = null, basis: PacingBasis = 'current', projectGoal: number | null = null,
	chapterGoals?: ReadonlyMap<string, number | null>): StoryStructure {
	const plan = basis === 'chapters' && chapterGoals ? chapterPlan(scenes, chapterGoals) : null;
	const ranges = plan?.sceneRanges ?? new Map<string, { start: number; end: number }>();
	let total = 0, length = 0, goalCount = 0;
	for (const scene of scenes) {
		const words = Math.max(0, scene.words);
		total += words;
		if (scene.goal) goalCount++;
		if (basis === 'chapters') continue;
		const weight = basis === 'order' ? 1 : basis === 'planned' ? scene.goal ?? 0 : words;
		ranges.set(scene.path, { start: length, end: length + weight });
		length += weight;
	}
	const denominator = basis === 'chapters' ? plan?.denominator ?? null : basis === 'target' ? projectGoal : basis === 'planned' && goalCount !== scenes.length ? null : length || null;
	const measurable = !!denominator && (basis === 'chapters' || length > 0);
	const progress = (offset: number) => offset / denominator!;
	const tension = measurable ? scenes.flatMap(scene => {
		const range = ranges.get(scene.path);
		if (scene.tension === null || !range || shown && !shown.has(scene.path)) return [];
		const word = (range.start + range.end) / 2;
		return [{ path: scene.path, tension: scene.tension, position: progress(word), word }];
	}) : [];
	// The chapter axis visits whole budgets in order, even if two folders' full scene paths interleave.
	if (plan) tension.sort((a, b) => a.position - b.position);
	const markers: StoryPlotPointMarker[] = [];
	const unplaced: string[] = [];
	for (const point of plotPoints) {
		let placed = false;
		const seen = new Set<string>();
		const targetCount = new Set(point.targets.map(target => target.kind === 'scene' ? `s:${target.path}` : `c:${target.nodeId}`)).size;
		for (const target of point.targets) {
			let range: { start: number; end: number } | null = null;
			const intervals: { start: number; end: number }[] = [];
			if (target.kind === 'scene') range = ranges.get(target.path) ?? null;
			else if (basis === 'chapters') {
				const spans = plan?.chapterRanges.get(target.folderPath);
				if (spans?.length) {
					range = { start: spans[0]!.start, end: spans.at(-1)!.end };
					if (spans.length > 1) intervals.push(...spans);
				}
			} else for (const scene of scenes) {
				if (!configuredPathContains(target.folderPath, scene.path)) continue;
				const own = ranges.get(scene.path)!;
				const last = intervals[intervals.length - 1];
				if (last && last.end === own.start) last.end = own.end;
				else intervals.push({ ...own });
				range = range ? { start: Math.min(range.start, own.start), end: Math.max(range.end, own.end) } : { ...own };
			}
			const key = target.kind === 'scene' ? `s:${target.path}` : `c:${target.nodeId}`;
			if (!range || !measurable || seen.has(key)) continue;
			seen.add(key); placed = true;
			const word = (range.start + range.end) / 2;
			markers.push({ nodeId: point.nodeId, label: point.label, index: point.index, count: point.count, position: progress(word), word,
				target: target.kind === 'scene' ? { kind: 'scene', path: target.path, name: sceneName(target.path) }
					: { kind: 'chapter', nodeId: target.nodeId, name: target.name }, targetCount, start: progress(range.start), end: progress(range.end),
				...(intervals.length > 1 && { intervals: intervals.map(span => ({ start: progress(span.start), end: progress(span.end) })) }) });
		}
		if (!placed) unplaced.push(point.label);
	}
	markers.sort((a, b) => a.position - b.position || a.index - b.index);
	const first = tension[0], last = tension[tension.length - 1];
	const tensionScenes = scenes.filter(scene => scene.tension !== null);
	return { totalWords: total, sceneCount: scenes.length, tension, basis, denominator, projectGoal, goalCount,
		...(plan && { chapterCoverage: plan.coverage }),
		tensionCount: tensionScenes.length, shownTensionCount: tensionScenes.filter(scene => !shown || shown.has(scene.path)).length,
		axisEnd: basis === 'target' && denominator ? Math.max(1, length / denominator) : 1,
		measured: first && last ? { from: first.position, to: last.position } : null, plotPoints: markers, unplaced };
}

/** Tension 1–10 → 0–1 of the plot height, with a little headroom at both ends. */
export const tensionHeight = (tension: number): number => 0.05 + (tension - 1) / 9 * 0.9;

/**
 * The curve through consecutive Tension points in a 0–100 × 0–100 box (y down), from the first to the last
 * point only. Monotone cubic interpolation (the Fritsch–Carlson/Steffen family, as d3's `curveMonotoneX`):
 * smooth, following the trend, and never overshooting between two points, so it invents no peaks or dips.
 * Points at the same position (scenes without words) are joined straight. Styling alone lives here.
 */
export function tensionPath(points: readonly Pick<StoryTensionPoint, 'position' | 'tension'>[]): { line: string; area: string } {
	if (!points.length) return { line: '', area: '' };
	const xs = points.map(point => point.position * 100), ys = points.map(point => 100 - tensionHeight(point.tension) * 100);
	const n = xs.length, slope = (i: number) => (ys[i + 1]! - ys[i]!) / (xs[i + 1]! - xs[i]!);
	const sign = (value: number) => value < 0 ? -1 : value > 0 ? 1 : 0;
	const tangents = xs.map((_, i) => {
		const h0 = i > 0 ? xs[i]! - xs[i - 1]! : 0, h1 = i < n - 1 ? xs[i + 1]! - xs[i]! : 0;
		if (h0 > 0 && h1 > 0) {
			const s0 = slope(i - 1), s1 = slope(i), p = (s0 * h1 + s1 * h0) / (h0 + h1);
			return (sign(s0) + sign(s1)) * Math.min(Math.abs(s0), Math.abs(s1), 0.5 * Math.abs(p)) || 0;
		}
		return 0;
	});
	// Ends take the one-sided slope that keeps the first/last segment monotone.
	const end = (i: number, neighbour: number) => {
		const h = xs[neighbour]! - xs[i]!;
		if (!h) return 0;
		const s = (ys[neighbour]! - ys[i]!) / h, t = tangents[neighbour]!;
		const m = (3 * s - t) / 2;
		return sign(m) !== sign(s) ? 0 : Math.abs(m) > 3 * Math.abs(s) ? 3 * s : m;
	};
	if (n === 2 && xs[1]! > xs[0]!) tangents[0] = tangents[1] = slope(0);
	else if (n > 2) { const first = end(0, 1), last = end(n - 1, n - 2); tangents[0] = first; tangents[n - 1] = last; }
	const f = (value: number) => value.toFixed(3);
	let line = `M${f(xs[0]!)} ${f(ys[0]!)}`;
	for (let i = 0; i < n - 1; i++) {
		const x0 = xs[i]!, x1 = xs[i + 1]!, y0 = ys[i]!, y1 = ys[i + 1]!, h = x1 - x0;
		line += h > 0
			? ` C${f(x0 + h / 3)} ${f(y0 + h / 3 * tangents[i]!)} ${f(x1 - h / 3)} ${f(y1 - h / 3 * tangents[i + 1]!)} ${f(x1)} ${f(y1)}`
			: ` L${f(x1)} ${f(y1)}`;
	}
	return { line, area: `${line} L${f(xs[n - 1]!)} 100 L${f(xs[0]!)} 100 Z` };
}

/**
 * Horizontal layout for Plot point labels, measured in pixels. Each label wants to be centred on its marker
 * (clamped inside `width`). Labels share a row when, after nudging, none overlaps and none moves more than
 * `maxShift` from where it wants to be; a nudge is shared by the whole overlapping cluster, centred on the
 * cluster's wanted position. Only labels that still can't fit go up a row. Returns each label's left and row.
 */
export function placeLabels(items: readonly { center: number; width: number }[], width: number, gap = 12,
	maxShift = (labelWidth: number) => Math.max(24, labelWidth * 0.35)): { left: number; row: number }[] {
	const wanted = items.map(item => Math.min(Math.max(item.center - item.width / 2, 0), Math.max(0, width - item.width)));
	/** Cluster placement of one row: returns lefts in row order, or null if some label moves too far. */
	const arrange = (members: readonly number[]): number[] | null => {
		const clusters: { start: number; end: number; left: number; size: number }[] = [];
		for (let k = 0; k < members.length; k++) {
			const i = members[k]!;
			let cluster = { start: k, end: k, left: wanted[i]!, size: items[i]!.width };
			for (;;) {
				const previous = clusters[clusters.length - 1];
				if (!previous || previous.left + previous.size + gap <= cluster.left) break;
				clusters.pop();
				const size = previous.size + gap + cluster.size;
				// Mean of each member's wanted left minus its offset inside the merged cluster.
				let sum = 0, offset = 0;
				for (let j = previous.start; j <= cluster.end; j++) {
					sum += wanted[members[j]!]! - offset;
					offset += items[members[j]!]!.width + gap;
				}
				cluster = { start: previous.start, end: cluster.end, left: sum / (cluster.end - previous.start + 1), size };
			}
			cluster.left = Math.min(Math.max(cluster.left, 0), Math.max(0, width - cluster.size));
			clusters.push(cluster);
		}
		const lefts: number[] = [];
		for (const cluster of clusters) {
			let left = cluster.left;
			for (let j = cluster.start; j <= cluster.end; j++) {
				const i = members[j]!;
				if (Math.abs(left - wanted[i]!) > maxShift(items[i]!.width)) return null;
				lefts.push(left); left += items[i]!.width + gap;
			}
		}
		return lefts;
	};
	const rows: number[][] = [];
	const result = items.map(() => ({ left: 0, row: 0 }));
	items.forEach((_, i) => {
		let row = rows.findIndex(members => arrange([...members, i]) !== null);
		if (row < 0) { row = rows.length; rows.push([]); }
		rows[row]!.push(i);
	});
	rows.forEach((members, row) => {
		const lefts = arrange(members) ?? members.map(i => wanted[i]!);
		members.forEach((i, k) => { result[i] = { left: lefts[k]!, row }; });
	});
	return result;
}

export const percent = (position: number): string => `${Math.round(position * 100)}%`;
