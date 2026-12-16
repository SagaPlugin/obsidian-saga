// Editorial analysis over the shared visible text: one positioned pass per scene, composable per-scene
// counts for Metrics, and the Prose report and Echo occurrence models. Pure: no Obsidian or DOM access.
// Every position is a UTF-16 offset into the scene's visible text, so callers map it back to exact source.
import { estimateSyllables, isCommonWord, nonAdverbs, prepareEchoes, type EchoTokens, type NoteProseResults, type PreparedEchoes } from './analysis';
import { SENTENCE_PATTERN, dialogueRanges, filterWordRanges, showVsTellRanges, wordWatcherRanges, type RuleSettings } from './analysis-rules';
import { SENSORY_CATEGORIES, SPEECH_VERB_FORMS, isContraction, sensoryCategories, type SensoryCategory, type SpeechVerbForm } from './editorial-lexicon';
import { visibleWordTokens } from '../shared/markdown-visible-text';

/** All prose, or only the text inside / outside the shared dialogue recognizer (double quotes, or single per D2). */
export type ProseFilter = 'all' | 'narration' | 'dialogue';
/** Sentence/paragraph class from its words: all narration, all dialogue, or both. */
export type SegmentClass = 'narration' | 'dialogue' | 'mixed';

export interface SegmentPart {
	from: number; to: number;
	/** First token index and exclusive end token index. */
	first: number; end: number;
	cls: SegmentClass;
}
export interface SentencePart extends SegmentPart { question: boolean; exclamation: boolean; }

/** One scene's positioned words, sentences, lines and dialogue passages; computed once per text. */
export interface SceneParts {
	readonly text: string;
	/** Lower-case visible words; `fold` additionally folds typographic apostrophes. */
	readonly lower: readonly string[];
	readonly from: Int32Array;
	readonly to: Int32Array;
	readonly sentenceOf: Int32Array;
	readonly inDialogue: Uint8Array;
	readonly sentences: readonly SentencePart[];
	readonly paragraphs: readonly SegmentPart[];
	readonly dialogue: readonly SegmentPart[];
}

export const fold = (word: string): string => word.includes('’') ? word.replace(/’/g, "'") : word;

/** Assign `count` ordered tokens to ordered, disjoint ranges in one forward sweep. */
function* assign(from: Int32Array, ranges: Iterable<{ from: number; to: number; match: string }>): Generator<{ from: number; to: number; first: number; end: number; match: string }> {
	let token = 0;
	for (const range of ranges) {
		while (token < from.length && from[token]! < range.from) token++;
		const first = token;
		while (token < from.length && from[token]! < range.to) token++;
		yield { ...range, first, end: token };
	}
}

const matches = (text: string, pattern: RegExp) => [...text.matchAll(pattern)].map(match => ({ from: match.index, to: match.index + match[0].length, match: match[0] }));

export function parseScene(text: string): SceneParts {
	const tokens = visibleWordTokens(text);
	const count = tokens.length;
	const lower = tokens.map(token => token.word.toLowerCase());
	const from = new Int32Array(count), to = new Int32Array(count);
	tokens.forEach((token, index) => { from[index] = token.from; to[index] = token.to; });
	const inDialogue = new Uint8Array(count);
	const dialogue: SegmentPart[] = [];
	for (const range of assign(from, dialogueRanges(text).map(range => ({ ...range, match: text.slice(range.from, range.to) })))) {
		let end = range.first;
		while (end < range.end && to[end]! <= range.to) inDialogue[end++] = 1;
		dialogue.push({ from: range.from, to: range.to, first: range.first, end, cls: 'dialogue' });
	}
	const prefix = new Int32Array(count + 1);
	for (let index = 0; index < count; index++) prefix[index + 1] = prefix[index]! + inDialogue[index]!;
	const classOf = (first: number, end: number): SegmentClass => {
		const spoken = prefix[end]! - prefix[first]!;
		return spoken === 0 ? 'narration' : spoken === end - first ? 'dialogue' : 'mixed';
	};
	const sentenceOf = new Int32Array(count).fill(-1);
	const sentences: SentencePart[] = [];
	for (const range of assign(from, matches(text, SENTENCE_PATTERN))) {
		if (range.end === range.first) continue;
		const tail = /[.!?\n]*$/.exec(range.match)?.[0] ?? '';
		for (let index = range.first; index < range.end; index++) sentenceOf[index] = sentences.length;
		sentences.push({ from: range.from, to: range.to, first: range.first, end: range.end, cls: classOf(range.first, range.end),
			question: tail.includes('?'), exclamation: tail.includes('!') });
	}
	const paragraphs: SegmentPart[] = [];
	for (const range of assign(from, matches(text, /[^\n]+/g))) {
		if (range.end > range.first) paragraphs.push({ from: range.from, to: range.to, first: range.first, end: range.end, cls: classOf(range.first, range.end) });
	}
	return { text, lower, from, to, sentenceOf, inDialogue, sentences, paragraphs, dialogue: dialogue.filter(part => part.end > part.first) };
}

const tokenMatches = (parts: SceneParts, index: number, filter: ProseFilter): boolean =>
	filter === 'all' || (parts.inDialogue[index] === 1) === (filter === 'dialogue');
const segmentMatches = (segment: SegmentPart, filter: ProseFilter): boolean => filter === 'all' || segment.cls === filter;

// ---------------------------------------------------------------------------------------------------------
// Metrics

export interface LengthSpan { from: number; to: number; words: number; }

/** Settings-independent per-scene counts; combined by summing counts, never percentages. */
export interface SceneMetricCounts {
	words: number;
	syllables: number;
	polysyllabic: number;
	sentences: number; sentenceWords: number; sentenceSquares: number;
	sentenceLengths: Map<number, number>;
	paragraphs: number; paragraphWords: number;
	paragraphLengths: Map<number, number>;
	longestSentence: LengthSpan | null;
	longestParagraph: LengthSpan | null;
	questions: number; exclamations: number;
	dialoguePassages: number; dialoguePassageWords: number;
	starterSentences: number;
	emDashes: number; ellipses: number; semicolons: number; contractions: number;
}

/** Counts of the existing highlighting rules over the whole scene. */
export interface SceneRuleCounts { adverbs: number; forbidden: number; filterWords: number; showVsTell: number; }
/** Sum of within-window distinct proportions and the number of windows, for one window length. */
export interface SceneMattr { sum: number; windows: number; }

