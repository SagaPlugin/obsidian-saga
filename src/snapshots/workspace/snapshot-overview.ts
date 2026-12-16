import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { compareFormatting, compareScene, prepareComparisonInput, type ComparisonBasis, type SceneComparison } from '../snapshot-compare';
import { correspondScenes } from '../snapshot-correspondence';
import type { ComparableVersion, VersionScene } from './snapshot-versions';

/**
 * The workspace's comparison overview (docs/architecture.md › Snapshots workspace): every scene of version A (historical) and version B (a later
 * snapshot or the current manuscript), classified structurally from verified identities and textually from the shared
 * comparison model. Classes are not exclusive; counts say what they count and never turn unknown into zero.
 */
export type StructuralClass = 'added' | 'removed' | 'renamed' | 'moved' | 'reordered' | 'not-covered' | 'unmatched';
export type TextualClass = 'modified' | 'unchanged' | 'unavailable' | 'pending' | 'none';

export interface OverviewRow {
	key: string;
	title: string;
	/** Folder (chapter) path for grouping, from B when present, otherwise from A. */
	folder: string;
	a: VersionScene | null;
	b: VersionScene | null;
	structural: StructuralClass[];
	textual: TextualClass;
	reason?: string;
	comparison?: SceneComparison;
	formatting?: number;
}

export interface Overview {
	rows: OverviewRow[];
	/** Path-level folder changes, only between two complete versions. */
	folders: { added: string[]; removed: string[] } | null;
	absenceWithheld: string | null;
}

const parent = (relative: string) => relative.includes('/') ? relative.slice(0, relative.lastIndexOf('/')) : '';
const sceneTitle = (relative: string) => stripBinderOrderPrefix(relative.slice(relative.lastIndexOf('/') + 1)).replace(/\.md$/iu, '');

export function buildOverview(a: ComparableVersion, b: ComparableVersion): Overview {
	const live = b.scenes.map(scene => ({ path: b.live ? scene.path ?? scene.relative : scene.relative, relative: scene.relative, id: scene.id }));
	const correspondence = correspondScenes(live, b.coverage.scope === 'manuscript', a.coverage, [], b.coverage.folders);
	const rows: OverviewRow[] = [];
	const aByRelative = new Map(a.scenes.map(scene => [scene.relative, scene]));
	const renamed = new Set(correspondence.renamed), moved = new Set(correspondence.moved), reordered = new Set(correspondence.reordered);
	b.scenes.forEach((scene, index) => {
		const key = live[index]!.path, entry = correspondence.live.get(key)!;
		const structural: StructuralClass[] = [];
		const matched = entry.class === 'matched' || entry.class === 'paired';
		if (entry.class === 'added') structural.push('added');
		if (entry.class === 'not-covered') structural.push('not-covered');
		if (entry.class === 'unmatched' || entry.class === 'unresolved') structural.push('unmatched');
		if (renamed.has(key)) structural.push('renamed');
		if (moved.has(key)) structural.push('moved');
		if (reordered.has(key)) structural.push('reordered');
		rows.push({
			key: `b:${scene.relative}`, title: sceneTitle(scene.relative), folder: parent(scene.relative),
			a: matched ? aByRelative.get(entry.historical!) ?? null : null, b: scene, structural,
			textual: matched ? 'pending' : 'none', ...(entry.reason ? { reason: entry.reason } : {}),
		});
	});
	for (const scene of a.scenes) {
		const entry = correspondence.historical.get(scene.relative);
		if (!entry || entry.class === 'matched' || entry.class === 'paired') continue;
		rows.push({
			key: `a:${scene.relative}`, title: sceneTitle(scene.relative), folder: parent(scene.relative), a: scene, b: null,
			structural: [entry.class === 'removed' ? 'removed' : 'unmatched'], textual: 'none', ...(entry.reason ? { reason: entry.reason } : {}),
		});
	}
	return { rows, folders: correspondence.folders, absenceWithheld: correspondence.absenceWithheld };
}

/**
 * Compares the text of every matched pair in small cancellable batches; each finished row is published at once.
 * Formatting changes (RD-16) are counted under the prose basis.
 */
export async function compareOverview(overview: Overview, a: ComparableVersion, b: ComparableVersion, basis: ComparisonBasis,
	signal: AbortSignal, publish: (row: OverviewRow) => void, yieldNow: () => Promise<void> = () => new Promise(resolve => window.setTimeout(resolve, 0))): Promise<boolean> {
	for (const row of overview.rows) {
		if (row.textual !== 'pending' || !row.a || !row.b) continue;
		if (signal.aborted) return false;
		const [old, current] = await Promise.all([a.read(row.a), b.read(row.b)]);
		if (signal.aborted) return false;
		if (old.status === 'unavailable' || current.status === 'unavailable') {
			row.textual = 'unavailable';
			row.reason = old.status === 'unavailable' ? old.reason : current.status === 'unavailable' ? current.reason : undefined;
		} else {
			const comparison = compareScene(prepareComparisonInput(old.body, basis), prepareComparisonInput(current.body, basis));
			row.comparison = comparison;
			row.textual = comparison.status === 'unavailable' ? 'unavailable' : comparison.status === 'identical' ? 'unchanged' : 'modified';
			if (basis === 'prose' && comparison.status !== 'unavailable') {
				row.formatting = compareFormatting(comparison, prepareComparisonInput(old.body, 'markdown'), prepareComparisonInput(current.body, 'markdown')).length;
				if (row.formatting && row.textual === 'unchanged') row.textual = 'modified';
			}
		}
		publish(row);
		await yieldNow();
	}
	return !signal.aborted;
}

export interface OverviewTotals {
	scenes: number;
	counts: Record<StructuralClass | Exclude<TextualClass, 'none'>, number>;
	/** Words in compared pairs only; null until any pair is compared. */
	oldWords: number | null;
	newWords: number | null;
}

export function overviewTotals(overview: Overview): OverviewTotals {
	const counts = { added: 0, removed: 0, renamed: 0, moved: 0, reordered: 0, 'not-covered': 0, unmatched: 0, modified: 0, unchanged: 0, unavailable: 0, pending: 0 };
	let oldWords: number | null = null, newWords: number | null = null;
	for (const row of overview.rows) {
		for (const cls of row.structural) counts[cls]++;
		if (row.textual !== 'none') counts[row.textual]++;
		const comparison = row.comparison;
		if (comparison && comparison.status !== 'unavailable') {
			oldWords = (oldWords ?? 0) + comparison.oldWords;
			newWords = (newWords ?? 0) + comparison.newWords;
		}
	}
	return { scenes: overview.rows.length, counts, oldWords, newWords };
}
