import { measureText } from '../manuscript/manuscript-metrics';
import { isCutChapter } from '../manuscript/manuscript-exclusion';

export interface BinderStructureNode {
	path: string;
	isFolder: boolean;
}

export interface BinderStructureCounts {
	/** Folders with no subfolder — the deepest grouping level, so Acts holding Chapters are not counted. */
	chapters: number;
	scenes: number;
}

/**
 * Chapter and Scene counts for the Binder header, derived from the already-built Binder cache. Cut items
 * (`cut`, see `manuscript/manuscript-exclusion.ts`) are left out: cut scenes, cut folders, and folders whose
 * own scenes are all cut.
 */
export function binderStructureCounts(nodes: readonly BinderStructureNode[], cut: (path: string) => boolean = () => false): BinderStructureCounts {
	const folders = new Set<string>();
	const parentsOfFolders = new Set<string>();
	const ownScenes = new Map<string, string[]>();
	let scenes = 0;
	for (const node of nodes) {
		const slash = node.path.lastIndexOf('/');
		if (node.isFolder) {
			folders.add(node.path);
			if (slash > 0) parentsOfFolders.add(node.path.slice(0, slash));
			continue;
		}
		if (!cut(node.path)) scenes++;
		if (slash > 0) {
			const parent = node.path.slice(0, slash);
			ownScenes.set(parent, [...ownScenes.get(parent) ?? [], node.path]);
		}
	}
	let chapters = 0;
	// An empty folder still counts unless it is cut itself; a folder with scenes follows the cut Chapter rule.
	for (const folder of folders) if (!parentsOfFolders.has(folder) && !cut(folder) && !isCutChapter(cut, folder, ownScenes.get(folder) ?? [])) chapters++;
	return { chapters, scenes };
}

export interface BinderStatsLabel {
	/** "4,832 words", or null until counted. */
	words: string | null;
	/** ["8 chapters", "12 scenes"]; chapters are omitted when there are none. */
	structure: string[];
}

/** Compact header statistics: the word total on its own line, then chapter and scene counts together. */
export function binderStatsLabel(counts: BinderStructureCounts, words: number | null): BinderStatsLabel {
	const plural = (count: number, singular: string) => `${count.toLocaleString()} ${singular}${count === 1 ? '' : 's'}`;
	const structure: string[] = [];
	if (counts.chapters) structure.push(plural(counts.chapters, 'chapter'));
	structure.push(plural(counts.scenes, 'scene'));
	return { words: words === null ? null : plural(words, 'word'), structure };
}

export interface SceneWordSource {
	path: string;
	mtime: number;
	size: number;
	read: () => Promise<string>;
}

/**
 * Project body word total (frontmatter excluded, the manuscript metrics' `measureText`), cached per Scene and
 * invalidated by mtime/size, so a recount after one save reads only the changed note.
 */
export class SceneWordCounter {
	private words = new Map<string, { mtime: number; size: number; words: number }>();

	async total(sources: readonly SceneWordSource[], isCurrent: () => boolean = () => true): Promise<number | null> {
		const counts = await this.counts(sources, isCurrent);
		if (!counts) return null;
		let total = 0;
		for (const words of counts.values()) total += words;
		return total;
	}

	/** Per-Scene body word counts by path (the Scene overview's Word count), from the same cache and rule as `total`. */
	async counts(sources: readonly SceneWordSource[], isCurrent: () => boolean = () => true): Promise<Map<string, number> | null> {
		const counts = new Map<string, number>();
		for (const source of sources) {
			const cached = this.words.get(source.path);
			if (cached && cached.mtime === source.mtime && cached.size === source.size) {
				counts.set(source.path, cached.words);
				continue;
			}
			const words = measureText(await source.read()).words;
			if (!isCurrent()) return null;
			this.words.set(source.path, { mtime: source.mtime, size: source.size, words });
			counts.set(source.path, words);
		}
		const tracked = new Set(sources.map(source => source.path));
		for (const path of this.words.keys()) if (!tracked.has(path)) this.words.delete(path);
		return counts;
	}

	clear(): void {
		this.words.clear();
	}
}

/** Splits per-Scene counts into the manuscript total (active scenes) and the words of cut scenes. */
export function splitCutWords(counts: ReadonlyMap<string, number>, cut: (path: string) => boolean): { active: number; cut: number } {
	let active = 0, cutWords = 0;
	for (const [path, words] of counts) {
		if (cut(path)) cutWords += words;
		else active += words;
	}
	return { active, cut: cutWords };
}