export function sceneMetricCounts(parts: SceneParts): SceneMetricCounts {
	const counts: SceneMetricCounts = {
		words: parts.lower.length, syllables: 0, polysyllabic: 0,
		sentences: 0, sentenceWords: 0, sentenceSquares: 0, sentenceLengths: new Map(),
		paragraphs: 0, paragraphWords: 0, paragraphLengths: new Map(),
		longestSentence: null, longestParagraph: null,
		questions: 0, exclamations: 0, dialoguePassages: 0, dialoguePassageWords: 0, starterSentences: 0,
		emDashes: 0, ellipses: 0, semicolons: 0, contractions: 0,
	};
	for (const word of parts.lower) {
		const syllables = estimateSyllables(word);
		counts.syllables += syllables;
		if (syllables >= 3) counts.polysyllabic++;
		if (isContraction(fold(word))) counts.contractions++;
	}
	for (const sentence of parts.sentences) {
		const words = sentence.end - sentence.first;
		counts.sentences++; counts.sentenceWords += words; counts.sentenceSquares += words * words;
		counts.sentenceLengths.set(words, (counts.sentenceLengths.get(words) ?? 0) + 1);
		if (!counts.longestSentence || words > counts.longestSentence.words) counts.longestSentence = { from: sentence.from, to: sentence.to, words };
		if (sentence.question) counts.questions++;
		if (sentence.exclamation) counts.exclamations++;
	}
	for (const paragraph of parts.paragraphs) {
		const words = paragraph.end - paragraph.first;
		counts.paragraphs++; counts.paragraphWords += words;
		counts.paragraphLengths.set(words, (counts.paragraphLengths.get(words) ?? 0) + 1);
		if (!counts.longestParagraph || words > counts.longestParagraph.words) counts.longestParagraph = { from: paragraph.from, to: paragraph.to, words };
	}
	for (const passage of parts.dialogue) { counts.dialoguePassages++; counts.dialoguePassageWords += passage.end - passage.first; }
	counts.starterSentences = starterClusters(parts, 'all').sentences.reduce((sum, cluster) => sum + cluster.members.length, 0);
	counts.emDashes = (parts.text.match(/—|--/g) ?? []).length;
	counts.ellipses = (parts.text.match(/…|\.{3,}/g) ?? []).length;
	counts.semicolons = (parts.text.match(/;/g) ?? []).length;
	return counts;
}

export function sceneRuleCounts(parts: SceneParts, settings: RuleSettings): SceneRuleCounts {
	const watcher = wordWatcherRanges(parts.text, settings);
	return {
		adverbs: watcher.filter(range => range.kind === 'adverb').length,
		forbidden: watcher.filter(range => range.kind === 'forbidden').length,
		filterWords: filterWordRanges(parts.text, settings).length,
		showVsTell: showVsTellRanges(parts.text, settings).length,
	};
}

/** Moving-window type–token ratio over windows wholly inside this scene (D3). */
export function sceneMattr(parts: SceneParts, window: number): SceneMattr {
	const words = parts.lower.map(fold);
	if (window < 1 || words.length < window) return { sum: 0, windows: 0 };
	const counts = new Map<string, number>();
	let distinct = 0, sum = 0;
	for (let index = 0; index < words.length; index++) {
		const word = words[index]!;
		const count = counts.get(word) ?? 0;
		if (!count) distinct++;
		counts.set(word, count + 1);
		if (index >= window) {
			const leaving = words[index - window]!, left = counts.get(leaving)! - 1;
			if (left) counts.set(leaving, left); else { counts.delete(leaving); distinct--; }
		}
		if (index >= window - 1) sum += distinct / window;
	}
	return { sum, windows: words.length - window + 1 };
}

export interface ScenePosition { path: string; from: number; to: number; words: number; }

export interface MetricsInput {
	path: string;
	counts: SceneMetricCounts;
	rules: SceneRuleCounts;
	mattr: SceneMattr;
}

export interface MetricsOptions {
	sentenceShortMax: number; sentenceMedMax: number; paragraphMedMax: number;
	wordsPerMinute: number; mattrWindow: number;
}

/** Combined Metrics. `null` marks an undefined value (no sentences, no windows), distinct from zero. */
export interface EditorialMetrics {
	words: number;
	prose: NoteProseResults;
	readingMinutes: number;
	wordsPerMinute: number;
	polysyllabicPercent: number | null;
	syllablesPerWord: number | null;
	sentences: number;
	medianSentence: number | null;
	sentenceDeviation: number | null;
	shortSentencePercent: number | null;
	longSentencePercent: number | null;
	paragraphs: number;
	averageParagraph: number | null;
	longParagraphPercent: number | null;
	longestSentence: ScenePosition | null;
	longestParagraph: ScenePosition | null;
	uniqueWords: number;
	singleUseWords: number;
	mattr: number | null;
	mattrWindow: number;
	commonPercent: number | null;
	dialoguePassages: number;
	averageDialoguePassage: number | null;
	adverbsPer1000: number | null;
	filterWordsPer1000: number | null;
	showVsTellPer1000: number | null;
	forbidden: number;
	repeatedStarterPercent: number | null;
	questionPercent: number | null;
	exclamationPercent: number | null;
	emDashesPer1000: number | null;
	ellipsesPer1000: number | null;
	semicolonsPer1000: number | null;
	contractionsPer1000: number | null;
}

const round1 = (value: number): number => Math.round(value * 10) / 10;
const percent = (part: number, whole: number): number | null => whole ? round1(part / whole * 100) : null;
const per1000 = (part: number, words: number): number | null => words ? round1(part / words * 1000) : null;

function median(lengths: Map<number, number>, total: number): number | null {
	if (!total) return null;
	const sorted = [...lengths.entries()].sort(([a], [b]) => a - b);
	const valueAt = (rank: number): number => {
		let seen = 0;
		for (const [length, count] of sorted) { seen += count; if (rank < seen) return length; }
		return sorted[sorted.length - 1]![0];
	};
	return total % 2 ? valueAt((total - 1) / 2) : (valueAt(total / 2 - 1) + valueAt(total / 2)) / 2;
}

function countWhere(lengths: Map<number, number>, test: (length: number) => boolean): number {
	let result = 0;
	for (const [length, count] of lengths) if (test(length)) result += count;
	return result;
}

