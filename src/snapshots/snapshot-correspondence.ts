import { stripBinderOrderPrefix } from '../binder/binder-items';
import { collisionKey, type SnapshotSceneIdRecord } from './snapshot-manifest';

/**
 * Scene correspondence and coverage between the live manuscript and one capture (docs/architecture.md › Comparison foundation). Pure and
 * conservative: valid unique scene IDs are the only automatic key; names and paths are context and suggestions.
 * Absence (added/removed) is claimed only where both scopes are complete and no unresolved identity could hide
 * the scene. The restructuring journal is never consulted: split and merge outcomes follow from the ID rules.
 */

/** A live scene from the unfiltered manuscript traversal; `relative` is relative to the manuscript root. */
export interface LiveSceneIdentity {
	path: string;
	relative: string;
	/** `pending` while authoritative identity evidence is unavailable (loading, unreadable). */
	id: SnapshotSceneIdRecord | { kind: 'pending' };
}

/** A captured scene; `relative` is relative to the manuscript root at capture (origin + payload path). */
export interface HistoricalSceneIdentity {
	relative: string;
	id: SnapshotSceneIdRecord;
}

export interface CaptureCoverage {
	/** `legacy`: an in-vault copy whose captured scope cannot be proven. */
	scope: 'scene' | 'file' | 'folder' | 'manuscript' | 'legacy';
	/** The captured item relative to the root; null when unknown (legacy). */
	origin: string | null;
	scenes: HistoricalSceneIdentity[];
	/** Captured folder paths relative to the root (structure); empty when unknown. */
	folders: string[];
}

export type LiveClass = 'matched' | 'paired' | 'unresolved' | 'not-covered' | 'added' | 'unmatched';
export type HistoricalClass = 'matched' | 'paired' | 'unresolved' | 'removed' | 'unmatched';

export interface LiveCorrespondence {
	class: LiveClass;
	historical?: string;
	/** Path/name candidates for a scene without an ID: suggestions only, never a match. */
	suggestions: string[];
	reason?: string;
}
export interface HistoricalCorrespondence {
	class: HistoricalClass;
	live?: string;
	suggestions: string[];
	reason?: string;
}

export interface SceneCorrespondence {
	live: Map<string, LiveCorrespondence>;
	historical: Map<string, HistoricalCorrespondence>;
	/** Observed structure of verified matches: title changes (core title), folder moves and relative order. */
	renamed: string[];
	moved: string[];
	reordered: string[];
	/** Path-level folder changes; null unless both sides are complete. Never proof of chapter lineage. */
	folders: { added: string[]; removed: string[] } | null;
	/** Absence claims are withheld; the reason is disclosed. */
	absenceWithheld: string | null;
}

/** An explicit, per-comparison pairing of two scenes without IDs, chosen by the author. */
export interface ExplicitPair { live: string; historical: string }

const parent = (path: string) => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const fileName = (path: string) => path.slice(path.lastIndexOf('/') + 1);
const coreTitle = (path: string) => collisionKey(stripBinderOrderPrefix(fileName(path)).replace(/\.md$/iu, ''));
const within = (root: string, path: string) => !root || collisionKey(path) === collisionKey(root) || collisionKey(path).startsWith(collisionKey(root) + '/');

function duplicates(ids: (string | null)[]): Set<string> {
	const seen = new Set<string>(), repeated = new Set<string>();
	for (const id of ids) if (id) { if (seen.has(id)) repeated.add(id); else seen.add(id); }
	return repeated;
}

/**
 * `liveComplete` is true when `live` is the whole unfiltered manuscript inventory of the owning project.
 * `liveFolders` (root-relative) enables path-level folder changes for complete comparisons.
 */
