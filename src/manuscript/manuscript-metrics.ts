import { computeProseCounts } from '../analysis/analysis';
import { normalizeVisibleText, visibleWords, type VisibleTextOptions } from '../shared/markdown-visible-text';

export interface TextMetric {
	words: number;
	characters: number;
}

export interface ManuscriptMetricSnapshot {
	active: TextMetric;
	activePath: string | null;
	/** Words in the active scene's selected text; null while nothing is selected there. */
	selectedWords: number | null;
	combined: TextMetric;
	loadedScenes: number;
	/** Stacked scenes whose editor could not start: neither loaded nor loading, and left out of every figure. */
	unavailableScenes: number;
	totalScenes: number;
}

const EMPTY_METRIC: TextMetric = { words: 0, characters: 0 };

export function measureText(text: string, options?: VisibleTextOptions): TextMetric {
	const visible = normalizeVisibleText(text, options).text;
	return {
		words: visibleWords(visible).length,
		characters: visible.length,
	};
}

/**
 * Word, character, sentence and paragraph counts of one document, and the fingerprint of its visible prose (absent
 * for a placeholder of an unreadable note).
 */
export interface SceneTextMetrics { words: number; characters: number; sentences: number; paragraphs: number; fingerprint?: string }

/** Bumped if the projection behind `proseFingerprint` ever changes, so older baselines read as unavailable, never as modified. */
export const PROSE_FINGERPRINT_VERSION = 'v1';

/**
 * Revision's comparison basis (D15): a deterministic 64-bit hash of the shared visible-prose projection with
 * whitespace runs collapsed, so reflowing text or double spaces is no change while words and punctuation are. YAML,
 * Markdown syntax, hidden link targets and other non-prose content never reach it (`normalizeVisibleText`).
 */
export function proseFingerprint(visible: string): string {
	const text = visible.replace(/\s+/gu, ' ').trim();
	let h1 = 0xdeadbeef ^ text.length, h2 = 0x41c6ce57 ^ text.length;
	for (let index = 0; index < text.length; index++) {
		const code = text.charCodeAt(index);
		h1 = Math.imul(h1 ^ code, 2654435761);
		h2 = Math.imul(h2 ^ code, 1597334677);
	}
	h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
	h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
	const hex = (value: number) => (value >>> 0).toString(16).padStart(8, '0');
	return `${PROSE_FINGERPRINT_VERSION}:${hex(h2)}${hex(h1)}`;
}

/** The fingerprint of a full document (frontmatter excluded) or of a manuscript editor's body-only buffer; both agree. */
export function documentFingerprint(text: string, options?: VisibleTextOptions): string {
	return proseFingerprint(normalizeVisibleText(text, options).text);
}

/**
 * `measureText` plus sentences and paragraphs, over the same visible text, so `words` always equals
 * `measureText(text).words`. Sentences follow Prose Analysis (`computeProseCounts`); a paragraph is a
 * blank-line-separated block containing at least one word (headings included).
 */
export function measureTextStatistics(text: string): SceneTextMetrics {
	const visible = normalizeVisibleText(text);
	return {
		words: visibleWords(visible.text).length,
		characters: visible.text.length,
		sentences: computeProseCounts(visible).totalSentences,
		paragraphs: visible.text.split(/\n[ \t]*\n/u).filter(block => visibleWords(block).length).length,
		fingerprint: proseFingerprint(visible.text),
	};
}

/** The active scene's status-bar word count: `1,245`, or `1,245 (87)` while text is selected. */
export function activeWordCountLabel(words: number, selectedWords: number | null): string {
	return selectedWords === null ? words.toLocaleString() : `${words.toLocaleString()} (${selectedWords.toLocaleString()})`;
}

/** Maintains manuscript totals with one text measurement per changed scene. */
export class ManuscriptMetrics {
	private paths: string[] = [];
	private selected = new Set<string>();
	private scenes = new Map<string, TextMetric>();
	private combinedWords = 0;
	private combinedCharacters = 0;
	/** Scenes with a non-empty selection, read only when a snapshot needs the active one. */
	private selections = new Map<string, () => string>();
	private unavailable: ReadonlySet<string> = new Set();

	setPaths(paths: string[], buffers: Record<string, string>): void {
		this.paths = [...paths];
		this.selected = new Set(paths);
		this.scenes.clear();
		this.combinedWords = 0;
		this.combinedCharacters = 0;
		for (const path of this.selections.keys()) if (!this.selected.has(path)) this.selections.delete(path);
		for (const path of paths) {
			if (!Object.prototype.hasOwnProperty.call(buffers, path)) continue;
			this.store(path, measureText(buffers[path] ?? '', { bodyOnly: true }));
		}
	}

	update(path: string, text: string): boolean {
		if (!this.selected.has(path)) return false;
		const previous = this.scenes.get(path);
		const next = measureText(text, { bodyOnly: true });
		if (previous?.words === next.words && previous.characters === next.characters) return false;
		if (previous) {
			this.combinedWords -= previous.words;
			this.combinedCharacters -= previous.characters;
		}
		this.store(path, next);
		return true;
	}

	/** A scene's text was withdrawn (its editor failed): it no longer counts as loaded or in the totals. */
	remove(path: string): boolean {
		const previous = this.scenes.get(path);
		if (!previous) return false;
		this.scenes.delete(path);
		this.combinedWords -= previous.words;
		this.combinedCharacters -= previous.characters;
		return true;
	}

	/** The stacked scenes that could not be opened; returns whether the reported count changed. */
	setUnavailable(paths: ReadonlySet<string>): boolean {
		const before = this.unavailableCount();
		this.unavailable = paths;
		return this.unavailableCount() !== before;
	}

	private unavailableCount(): number {
		let count = 0;
		for (const path of this.unavailable) if (this.selected.has(path) && !this.scenes.has(path)) count++;
		return count;
	}

	/**
	 * Record whether a scene has selected text. The reader is called lazily by `snapshot`, so a
	 * drag-selection measures at most once per rendered frame. Returns whether a render is needed.
	 */
	setSelection(path: string, read: (() => string) | null): boolean {
		if (!read) return this.selections.delete(path);
		if (!this.selected.has(path)) return false;
		this.selections.set(path, read);
		return true;
	}

	snapshot(focusedPath: string): ManuscriptMetricSnapshot {
		const activePath = this.selected.has(focusedPath) ? focusedPath : this.paths[0] ?? null;
		const selection = activePath ? this.selections.get(activePath)?.() : undefined;
		return {
			selectedWords: selection ? measureText(selection, { bodyOnly: true }).words : null,
			active: activePath ? this.scenes.get(activePath) ?? EMPTY_METRIC : EMPTY_METRIC,
			activePath,
			combined: { words: this.combinedWords, characters: this.combinedCharacters },
			loadedScenes: this.scenes.size,
			unavailableScenes: this.unavailableCount(),
			totalScenes: this.paths.length,
		};
	}

	private store(path: string, metric: TextMetric): void {
		this.scenes.set(path, metric);
		this.combinedWords += metric.words;
		this.combinedCharacters += metric.characters;
	}
}