export function combineMetrics(inputs: readonly MetricsInput[], prose: NoteProseResults, options: MetricsOptions): EditorialMetrics {
	const sentenceLengths = new Map<number, number>(), paragraphLengths = new Map<number, number>();
	const sums = { words: 0, syllables: 0, polysyllabic: 0, sentences: 0, sentenceWords: 0, sentenceSquares: 0, paragraphs: 0, paragraphWords: 0,
		questions: 0, exclamations: 0, dialoguePassages: 0, dialoguePassageWords: 0, starterSentences: 0,
		emDashes: 0, ellipses: 0, semicolons: 0, contractions: 0, adverbs: 0, forbidden: 0, filterWords: 0, showVsTell: 0,
		mattrSum: 0, mattrWindows: 0 };
	let longestSentence: ScenePosition | null = null, longestParagraph: ScenePosition | null = null;
	for (const { path, counts, rules, mattr } of inputs) {
		for (const key of ['words', 'syllables', 'polysyllabic', 'sentences', 'sentenceWords', 'sentenceSquares', 'paragraphs', 'paragraphWords', 'questions',
			'exclamations', 'dialoguePassages', 'dialoguePassageWords', 'starterSentences', 'emDashes', 'ellipses', 'semicolons', 'contractions'] as const) {
			sums[key] += counts[key];
		}
		for (const key of ['adverbs', 'forbidden', 'filterWords', 'showVsTell'] as const) sums[key] += rules[key];
		sums.mattrSum += mattr.sum; sums.mattrWindows += mattr.windows;
		for (const [length, count] of counts.sentenceLengths) sentenceLengths.set(length, (sentenceLengths.get(length) ?? 0) + count);
		for (const [length, count] of counts.paragraphLengths) paragraphLengths.set(length, (paragraphLengths.get(length) ?? 0) + count);
		if (counts.longestSentence && (!longestSentence || counts.longestSentence.words > longestSentence.words)) longestSentence = { path, ...counts.longestSentence };
		if (counts.longestParagraph && (!longestParagraph || counts.longestParagraph.words > longestParagraph.words)) longestParagraph = { path, ...counts.longestParagraph };
	}
	// Vocabulary counts come from the existing frequency registry, with typographic apostrophes folded.
	const folded = new Map<string, number>();
	let commonOccurrences = 0;
	for (const [word, count] of prose.allWordFreq) {
		const key = fold(word);
		folded.set(key, (folded.get(key) ?? 0) + count);
		if (isCommonWord(word)) commonOccurrences += count;
	}
	const registryWords = prose.allWordFreq.reduce((sum, [, count]) => sum + count, 0);
	const { words, sentences, paragraphs } = sums;
	const mean = sentences ? sums.sentenceWords / sentences : 0;
	return {
		words, prose,
		readingMinutes: words / options.wordsPerMinute,
		wordsPerMinute: options.wordsPerMinute,
		polysyllabicPercent: percent(sums.polysyllabic, words),
		syllablesPerWord: words ? Math.round(sums.syllables / words * 100) / 100 : null,
		sentences,
		medianSentence: median(sentenceLengths, sentences),
		sentenceDeviation: sentences ? round1(Math.sqrt(Math.max(0, sums.sentenceSquares / sentences - mean * mean))) : null,
		shortSentencePercent: percent(countWhere(sentenceLengths, length => length <= options.sentenceShortMax), sentences),
		longSentencePercent: percent(countWhere(sentenceLengths, length => length > options.sentenceMedMax), sentences),
		paragraphs,
		averageParagraph: paragraphs ? round1(sums.paragraphWords / paragraphs) : null,
		longParagraphPercent: percent(countWhere(paragraphLengths, length => length > options.paragraphMedMax), paragraphs),
		longestSentence, longestParagraph,
		uniqueWords: folded.size,
		singleUseWords: [...folded.values()].filter(count => count === 1).length,
		mattr: sums.mattrWindows ? Math.round(sums.mattrSum / sums.mattrWindows * 1000) / 1000 : null,
		mattrWindow: options.mattrWindow,
		commonPercent: percent(commonOccurrences, registryWords),
		dialoguePassages: sums.dialoguePassages,
		averageDialoguePassage: sums.dialoguePassages ? round1(sums.dialoguePassageWords / sums.dialoguePassages) : null,
		adverbsPer1000: per1000(sums.adverbs, words),
		filterWordsPer1000: per1000(sums.filterWords, words),
		showVsTellPer1000: per1000(sums.showVsTell, words),
		forbidden: sums.forbidden,
		repeatedStarterPercent: percent(sums.starterSentences, sentences),
		questionPercent: percent(sums.questions, sentences),
		exclamationPercent: percent(sums.exclamations, sentences),
		emDashesPer1000: per1000(sums.emDashes, words),
		ellipsesPer1000: per1000(sums.ellipses, words),
		semicolonsPer1000: per1000(sums.semicolons, words),
		contractionsPer1000: per1000(sums.contractions, words),
	};
}

// ---------------------------------------------------------------------------------------------------------
// Occurrences shared by the Prose reports and Echo Finder

export interface SceneRef { path: string; parts: SceneParts; }

/** One exact visible-text occurrence with a context excerpt; revealed and revalidated on the live surface. */
export interface Occurrence {
	path: string;
	from: number;
	to: number;
	/** The visible text expected at `from`–`to` when revealed. */
	text: string;
	/** A context excerpt (the occurrence's sentence, clipped) and the occurrence's bounds inside it. */
	context: string;
	contextFrom: number;
	contextTo: number;
	/** Whether the excerpt was clipped before / after. */
	clippedStart: boolean;
	clippedEnd: boolean;
}

const CONTEXT_RADIUS = 70;

export function occurrence(scene: SceneRef, from: number, to: number): Occurrence {
	const { parts } = scene;
	let low = 0, high = parts.sentences.length;
	while (low < high) { const mid = (low + high) >>> 1; if (parts.sentences[mid]!.to <= from) low = mid + 1; else high = mid; }
	const sentence = parts.sentences[low];
	const sentenceFrom = sentence && sentence.from <= from ? sentence.from : from;
	const sentenceTo = sentence && sentence.to >= to ? sentence.to : to;
	let start = Math.max(sentenceFrom, from - CONTEXT_RADIUS), end = Math.min(sentenceTo, to + CONTEXT_RADIUS);
	while (start < from && /\s/.test(parts.text[start]!)) start++;
	while (end > to && /\s/.test(parts.text[end - 1]!)) end--;
	return {
		path: scene.path, from, to, text: parts.text.slice(from, to),
		context: parts.text.slice(start, end), contextFrom: from - start, contextTo: to - start,
		clippedStart: start > sentenceFrom && /\S/.test(parts.text.slice(sentenceFrom, start)),
		clippedEnd: end < sentenceTo && /\S/.test(parts.text.slice(end, sentenceTo)),
	};
}

const tokenOccurrence = (scene: SceneRef, first: number, last: number): Occurrence =>
	occurrence(scene, scene.parts.from[first]!, scene.parts.to[last]!);

// ---------------------------------------------------------------------------------------------------------
// Prose: Vocabulary

/** Word frequencies under a narration/dialogue filter (the unfiltered list is the existing registry). */
export function filteredFrequencies(scenes: readonly SceneRef[], filter: Exclude<ProseFilter, 'all'>): [string, number][] {
	const counts = new Map<string, number>();
	for (const { parts } of scenes) {
		parts.lower.forEach((word, index) => { if (tokenMatches(parts, index, filter)) counts.set(word, (counts.get(word) ?? 0) + 1); });
	}
	return [...counts.entries()].sort(([, a], [, b]) => b - a);
}