export function correspondScenes(live: readonly LiveSceneIdentity[], liveComplete: boolean, capture: CaptureCoverage,
	explicit: readonly ExplicitPair[] = [], liveFolders: readonly string[] = []): SceneCorrespondence {
	const liveIds = live.map(scene => scene.id.kind === 'valid' ? scene.id.id : null);
	const historicalIds = capture.scenes.map(scene => scene.id.kind === 'valid' ? scene.id.id : null);
	const liveDuplicates = duplicates(liveIds), historicalDuplicates = duplicates(historicalIds);
	const liveById = new Map(live.flatMap(scene => scene.id.kind === 'valid' && !liveDuplicates.has(scene.id.id) ? [[scene.id.id, scene] as const] : []));
	const historicalById = new Map(capture.scenes.flatMap(scene => scene.id.kind === 'valid' && !historicalDuplicates.has(scene.id.id) ? [[scene.id.id, scene] as const] : []));

	const liveResult = new Map<string, LiveCorrespondence>(), historicalResult = new Map<string, HistoricalCorrespondence>();
	const unresolvedLive = live.filter(scene => scene.id.kind !== 'valid' || liveDuplicates.has(scene.id.id));
	const unresolvedHistorical = capture.scenes.filter(scene => scene.id.kind !== 'valid' || historicalDuplicates.has(scene.id.id));
	const complete = capture.scope === 'manuscript';
	const absenceWithheld = !complete ? 'The snapshot does not cover the whole manuscript.'
		: !liveComplete ? 'The current manuscript inventory is incomplete.'
			: unresolvedHistorical.length ? 'Some captured scenes have no usable scene ID.'
				: unresolvedLive.length ? 'Some current scenes have no usable scene ID.' : null;

	// Explicit legacy pairs: one-to-one, only between scenes that both lack an ID, verified present on each side.
	const pairs = new Map<string, string>(), pairedHistorical = new Set<string>();
	for (const pair of explicit) {
		const liveScene = live.find(scene => scene.path === pair.live);
		const historical = capture.scenes.find(scene => scene.relative === pair.historical);
		if (!liveScene || !historical || liveScene.id.kind !== 'missing' || historical.id.kind !== 'missing') continue;
		if (pairs.has(pair.live) || pairedHistorical.has(pair.historical)) continue;
		pairs.set(pair.live, pair.historical); pairedHistorical.add(pair.historical);
	}
	const suggest = (relative: string, candidates: readonly { relative: string }[]) => candidates
		.filter(candidate => collisionKey(candidate.relative) === collisionKey(relative) || coreTitle(candidate.relative) === coreTitle(relative))
		.map(candidate => candidate.relative);
	const missingHistorical = capture.scenes.filter(scene => scene.id.kind === 'missing' && !pairedHistorical.has(scene.relative));
	const missingLive = live.filter(scene => scene.id.kind === 'missing' && !pairs.has(scene.path));
	const covered = (relative: string) => capture.origin === null ? null : within(capture.origin, relative);

	for (const scene of live) {
		const paired = pairs.get(scene.path);
		if (paired !== undefined) { liveResult.set(scene.path, { class: 'paired', historical: paired, suggestions: [], reason: 'Paired by you for this comparison.' }); continue; }
		if (scene.id.kind === 'pending') { liveResult.set(scene.path, { class: 'unresolved', suggestions: [], reason: 'The scene ID is not available yet.' }); continue; }
		if (scene.id.kind === 'malformed') { liveResult.set(scene.path, { class: 'unresolved', suggestions: [], reason: scene.id.message }); continue; }
		if (scene.id.kind === 'missing') {
			const suggestions = suggest(scene.relative, missingHistorical);
			liveResult.set(scene.path, covered(scene.relative) === false ? { class: 'not-covered', suggestions }
				: { class: 'unresolved', suggestions, reason: 'The scene has no ID.' });
			continue;
		}
		if (liveDuplicates.has(scene.id.id)) { liveResult.set(scene.path, { class: 'unresolved', suggestions: [], reason: 'Another current scene has the same ID.' }); continue; }
		if (historicalDuplicates.has(scene.id.id)) { liveResult.set(scene.path, { class: 'unresolved', suggestions: [], reason: 'The snapshot holds this ID more than once.' }); continue; }
		const historical = historicalById.get(scene.id.id);
		if (historical) { liveResult.set(scene.path, { class: 'matched', historical: historical.relative, suggestions: [] }); continue; }
		const inside = covered(scene.relative);
		if (!complete && inside === false) liveResult.set(scene.path, { class: 'not-covered', suggestions: [] });
		else if (!absenceWithheld) liveResult.set(scene.path, { class: 'added', suggestions: [] });
		else liveResult.set(scene.path, { class: 'unmatched', suggestions: [], reason: absenceWithheld });
	}
	for (const scene of capture.scenes) {
		if (pairedHistorical.has(scene.relative)) {
			const livePath = [...pairs].find(([, relative]) => relative === scene.relative)![0];
			historicalResult.set(scene.relative, { class: 'paired', live: livePath, suggestions: [] });
			continue;
		}
		if (scene.id.kind === 'malformed') { historicalResult.set(scene.relative, { class: 'unresolved', suggestions: [], reason: scene.id.message }); continue; }
		if (scene.id.kind === 'missing') {
			historicalResult.set(scene.relative, { class: 'unresolved', suggestions: suggest(scene.relative, missingLive), reason: 'The captured scene has no ID.' });
			continue;
		}
		if (historicalDuplicates.has(scene.id.id)) { historicalResult.set(scene.relative, { class: 'unresolved', suggestions: [], reason: 'The snapshot holds this ID more than once.' }); continue; }
		if (liveDuplicates.has(scene.id.id)) { historicalResult.set(scene.relative, { class: 'unresolved', suggestions: [], reason: 'Several current scenes have this ID.' }); continue; }
		const current = liveById.get(scene.id.id);
		if (current) historicalResult.set(scene.relative, { class: 'matched', live: current.path, suggestions: [] });
		else historicalResult.set(scene.relative, absenceWithheld ? { class: 'unmatched', suggestions: [], reason: absenceWithheld } : { class: 'removed', suggestions: [] });
	}

	// Structure of verified matches. Prefix churn alone is neither a rename nor a move.
	const matches = live.flatMap(scene => {
		const entry = liveResult.get(scene.path);
		return entry?.class === 'matched' ? [{ live: scene, historical: entry.historical! }] : [];
	});
	const renamed = matches.filter(match => coreTitle(match.live.relative) !== coreTitle(match.historical)).map(match => match.live.path);
	const moved = matches.filter(match => collisionKey(parent(match.live.relative)) !== collisionKey(parent(match.historical))).map(match => match.live.path);
	// Relative order of common verified IDs: unmatched scenes are filtered out first.
	const capturedOrder = new Map(capture.scenes.map((scene, index) => [scene.relative, index]));
	const order = matches.map(match => capturedOrder.get(match.historical)!);
	const kept = new Set(increasingIndices(order));
	const reordered = matches.filter((_, index) => !kept.has(index)).map(match => match.live.path);
	const folders = complete && liveComplete ? folderChanges(liveFolders, capture.folders) : null;
	return { live: liveResult, historical: historicalResult, renamed, moved, reordered, folders, absenceWithheld };
}

function increasingIndices(values: number[]): number[] {
	const tails: number[] = [], previous = new Array<number>(values.length).fill(-1);
	for (let index = 0; index < values.length; index++) {
		let low = 0, high = tails.length;
		while (low < high) { const mid = (low + high) >>> 1; if (values[tails[mid]!]! < values[index]!) low = mid + 1; else high = mid; }
		if (low > 0) previous[index] = tails[low - 1]!;
		tails[low] = index;
	}
	const result: number[] = [];
	for (let index = tails.at(-1) ?? -1; index >= 0; index = previous[index]!) result.unshift(index);
	return result;
}

function folderChanges(live: readonly string[], historical: readonly string[]): { added: string[]; removed: string[] } {
	const liveKeys = new Set(live.map(collisionKey)), historicalKeys = new Set(historical.map(collisionKey));
	return {
		added: live.filter(path => !historicalKeys.has(collisionKey(path))),
		removed: historical.filter(path => !liveKeys.has(collisionKey(path))),
	};
}