/** Occurrences of one lower-case word in manuscript order, up to `limit`. */
export function wordOccurrences(scenes: readonly SceneRef[], word: string, filter: ProseFilter, limit: number): { occurrences: Occurrence[]; total: number } {
	const occurrences: Occurrence[] = [];
	let total = 0;
	const key = fold(word);
	for (const scene of scenes) {
		scene.parts.lower.forEach((candidate, index) => {
			if (fold(candidate) !== key || !tokenMatches(scene.parts, index, filter)) return;
			total++;
			if (occurrences.length < limit) occurrences.push(tokenOccurrence(scene, index, index));
		});
	}
	return { occurrences, total };
}

// ---------------------------------------------------------------------------------------------------------
// Prose: Sentence starters

export interface StarterCluster { word: string; scene: number; members: number[]; }
export interface StarterFrequency { opening: string; count: number; percent: number; }
export interface StarterReport {
	eligible: number;
	paragraphsEligible: number;
	words: StarterFrequency[];
	phrases: StarterFrequency[];
	paragraphWords: StarterFrequency[];
	clusters: { cluster: StarterCluster; examples: Occurrence[] }[];
	paragraphClusters: { cluster: StarterCluster; examples: Occurrence[] }[];
}

/** D5: the same first word in at least three of five consecutive sentences, or three consecutive paragraphs, within a scene. */
function starterClusters(parts: SceneParts, filter: ProseFilter): { sentences: StarterCluster[]; paragraphs: StarterCluster[] } {
	const firstWords = (segments: readonly SegmentPart[]) => {
		const result: { index: number; word: string }[] = [];
		segments.forEach((segment, index) => { if (segmentMatches(segment, filter)) result.push({ index, word: fold(parts.lower[segment.first]!) }); });
		return result;
	};
	const sentences = firstWords(parts.sentences), paragraphs = firstWords(parts.paragraphs);
	const sentenceClusters: StarterCluster[] = [];
	const positions = new Map<string, number[]>();
	sentences.forEach(({ word }, index) => { const list = positions.get(word); if (list) list.push(index); else positions.set(word, [index]); });
	for (const [word, list] of positions) {
		const member = new Set<number>();
		for (let index = 0; index + 2 < list.length; index++) {
			if (list[index + 2]! - list[index]! <= 4) { member.add(list[index]!); member.add(list[index + 1]!); member.add(list[index + 2]!); }
		}
		let current: number[] = [];
		for (const position of [...member].sort((a, b) => a - b)) {
			if (current.length && position - current[current.length - 1]! > 4) { sentenceClusters.push({ word, scene: 0, members: current }); current = []; }
			current.push(position);
		}
		if (current.length) sentenceClusters.push({ word, scene: 0, members: current });
	}
	const paragraphClusters: StarterCluster[] = [];
	for (let start = 0; start < paragraphs.length;) {
		let end = start + 1;
		while (end < paragraphs.length && paragraphs[end]!.word === paragraphs[start]!.word) end++;
		if (end - start >= 3) paragraphClusters.push({ word: paragraphs[start]!.word, scene: 0, members: Array.from({ length: end - start }, (_, offset) => start + offset) });
		start = end;
	}
	// Members index the filtered sequences; translate back to segment indexes.
	for (const cluster of sentenceClusters) cluster.members = cluster.members.map(member => sentences[member]!.index);
	for (const cluster of paragraphClusters) cluster.members = cluster.members.map(member => paragraphs[member]!.index);
	sentenceClusters.sort((a, b) => a.members[0]! - b.members[0]!);
	return { sentences: sentenceClusters, paragraphs: paragraphClusters };
}

const STARTER_ROWS = 12;

function frequencies(counts: Map<string, number>, total: number): StarterFrequency[] {
	return [...counts.entries()].filter(([, count]) => count > 1).sort(([a, x], [b, y]) => y - x || a.localeCompare(b)).slice(0, STARTER_ROWS)
		.map(([opening, count]) => ({ opening, count, percent: round1(count / total * 100) }));
}

export function starterReport(scenes: readonly SceneRef[], filter: ProseFilter): StarterReport {
	const words = new Map<string, number>(), phrases = new Map<string, number>(), paragraphWords = new Map<string, number>();
	const report: StarterReport = { eligible: 0, paragraphsEligible: 0, words: [], phrases: [], paragraphWords: [], clusters: [], paragraphClusters: [] };
	scenes.forEach((scene, sceneIndex) => {
		const { parts } = scene;
		for (const sentence of parts.sentences) {
			if (!segmentMatches(sentence, filter)) continue;
			report.eligible++;
			const first = fold(parts.lower[sentence.first]!);
			words.set(first, (words.get(first) ?? 0) + 1);
			if (sentence.end - sentence.first > 1) {
				const phrase = `${first} ${fold(parts.lower[sentence.first + 1]!)}`;
				phrases.set(phrase, (phrases.get(phrase) ?? 0) + 1);
			}
		}
		for (const paragraph of parts.paragraphs) {
			if (!segmentMatches(paragraph, filter)) continue;
			report.paragraphsEligible++;
			const first = fold(parts.lower[paragraph.first]!);
			paragraphWords.set(first, (paragraphWords.get(first) ?? 0) + 1);
		}
		const clusters = starterClusters(parts, filter);
		for (const cluster of clusters.sentences) report.clusters.push({ cluster: { ...cluster, scene: sceneIndex },
			examples: cluster.members.map(member => { const sentence = parts.sentences[member]!; return tokenOccurrence(scene, sentence.first, sentence.first); }) });
		for (const cluster of clusters.paragraphs) report.paragraphClusters.push({ cluster: { ...cluster, scene: sceneIndex },
			examples: cluster.members.map(member => { const paragraph = parts.paragraphs[member]!; return tokenOccurrence(scene, paragraph.first, paragraph.first); }) });
	});
	report.words = frequencies(words, report.eligible);
	report.phrases = frequencies(phrases, report.eligible);
	report.paragraphWords = frequencies(paragraphWords, report.paragraphsEligible);
	return report;
}

// ---------------------------------------------------------------------------------------------------------
// Prose: Sentence rhythm

export type RhythmBand = 'short' | 'medium' | 'long';
export interface RhythmSentence { scene: number; index: number; words: number; band: RhythmBand; }
export interface RhythmRun { kind: 'similar' | 'short' | 'long' | 'shift'; members: RhythmSentence[]; example: Occurrence; }
export interface RhythmReport { sentences: RhythmSentence[]; runs: RhythmRun[]; }

/** D5 stretch: at least four consecutive sentences within a two-word band; three-sentence short/long clusters; short↔long shifts. */
export function rhythmReport(scenes: readonly SceneRef[], filter: ProseFilter, shortMax: number, mediumMax: number): RhythmReport {
	const report: RhythmReport = { sentences: [], runs: [] };
	const band = (words: number): RhythmBand => words <= shortMax ? 'short' : words <= mediumMax ? 'medium' : 'long';
	scenes.forEach((scene, sceneIndex) => {
		const sequence: RhythmSentence[] = [];
		scene.parts.sentences.forEach((sentence, index) => {
			if (!segmentMatches(sentence, filter)) return;
			const words = sentence.end - sentence.first;
			sequence.push({ scene: sceneIndex, index, words, band: band(words) });
		});
		report.sentences.push(...sequence);
		const example = (members: RhythmSentence[]): Occurrence => {
			const first = scene.parts.sentences[members[0]!.index]!, last = scene.parts.sentences[members[members.length - 1]!.index]!;
			return occurrence(scene, first.from, last.to);
		};
		let covered = -1;
		for (let start = 0; start < sequence.length; start++) {
			let low = sequence[start]!.words, high = low, end = start + 1;
			while (end < sequence.length) {
				const words = sequence[end]!.words;
				if (Math.max(high, words) - Math.min(low, words) > 2) break;
				low = Math.min(low, words); high = Math.max(high, words); end++;
			}
			if (end - start >= 4 && end - 1 > covered) {
				const members = sequence.slice(start, end);
				report.runs.push({ kind: 'similar', members, example: example(members) });
				covered = end - 1;
			}
		}
		for (const kind of ['short', 'long'] as const) {
			for (let start = 0; start < sequence.length;) {
				let end = start;
				while (end < sequence.length && sequence[end]!.band === kind) end++;
				if (end - start >= 3) { const members = sequence.slice(start, end); report.runs.push({ kind, members, example: example(members) }); }
				start = Math.max(end, start + 1);
			}
		}
		for (let index = 1; index < sequence.length; index++) {
			const pair = [sequence[index - 1]!, sequence[index]!];
			if (pair[0]!.band !== 'medium' && pair[1]!.band !== 'medium' && pair[0]!.band !== pair[1]!.band) {
				report.runs.push({ kind: 'shift', members: pair, example: example(pair) });
			}
		}
	});
	const order = (run: RhythmRun) => run.members[0]!.scene * 1e7 + run.members[0]!.index;
	report.runs.sort((a, b) => order(a) - order(b));
	return report;
}

// ---------------------------------------------------------------------------------------------------------
// Prose: Dialogue

export interface TagFrequency { tag: string; count: number; adverbial: number; }
export interface DialogueReport {
	passages: number;
	passageWords: number;
	longestPassage: { words: number; occurrence: Occurrence } | null;
	tags: TagFrequency[];
	tagOccurrences: Map<string, Occurrence[]>;
	adverbialTags: Occurrence[];
	longSpeeches: { words: number; occurrence: Occurrence }[];
}

/** One recognized tag: its token span (subject and verb), the verb token and its display key ("said", "went on"). */
export interface DialogueTag { first: number; last: number; verb: number; key: string; adverbial: boolean; }

const LONG_SPEECH_WORDS = 100;
const TAG_PRONOUNS = new Set(['he', 'she', 'they', 'i', 'we', 'you', 'it']);
const TAG_DETERMINERS = new Set(['the', 'a', 'an', 'his', 'her', 'my', 'their', 'our', 'your', 'its']);
/** Capitalized words that open a sentence rather than name a speaker. */
const NOT_NAMES = new Set(`the then but and so or nor when as after before now still yet there here this that these those
	what why how who whom where if while with without in on at for from by to of oh ah well no yes not one some all every
	each also even just maybe perhaps suddenly finally later again soon once instead meanwhile`.split(/\s+/).filter(Boolean));
/** Abbreviated titles whose period stays inside a name ("Mr. Smith said"). */
const HONORIFICS = new Set(['mr', 'mrs', 'ms', 'dr', 'st', 'prof', 'sr', 'jr', 'capt', 'lt', 'sgt', 'col', 'gen', 'rev']);

/**
 * Dialogue tags by position and form, never by a speech verb merely appearing nearby:
 * - after a passage: the quotation ends in `,` `?` `!`, a dash or an ellipsis (a final `.` makes what follows an action
 *   beat), then on the same line *subject [adverb] verb* ("Milly responded", "the old man muttered", "Billy's mother
 *   asked") or *verb subject* ("said Billy");
 * - before a passage: *subject [adverb] verb [adverb]* or *verb subject* directly followed by `,` or `:` and the opening
 *   quote ("Billy said, "…"", "She turned and said, "…"").
 * The verb must be a lower-case form from the curated speech-verb lexicon (particle verbs need their particle: "went on").
 * Subjects are pronouns, capitalized names (up to three words, or a possessive name and a noun) or a determiner with
 * one or two words. A tag is adverbial when a lower-case `-ly` adverb (not a known non-adverb, not an adverb exception)
 * stands directly beside the verb or ends the tag. Speakers are never inferred.
 */
export function findDialogueTags(parts: SceneParts, adverbExceptions: readonly string[] = []): DialogueTag[] {
	return scanDialogueTags(parts, adverbExceptions).map(({ subject: _subject, passages: _passages, ...tag }) => tag);
}

/** A recognized tag with its subject's token span (null for "She turned and said") and the passages it stands beside. */
export interface DialogueTagSubject extends DialogueTag { subject: readonly [number, number] | null; passages: readonly number[] }

/**
 * The tags `findDialogueTags` recognizes, each with its subject and the indexes (in `parts.dialogue`) of the passages it
 * belongs to: the passage it follows and/or the one it introduces, so a mid-quote tag belongs to both. Recognition is
 * identical; only Character style sheets read the subjects, to attribute dialogue (D16).
 */
export function dialogueTagSubjects(parts: SceneParts): DialogueTagSubject[] {
	return scanDialogueTags(parts, []);
}

function scanDialogueTags(parts: SceneParts, adverbExceptions: readonly string[]): DialogueTagSubject[] {
	const count = parts.lower.length;
	const word = (index: number): string => fold(parts.lower[index] ?? '');
	const source = (index: number): string => parts.text.slice(parts.from[index], parts.to[index]);
	const capital = (index: number): boolean => /^\p{Lu}/u.test(source(index));
	const narration = (index: number): boolean => index >= 0 && index < count && parts.inDialogue[index] === 0;
	/** Two consecutive narration words separated only by spaces on one line. */
	const joined = (index: number): boolean => {
		if (!narration(index) || !narration(index + 1)) return false;
		const gap = parts.text.slice(parts.to[index], parts.from[index + 1]);
		return /^[ \t]+$/.test(gap) || (/^\.[ \t]+$/.test(gap) && HONORIFICS.has(word(index)));
	};
	const isAdverb = (index: number): boolean => {
		if (!narration(index) || capital(index)) return false;
		const value = word(index);
		return value.length > 3 && /^\p{Ll}+ly$/u.test(value) && !nonAdverbs.has(value) && !adverbExceptions.includes(value);
	};
	const isName = (index: number): boolean => narration(index) && capital(index) && !TAG_PRONOUNS.has(word(index)) && !NOT_NAMES.has(word(index));
	const isPlainWord = (index: number): boolean => narration(index) && !capital(index) && !SPEECH_VERB_FORMS.has(word(index))
		&& !TAG_PRONOUNS.has(word(index)) && !TAG_DETERMINERS.has(word(index));
	/** The last token of a speech verb starting at `index`, or -1. */
	const verbAt = (index: number, forms: readonly SpeechVerbForm['form'][]): number => {
		const form = SPEECH_VERB_FORMS.get(word(index));
		if (!form || !narration(index) || capital(index) || !forms.includes(form.form)) return -1;
		if (!form.particle) return index;
		return joined(index) && word(index + 1) === form.particle ? index + 1 : -1;
	};
	const ALL: SpeechVerbForm['form'][] = ['base', 'present', 'past'], INFLECTED: SpeechVerbForm['form'][] = ['present', 'past'];
	/** Possible last tokens of a subject starting at `index`, longest first. */
	const subjectEnds = (index: number): number[] => {
		if (!narration(index)) return [];
		if (TAG_PRONOUNS.has(word(index))) return [index];
		if (isName(index)) {
			let end = index;
			while (end - index < 2 && joined(end) && isName(end + 1)) end++;
			if (/'s$/.test(word(end))) return joined(end) && isPlainWord(end + 1) ? [end + 1] : [];
			return [end];
		}
		if (TAG_DETERMINERS.has(word(index))) {
			const ends: number[] = [];
			if (joined(index) && isPlainWord(index + 1)) {
				ends.push(index + 1);
				if (joined(index + 1) && isPlainWord(index + 2)) ends.unshift(index + 2);
			}
			return ends;
		}
		return [];
	};
	/** Possible first tokens of a subject ending at `index`, longest first. */
	const subjectStarts = (index: number): number[] => {
		if (!narration(index)) return [];
		if (TAG_PRONOUNS.has(word(index))) return [index];
		if (isName(index)) {
			let start = index;
			while (index - start < 2 && joined(start - 1) && isName(start - 1)) start--;
			return [start];
		}
		if (!isPlainWord(index)) return [];
		const starts: number[] = [];
		for (const start of [index - 2, index - 1]) {
			if (start < 0 || !joined(start) || (start === index - 2 && (!joined(index - 1) || !isPlainWord(index - 1)))) continue;
			if (TAG_DETERMINERS.has(word(start))) starts.push(start);
		}
		if (joined(index - 1) && isName(index - 1) && /'s$/.test(word(index - 1))) starts.push(index - 1);
		return starts;
	};
	const tags = new Map<number, DialogueTag & { subject: readonly [number, number] | null; passages: number[] }>();
	let passageIndex = 0;
	const add = (first: number, verb: number, last: number, adverbial: boolean, subject: readonly [number, number] | null): void => {
		const known = tags.get(verb);
		if (known) { if (!known.passages.includes(passageIndex)) known.passages.push(passageIndex); return; }
		const form = SPEECH_VERB_FORMS.get(word(verb))!;
		const key = form.particle ? `${word(verb)} ${form.particle}` : word(verb);
		const trailing = joined(last) && isAdverb(last + 1);
		tags.set(verb, { first, last: trailing ? last + 1 : last, verb, key, adverbial: adverbial || trailing, subject, passages: [passageIndex] });
	};

	parts.dialogue.forEach((passage, index) => {
		passageIndex = index;
		// After the passage.
		const limit = parts.dialogue[index + 1]?.first ?? count, after = passage.end;
		const inner = parts.text.slice(passage.from + 1, passage.to - 1).trimEnd();
		const continues = !/[.;:]$/.test(inner) || /(?:\.\.\.|…)$/.test(inner);
		if (after < limit && continues && narration(after) && /^[ \t]*,?[ \t]+$/.test(parts.text.slice(passage.to, parts.from[after]))) {
			let found = false;
			for (const end of subjectEnds(after)) {
				if (end >= limit || !joined(end)) continue;
				let verb = end + 1, adverbial = false;
				if (isAdverb(verb) && joined(verb)) { verb++; adverbial = true; }
				const last = verbAt(verb, ALL);
				if (last >= 0 && last < limit) { add(after, verb, last, adverbial, [after, end]); found = true; break; }
			}
			const last = found ? -1 : verbAt(after, INFLECTED);
			if (last >= 0 && joined(last)) {
				const end = subjectEnds(last + 1)[0];
				if (end !== undefined && end < limit) add(after, after, end, false, [last + 1, end]);
			}
		}
		// Before the passage.
		const previous = parts.dialogue[index - 1]?.end ?? 0;
		let end = passage.first - 1;
		if (end < previous || !narration(end) || !/^[ \t]*[,:][ \t]*$/.test(parts.text.slice(parts.to[end], passage.from))) return;
		let adverbial = false;
		if (isAdverb(end) && joined(end - 1)) { end--; adverbial = true; }
		let verb = -1;
		if (end >= 1 && joined(end - 1) && verbAt(end - 1, ALL) === end) verb = end - 1;
		else if (verbAt(end, ALL) === end) verb = end;
		if (verb >= previous && verb >= 0) {
			let subjectEnd = verb - 1;
			if (isAdverb(subjectEnd) && joined(subjectEnd)) { subjectEnd--; adverbial = true; }
			// Before a quotation a base or -s form can be a noun ("the old report", "the notes"): base forms need
			// I/we/you/they, -s forms a pronoun or name; determiner subjects take past forms only.
			const form = SPEECH_VERB_FORMS.get(word(verb))!;
			const start = joined(subjectEnd) ? subjectStarts(subjectEnd).find(value => value >= previous && (form.form === 'past'
				|| (form.form === 'present' ? TAG_PRONOUNS.has(word(value)) || isName(value) : ['i', 'we', 'you', 'they'].includes(word(value))))) : undefined;
			if (start !== undefined) { add(start, verb, passage.first - 1, adverbial, [start, subjectEnd]); return; }
			// "She turned and said, …": a past-tense speech verb after and/then, without its own subject.
			if (form.form === 'past' && joined(verb - 1) && (word(verb - 1) === 'and' || word(verb - 1) === 'then')) add(verb, verb, passage.first - 1, adverbial, null);
			return;
		}
		// Inverted: "said Billy, …".
		for (const start of subjectStarts(end)) {
			if (start - 1 >= previous && joined(start - 1) && verbAt(start - 1, INFLECTED) === start - 1) { add(start - 1, start - 1, passage.first - 1, adverbial, [start, end]); return; }
		}
	});
	return [...tags.values()].sort((a, b) => a.first - b.first);
}

/** Passage statistics, recognized tags (see `findDialogueTags`) and long speeches. Speakers are never inferred. */
export function dialogueReport(scenes: readonly SceneRef[], adverbExceptions: readonly string[]): DialogueReport {
	const report: DialogueReport = { passages: 0, passageWords: 0, longestPassage: null, tags: [], tagOccurrences: new Map(), adverbialTags: [], longSpeeches: [] };
	const counts = new Map<string, TagFrequency>();
	for (const scene of scenes) {
		const { parts } = scene;
		for (const passage of parts.dialogue) {
			const words = passage.end - passage.first;
			report.passages++; report.passageWords += words;
			const found = occurrence(scene, passage.from, passage.to);
			if (!report.longestPassage || words > report.longestPassage.words) report.longestPassage = { words, occurrence: found };
			if (words > LONG_SPEECH_WORDS) report.longSpeeches.push({ words, occurrence: found });
		}
		for (const tag of findDialogueTags(parts, adverbExceptions)) {
			const entry = counts.get(tag.key) ?? { tag: tag.key, count: 0, adverbial: 0 };
			entry.count++;
			counts.set(tag.key, entry);
			const found = tokenOccurrence(scene, tag.first, tag.last);
			const list = report.tagOccurrences.get(tag.key) ?? [];
			list.push(found); report.tagOccurrences.set(tag.key, list);
			if (tag.adverbial) { entry.adverbial++; report.adverbialTags.push(found); }
		}
	}
	report.tags = [...counts.values()].sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
	return report;
}

// ---------------------------------------------------------------------------------------------------------
// Prose: Sensory language

export interface SensoryReport {
	words: number;
	categories: { category: SensoryCategory; count: number; per1000: number | null; top: [string, number][] }[];
}

export function sensoryReport(scenes: readonly SceneRef[], filter: ProseFilter): SensoryReport {
	const counts = new Map<SensoryCategory, Map<string, number>>(SENSORY_CATEGORIES.map(category => [category, new Map()]));
	let words = 0;
	for (const { parts } of scenes) {
		parts.lower.forEach((lower, index) => {
			if (!tokenMatches(parts, index, filter)) return;
			words++;
			const word = fold(lower);
			for (const category of sensoryCategories(word)) {
				const map = counts.get(category)!;
				map.set(word, (map.get(word) ?? 0) + 1);
			}
		});
	}
	return {
		words,
		categories: SENSORY_CATEGORIES.map(category => {
			const entries = [...counts.get(category)!.entries()].sort(([a, x], [b, y]) => y - x || a.localeCompare(b));
			const count = entries.reduce((sum, [, value]) => sum + value, 0);
			return { category, count, per1000: per1000(count, words), top: entries.slice(0, 10) };
		}),
	};
}

/** Occurrences of the words of one sensory category, up to `limit`. */
export function sensoryOccurrences(scenes: readonly SceneRef[], category: SensoryCategory, filter: ProseFilter, limit: number): { occurrences: Occurrence[]; total: number } {
	const occurrences: Occurrence[] = [];
	let total = 0;
	for (const scene of scenes) {
		scene.parts.lower.forEach((lower, index) => {
			if (!tokenMatches(scene.parts, index, filter) || !sensoryCategories(fold(lower)).includes(category)) return;
			total++;
			if (occurrences.length < limit) occurrences.push(tokenOccurrence(scene, index, index));
		});
	}
	return { occurrences, total };
}

// ---------------------------------------------------------------------------------------------------------
// Echo Finder: Words

export type EchoMode = 'nearby' | 'all';
export interface EchoWord { word: string; count: number; total: number; }

/** Echo Finder's eligible words: longer than one letter and not a common function word (existing rule). */
const echoEligible = (word: string): boolean => word.length > 1 && !isCommonWord(word);

/** The existing Nearby tokenization of one scene, with words outside the filtered region removed. */
export function filteredEchoTokens(parts: SceneParts, filter: Exclude<ProseFilter, 'all'>): EchoTokens {
	return {
		sentences: parts.sentences.map(sentence => parts.text.slice(sentence.from, sentence.to)),
		sentenceWords: parts.sentences.map(sentence => {
			const words: string[] = [];
			for (let index = sentence.first; index < sentence.end; index++) {
				if (tokenMatches(parts, index, filter) && echoEligible(parts.lower[index]!)) words.push(parts.lower[index]!);
			}
			return words;
		}),
	};
}
export const prepareFilteredEchoes = (parts: SceneParts, filter: Exclude<ProseFilter, 'all'>): PreparedEchoes => prepareEchoes(filteredEchoTokens(parts, filter));

/** All occurrences: eligible words occurring at least twice on the surface, by count. */
export function allWordEchoes(scenes: readonly SceneRef[], filter: ProseFilter): EchoWord[] {
	const counts = new Map<string, number>();
	for (const { parts } of scenes) {
		parts.lower.forEach((word, index) => {
			if (parts.sentenceOf[index]! >= 0 && echoEligible(word) && tokenMatches(parts, index, filter)) counts.set(word, (counts.get(word) ?? 0) + 1);
		});
	}
	return [...counts.entries()].filter(([, count]) => count > 1).sort(([a, x], [b, y]) => y - x || a.localeCompare(b))
		.map(([word, count]) => ({ word, count, total: count }));
}

/**
 * Occurrences of one echo word. Nearby lists the occurrences that repeat within two sentences of another
 * (the existing proximity, continuous across scene boundaries); All lists every occurrence.
 */
export function echoWordOccurrences(scenes: readonly SceneRef[], word: string, mode: EchoMode, filter: ProseFilter, limit: number): { occurrences: Occurrence[]; total: number } {
	const hits: { scene: SceneRef; token: number; sentence: number }[] = [];
	let offset = 0;
	for (const scene of scenes) {
		const { parts } = scene;
		parts.lower.forEach((candidate, index) => {
			if (candidate === word && parts.sentenceOf[index]! >= 0 && tokenMatches(parts, index, filter)) hits.push({ scene, token: index, sentence: offset + parts.sentenceOf[index]! });
		});
		offset += parts.sentences.length;
	}
	const sentences = new Set(hits.map(hit => hit.sentence));
	const selected = mode === 'all' ? hits : hits.filter(hit => [1, 2].some(distance => sentences.has(hit.sentence - distance) || sentences.has(hit.sentence + distance)));
	return { occurrences: selected.slice(0, limit).map(hit => tokenOccurrence(hit.scene, hit.token, hit.token)), total: selected.length };
}

// ---------------------------------------------------------------------------------------------------------
// Echo Finder: Phrases

export interface PhraseOptions { minWords: number; maxWords: number; }
export interface PhraseQuery { mode: EchoMode; filter: ProseFilter; includeCommon: boolean; distance: number; limit: number; }

/** One scene's within-sentence, single-region n-grams; `packed` is `start * 2 + (dialogue ? 1 : 0)`. */
export interface ScenePhrases { config: string; keys: string[]; packed: Int32Array; }

export function scenePhrases(parts: SceneParts, options: PhraseOptions): ScenePhrases {
	const keys: string[] = [], packed: number[] = [];
	const words = parts.lower.map(fold);
	for (const sentence of parts.sentences) {
		// A phrase never crosses a sentence or a dialogue/narration boundary.
		for (let runStart = sentence.first; runStart < sentence.end;) {
			let runEnd = runStart + 1;
			while (runEnd < sentence.end && parts.inDialogue[runEnd] === parts.inDialogue[runStart]) runEnd++;
			for (let start = runStart; start < runEnd; start++) {
				let key = words[start]!;
				for (let length = 2; length <= options.maxWords && start + length <= runEnd; length++) {
					key += ` ${words[start + length - 1]!}`;
					if (length >= options.minWords) { keys.push(key); packed.push(start * 2 + parts.inDialogue[start]!); }
				}
			}
			runStart = runEnd;
		}
	}
	return { config: `${options.minWords}-${options.maxWords}`, keys, packed: Int32Array.from(packed) };
}

export interface PhraseScene { id: number; path: string; parts: SceneParts; phrases: ScenePhrases; }
export interface PhraseResult { phrase: string; words: number; count: number; occurrences: { scene: number; start: number }[]; }

/**
 * Global phrase occurrence index, updated per scene: a changed scene removes and re-adds only its own
 * entries, so typing never rescans the whole surface. Only keys occurring twice or more are examined by a query.
 */
export class PhraseIndex {
	private occurrences = new Map<string, number[]>();
	private repeated = new Set<string>();
	private commonOnly = new Map<string, boolean>();
	private members = new Map<number, ScenePhrases>();
	private config = '';

	get size(): number { return this.members.size; }

	sync(scenes: readonly PhraseScene[], config: string): void {
		if (config !== this.config) { this.clear(); this.config = config; }
		const current = new Set(scenes.map(scene => scene.id));
		for (const [id, phrases] of this.members) if (!current.has(id)) this.remove(id, phrases);
		for (const scene of scenes) if (!this.members.has(scene.id)) this.add(scene.id, scene.phrases);
	}

	/** Drop scenes that left the surface (an edit, a selection or project change) without building new ones. */
	prune(current: ReadonlySet<number>): void {
		for (const [id, phrases] of this.members) if (!current.has(id)) this.remove(id, phrases);
	}

	private add(id: number, phrases: ScenePhrases): void {
		this.members.set(id, phrases);
		phrases.keys.forEach((key, index) => {
			const list = this.occurrences.get(key);
			if (list) { list.push(id, phrases.packed[index]!); if (list.length === 4) this.repeated.add(key); }
			else this.occurrences.set(key, [id, phrases.packed[index]!]);
		});
	}

	private remove(id: number, phrases: ScenePhrases): void {
		this.members.delete(id);
		for (const key of new Set(phrases.keys)) {
			const list = this.occurrences.get(key);
			if (!list) continue;
			const kept: number[] = [];
			for (let index = 0; index < list.length; index += 2) if (list[index] !== id) kept.push(list[index]!, list[index + 1]!);
			if (!kept.length) { this.occurrences.delete(key); this.commonOnly.delete(key); }
			else this.occurrences.set(key, kept);
			if (kept.length < 4) this.repeated.delete(key);
		}
	}

	clear(): void {
		this.occurrences.clear(); this.repeated.clear(); this.commonOnly.clear(); this.members.clear(); this.config = '';
	}

	private allCommon(key: string): boolean {
		let value = this.commonOnly.get(key);
		if (value === undefined) { value = key.split(' ').every(isCommonWord); this.commonOnly.set(key, value); }
		return value;
	}

	/** Reported phrases in rank order, with nested phrases suppressed when a longer phrase covers every occurrence. */
	query(scenes: readonly PhraseScene[], query: PhraseQuery): { results: PhraseResult[]; total: number } {
		const order = new Map<number, { index: number; offset: number }>();
		let offset = 0;
		scenes.forEach((scene, index) => { order.set(scene.id, { index, offset }); offset += scene.parts.lower.length; });
		const candidates: (PhraseResult & { globals: number[] })[] = [];
		for (const key of this.repeated) {
			if (!query.includeCommon && this.allCommon(key)) continue;
			const list = this.occurrences.get(key)!;
			const found: { scene: number; start: number; global: number }[] = [];
			for (let index = 0; index < list.length; index += 2) {
				const place = order.get(list[index]!), packed = list[index + 1]!;
				if (!place) continue;
				const dialogue = (packed & 1) === 1;
				if (query.filter !== 'all' && dialogue !== (query.filter === 'dialogue')) continue;
				const start = packed >> 1;
				found.push({ scene: place.index, start, global: place.offset + start });
			}
			if (found.length < 2) continue;
			found.sort((a, b) => a.global - b.global);
			const selected = query.mode === 'all' ? found : found.filter((entry, index) => [found[index - 1], found[index + 1]]
				.some(other => !!other && Math.abs(other.global - entry.global) <= query.distance && Math.abs(other.scene - entry.scene) <= 1));
			if (selected.length < 2) continue;
			candidates.push({ phrase: key, words: key.split(' ').length, count: selected.length,
				occurrences: selected.map(({ scene, start }) => ({ scene, start })), globals: selected.map(entry => entry.global) });
		}
		// Longest first: a shorter phrase whose every occurrence sits at the same offset inside one longer phrase is redundant.
		candidates.sort((a, b) => b.words - a.words);
		const covering = new Map<string, { starts: Set<number>; offset: number }[]>();
		const kept: typeof candidates = [];
		for (const candidate of candidates) {
			const covers = covering.get(candidate.phrase) ?? [];
			if (covers.some(cover => candidate.globals.every(global => cover.starts.has(global - cover.offset)))) continue;
			kept.push(candidate);
			const words = candidate.phrase.split(' '), starts = new Set(candidate.globals);
			for (let length = 2; length < words.length; length++) {
				for (let start = 0; start + length <= words.length; start++) {
					const sub = words.slice(start, start + length).join(' ');
					const list = covering.get(sub);
					if (list) list.push({ starts, offset: start }); else covering.set(sub, [{ starts, offset: start }]);
				}
			}
		}
		kept.sort((a, b) => b.count - a.count || b.words - a.words || a.globals[0]! - b.globals[0]!);
		return { results: kept.slice(0, query.limit).map(({ phrase, words, count, occurrences }) => ({ phrase, words, count, occurrences })), total: kept.length };
	}
}

export function phraseOccurrences(scenes: readonly PhraseScene[], result: PhraseResult, limit: number): Occurrence[] {
	return result.occurrences.slice(0, limit).map(({ scene, start }) => {
		const entry = scenes[scene]!;
		return tokenOccurrence(entry, start, start + result.words - 1);
	});
}
