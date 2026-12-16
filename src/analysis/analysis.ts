// Pure analysis shared by standard notes and manuscript scenes.
import { normalizeVisibleText, visibleWords, type VisibleText } from '../shared/markdown-visible-text';
// Keep the old explicit forms, plus reviewed irregulars (including those previously
// accepted only by the unsafe -nt/-ck/-ld/etc. suffix heuristic).
const irregularParticiples = new Set(`
 run done seen known taken made built caught brought bought thought written read spoken given found chosen
 struck lost told heard kept spent left held met hurt hit cut set put shut split spread wed shat bit hidden
 sent bent lent meant felt dealt leapt crept swept wept sold taught fought sought worn torn born borne sworn
 shorn drawn grown shown flown blown sown mown sawn sewn driven ridden eaten beaten forgotten forgiven
 forbidden frozen shaken broken stolen woken sung thrown stuck dug hung sunk rung bound wound ground
 understood stood laid paid said fed led smelt spilt spoilt burnt learnt dreamt slept dwelt spelt smitten
 stricken slain forsaken snuck begotten flung slung wrung stung sprung strung swung burst cast forecast broadcast thrust
`.trim().split(/\s+/));

const stateAdjectives = new Set([
	'interested', 'complicated', 'closed', 'open', 'broken', 'finished', 'done',
	'scared', 'worried', 'organized', 'married', 'tired', 'bored', 'excited',
	'prepared', 'qualified', 'drunk', 'lost', 'hidden', 'dressed'
]);
const nonParticiples = new Set(['red', 'hundred', 'indeed', 'need', 'seed', 'weed', 'naked', 'wicked', 'sacred',
	'bleed', 'breed', 'feed', 'speed', 'heed', 'reed', 'greed', 'exceed', 'proceed', 'succeed']);
const isParticiple = (word: string): boolean => irregularParticiples.has(word)
	|| (/^[a-z]{2,}ed$/.test(word) && !nonParticiples.has(word));

// English heuristic, confined to the passive detector; unrelated adverb modes
// retain their own vocabulary/settings. Unknown material ends a candidate.
const passiveModifiers = new Set(`not never always already just still yet also often sometimes usually ever
 once twice again almost nearly quite rather so too very really well ill much even only fully long soon
 recently previously later now more most less least`.split(/\s+/));
/** `-ly` words that are not adverbs (shared by the passive detector and dialogue-tag adverbs). */
export const nonAdverbs: ReadonlySet<string> = new Set(['family', 'reply', 'fly', 'ally', 'belly', 'jelly', 'lily', 'holy', 'ugly', 'silly',
	'friendly', 'lonely', 'lovely', 'lively', 'elderly', 'cowardly', 'manly', 'womanly',
	'apply', 'supply', 'imply', 'comply', 'multiply', 'rely', 'butterfly']);
const isPassiveModifier = (word: string): boolean => passiveModifiers.has(word)
	|| (/^[a-z]+ly$/.test(word) && !nonAdverbs.has(word));

type PassiveAuxiliary = 'be' | 'being' | 'get' | 'have' | 'modal' | 'do' | 's' | 'd';
interface PassiveToken { word: string; start: number; end: number; }
const passiveAuxiliaries: Readonly<Record<string, PassiveAuxiliary>> = {
	am: 'be', is: 'be', are: 'be', was: 'be', were: 'be', be: 'be', been: 'be', being: 'being',
	get: 'get', gets: 'get', got: 'get', getting: 'get', gotten: 'get',
	has: 'have', have: 'have', had: 'have', will: 'modal', would: 'modal', shall: 'modal', should: 'modal',
	can: 'modal', could: 'modal', may: 'modal', might: 'modal', must: 'modal', need: 'modal',
	do: 'do', does: 'do', did: 'do'
};
const negativeAuxiliaries: Readonly<Record<string, string>> = {
	"isn't": 'is', "aren't": 'are', "wasn't": 'was', "weren't": 'were',
	"hasn't": 'has', "haven't": 'have', "hadn't": 'had', "won't": 'will', "wouldn't": 'would',
	"can't": 'can', "couldn't": 'could', "shan't": 'shall', "shouldn't": 'should',
	"mustn't": 'must', "needn't": 'need', "don't": 'do', "doesn't": 'does', "didn't": 'did'
};
function passiveAuxiliary(word: string): PassiveAuxiliary | undefined {
	const plain = word.replace(/’/g, "'");
	const negative = negativeAuxiliaries[plain];
	if (negative) return passiveAuxiliaries[negative];
	if (plain.endsWith("'s")) return 's'; // is/has: require being/been, never a bare participle.
	if (plain.endsWith("'d")) return 'd'; // had/would: require been/be/have.
	if (plain.endsWith("'ve")) return 'have';
	if (plain.endsWith("'ll")) return 'modal';
	if (/^(?:i'm|you're|we're|they're)$/.test(plain)) return 'be';
	return passiveAuxiliaries[plain];
}
function nextPassiveAuxiliary(kind: PassiveAuxiliary, word: string): PassiveAuxiliary | undefined {
	if ((kind === 'have' || kind === 's' || kind === 'd') && word === 'been') return 'be';
	if ((kind === 'modal' || kind === 'd') && word === 'be') return 'be';
	if ((kind === 'modal' || kind === 'd') && word === 'have') return 'have';
	if ((kind === 'be' || kind === 's') && word === 'being') return 'being';
	if ((kind === 'be' || kind === 's') && word === 'getting') return 'get';
	if (kind === 'have' && (word === 'got' || word === 'gotten')) return 'get';
	if ((kind === 'modal' || kind === 'do') && word === 'get') return 'get';
	return undefined;
}

const nonAgents = new Set(`noon midnight dawn dusk sunrise sunset morning afternoon evening night day
 monday tuesday wednesday thursday friday saturday sunday january february march april may june july
 august september october november december then now tomorrow yesterday today next last end time
 window door gate road river sea wall side bed fire and or but while when if to in at on from with`.split(/\s+/));
function hasLocalPassiveAgent(tokens: PassiveToken[], index: number, source: string): boolean {
	const part = tokens[index], by = tokens[index + 1];
	if (!part || !by || by.word !== 'by' || !/^[ \t]+$/.test(source.slice(part.end, by.start))) return false;
	let agentIndex = index + 2;
	if (['a', 'an', 'the', 'my', 'your', 'his', 'her', 'our', 'their'].includes(tokens[agentIndex]?.word ?? '')
		&& tokens[agentIndex + 1] && /^[ \t]+$/.test(source.slice(tokens[agentIndex]!.end, tokens[agentIndex + 1]!.start))) agentIndex++;
	const agent = tokens[agentIndex];
	if (!agent || nonAgents.has(agent.word)) return false;
	// No clause, punctuation or omitted material may separate by and its agent.
	for (let i = index + 2; i <= agentIndex; i++) {
		if (!/^[ \t]+$/.test(source.slice(tokens[i - 1]!.end, tokens[i]!.start))) return false;
	}
	// A local nominal/pronoun complement is evidence; known time/place words
	// are not. This is deliberately lexical, not semantic agent resolution.
	return !isPassiveModifier(agent.word) && !passiveAuxiliary(agent.word);
}

// A fixed token bound makes even adversarial failed-auxiliary input linear.
const PASSIVE_LOOKAHEAD = 16;
const questionPronouns = new Set(['i', 'you', 'he', 'she', 'it', 'we', 'they', 'this', 'that']);

/** Return local auxiliary-through-participle ranges in the original UTF-16 input. */
export const findPassivePhrases = (sentenceStr: string): { startIdx: number, endIdx: number }[] => {
	const tokens: PassiveToken[] = [];
	const tokenRegex = /\p{L}+(?:['’]\p{L}+)?/gu;
	let match: RegExpExecArray | null;
	while ((match = tokenRegex.exec(sentenceStr)) !== null) {
		// Fold each word, never the document: Unicode case folding can change length.
		tokens.push({ word: match[0].toLowerCase(), start: match.index, end: match.index + match[0].length });
	}
	const phrases: { startIdx: number, endIdx: number }[] = [];
	const question = /\?[ \t]*$/.test(sentenceStr);
	for (let i = 0; i < tokens.length; i++) {
		const first = tokens[i]!;
		let kind = passiveAuxiliary(first.word);
		if (!kind) continue;
		const canInvert = question && ['be', 'have', 'modal', 'do'].includes(kind)
			&& !['be', 'been'].includes(first.word) && (!/['’]/.test(first.word) || /n['’]t$/.test(first.word));
		let eventive = kind === 'being' || kind === 'get';
		let completionModifier = false;
		let previousModifier = false;
		const limit = Math.min(tokens.length, i + PASSIVE_LOOKAHEAD + 1);
		for (let j = i + 1; j < limit; j++) {
			const token = tokens[j]!, word = token.word;
			const gap = sentenceStr.slice(tokens[j - 1]!.end, token.start);
			// Commas may enclose recognized modifiers, never arbitrary clauses.
			if (!/^[ \t]+$/.test(gap) && !(/^[ \t]*,[ \t]*$/.test(gap)
				&& (previousModifier || isPassiveModifier(word)))) break;
			const nextKind = nextPassiveAuxiliary(kind, word);
			if (nextKind) {
				kind = nextKind;
				eventive ||= kind === 'being' || kind === 'get';
				previousModifier = false;
				continue;
			}
			if ((kind === 'be' || kind === 'being' || kind === 'get') && isParticiple(word)) {
				// Finality supplies event evidence for completion participles, not
				// for unrelated states such as "finally tired" or "finally closed".
				const completedEvent = completionModifier && (word === 'finished' || word === 'done');
				if (!stateAdjectives.has(word) || eventive || completedEvent || hasLocalPassiveAgent(tokens, j, sentenceStr)) {
					phrases.push({ startIdx: first.start, endIdx: token.end });
				}
				i = j; // One candidate per chain, including rejected states; no interior sweep.
				break;
			}
			if (isPassiveModifier(word)) {
				completionModifier ||= word === 'finally' || word === 'eventually';
				previousModifier = true;
				continue;
			}
			// Coordinated adverbs and the fixed negative phrase "not at all".
			if (((word === 'and' || word === 'or') && previousModifier && isPassiveModifier(tokens[j + 1]?.word ?? ''))
				|| (word === 'at' && tokens[j - 1]!.word === 'not' && tokens[j + 1]?.word === 'all')
				|| (word === 'all' && tokens[j - 1]!.word === 'at' && tokens[j - 2]?.word === 'not')) {
				previousModifier = false;
				continue;
			}
			// Limited finite-auxiliary inversion: a pronoun, or determiner plus
			// at most three subject words. Get-passives never skip a noun phrase.
			// Declarative candidates never skip a subject/noun phrase.
			if (canInvert && j === i + 1 && !gap.includes(',')) {
				if (questionPronouns.has(word)) continue;
				if (['a', 'an', 'the'].includes(word) && j + 1 < limit
					&& /^[ \t]+$/.test(sentenceStr.slice(token.end, tokens[j + 1]!.start))) {
					j++;
					for (let count = 1; count < 3 && j + 1 < limit; count++) {
						const next = tokens[j + 1]!;
						if (isParticiple(next.word) || isPassiveModifier(next.word) || passiveAuxiliary(next.word)
							|| ['and', 'or', 'but', 'while', 'when', 'if', 'in', 'at', 'on', 'to', 'by', 'with', 'of'].includes(next.word)
							|| !/^[ \t]+$/.test(sentenceStr.slice(tokens[j]!.end, next.start))) break;
						j++;
					}
					continue;
				}
			}
			break;
		}
	}
	return phrases;
};

export interface NoteProseResults {
	fleschKincaidGrade: number;
	fleschReadingEase: number;
	avgSentenceLength: number;
	avgWordLength: number;
	wordFreq: [string, number][];
	allWordFreq: [string, number][];
}

export interface NoteEchoCluster {
	word: string;
	proximityHits: number;
	totalInNote: number;
	sentences: string[];
}

// --- SECTION 1: PROSE ANALYSIS ENGINES ---
/**
 * Built-in English function words hidden by Prose Analysis' "Filter common words" and skipped by
 * Echo Finder: articles, determiners, conjunctions, prepositions, pronouns, auxiliaries/modals and
 * their contractions. Content words and stylistic tics (just, very, really, suddenly, said) stay
 * visible because repeating them is what both tools exist to reveal. The user's Lexicon lists are
 * separate editor highlights and never feed this set.
 */
const COMMON_WORDS: ReadonlySet<string> = new Set([
	'a', 'an', 'the', 'this', 'that', 'these', 'those', 'all', 'any', 'both', 'each', 'every', 'either', 'neither', 'some', 'such', 'no', 'not',
	'and', 'but', 'or', 'nor', 'for', 'so', 'yet', 'as', 'if', 'than', 'then', 'because', 'while', 'though', 'although', 'until', 'unless', 'whether',
	'about', 'above', 'across', 'after', 'against', 'along', 'among', 'around', 'at', 'before', 'behind', 'below', 'beneath', 'beside', 'between',
	'beyond', 'by', 'down', 'during', 'from', 'in', 'inside', 'into', 'near', 'of', 'off', 'on', 'onto', 'out', 'over', 'through', 'to', 'toward',
	'towards', 'under', 'up', 'upon', 'with', 'within', 'without',
	'i', 'me', 'my', 'mine', 'myself', 'you', 'your', 'yours', 'yourself', 'yourselves', 'he', 'him', 'his', 'himself', 'she', 'her', 'hers',
	'herself', 'it', 'its', 'itself', 'we', 'us', 'our', 'ours', 'ourselves', 'they', 'them', 'their', 'theirs', 'themselves',
	'what', 'which', 'who', 'whom', 'whose', 'when', 'where', 'why', 'how', 'there', 'here',
	'am', 'is', 'are', 'was', 'were', 'be', 'been', 'being', 'have', 'has', 'had', 'having', 'do', 'does', 'did',
	'can', 'could', 'will', 'would', 'shall', 'should', 'may', 'might', 'must',
	"i'm", "i've", "i'd", "i'll", "you're", "you've", "you'd", "you'll", "he's", "he'd", "he'll", "she's", "she'd", "she'll", "it's", "it'd",
	"it'll", "we're", "we've", "we'd", "we'll", "they're", "they've", "they'd", "they'll", "that's", "there's", "here's", "what's", "who's", "let's",
	"isn't", "aren't", "wasn't", "weren't", "don't", "doesn't", "didn't", "hasn't", "haven't", "hadn't", "won't", "wouldn't", "can't",
	"couldn't", "shouldn't", "mustn't",
]);

/** Lower-case words only; typographic apostrophes match their straight form. */
export function isCommonWord(word: string): boolean {
	return COMMON_WORDS.has(word.replace(/’/gu, "'"));
}

/** Readability's syllable estimate for one lower-case word: a–z letters only; up to two letters is one syllable, otherwise vowel groups after dropping a final `e`. */
export function estimateSyllables(word: string): number {
	const cleanWord = word.replace(/[^a-z]/g, '');
	if (cleanWord.length <= 2) return 1;
	const vowelClusters = cleanWord.replace(/e$/, '').match(/[aeiouy]+/g);
	return Math.max(1, vowelClusters ? vowelClusters.length : 1);
}

export function computeProseCounts(text: string | VisibleText): ProseCounts {
	const cleanText = (typeof text === 'string' ? normalizeVisibleText(text).text : text.text).replace(/\n+/g, ' ').trim();

	// Tokenize sentences cleanly
	const sentenceRegex = /[^.!?\n]+[.!?\n]*/g;
	const sentences = (cleanText.match(sentenceRegex) || []).filter(sentence => visibleWords(sentence).length);
	const words = visibleWords(cleanText.toLowerCase());

	const totalSentences = sentences.length;
	const totalWords = words.length;

	let totalSyllables = 0;
	let totalChars = 0;
	const freqRegistry: Record<string, number> = {};

	for (const w of words) {
		if (w.length === 0) continue;
		totalChars += w.length;
		freqRegistry[w] = (freqRegistry[w] || 0) + 1;
		totalSyllables += estimateSyllables(w);
	}

	return { totalSentences, totalWords, totalSyllables, totalChars, freqRegistry };
}

export interface ProseCounts {
    totalSentences: number;
    totalWords: number;
    totalSyllables: number;
    totalChars: number;
    freqRegistry: Record<string, number>;
}

export function combineProseCounts(parts: ProseCounts[]): NoteProseResults {
    const sums = { totalSentences: 0, totalWords: 0, totalSyllables: 0, totalChars: 0 };
    const freqRegistry: Record<string, number> = {};
    for (const part of parts) {
        sums.totalSentences += part.totalSentences;
        sums.totalWords += part.totalWords;
        sums.totalSyllables += part.totalSyllables;
        sums.totalChars += part.totalChars;
        for (const [word, count] of Object.entries(part.freqRegistry)) {
            freqRegistry[word] = (freqRegistry[word] || 0) + count;
        }
    }
    const totalWords = Math.max(1, sums.totalWords);
    const totalSentences = Math.max(1, sums.totalSentences);
    const { totalSyllables, totalChars } = sums;
	const avgSentenceLen = Math.round((totalWords / totalSentences) * 10) / 10;
	const avgWordLen = Math.round((totalChars / totalWords) * 10) / 10;
	const syllablesPerWord = totalSyllables / totalWords;

	const fkGrade = Math.max(0, Math.round((0.39 * (totalWords / totalSentences) + 11.8 * syllablesPerWord - 15.59) * 10) / 10);
	const freEase = Math.max(0, Math.min(100, Math.round(206.835 - 1.015 * (totalWords / totalSentences) - 84.6 * syllablesPerWord)));

	const allWordFreq = Object.entries(freqRegistry).sort(([, a], [, b]) => b - a);

	const wordFreq = allWordFreq.filter(([word]) => !isCommonWord(word));

	return {
		fleschKincaidGrade: fkGrade,
		fleschReadingEase: freEase,
		avgSentenceLength: avgSentenceLen,
		avgWordLength: avgWordLen,
		wordFreq: wordFreq,
		allWordFreq: allWordFreq
	};
}

// --- SECTION 2: PROXIMITY ECHO FINDER ENGINE ---
export function tokenizeEchoes(text: string | VisibleText): EchoTokens {
	const cleanText = (typeof text === 'string' ? normalizeVisibleText(text).text : text.text).trim();
	
	// Break text into readable sentence fragments cleanly
	const sentenceRegex = /[^.!?\n]+[.!?\n]*/g;
	const sentences = (cleanText.match(sentenceRegex) || []).filter(sentence => visibleWords(sentence).length);
	
	// Extract individual token arrays per sentence for localized structural parsing
	const sentenceWords: string[][] = sentences.map(s => {
		const matches = visibleWords(s.toLowerCase());
		return matches.filter(w => w.length > 1 && !isCommonWord(w));
	});

	return { sentences, sentenceWords };
}

export interface EchoTokens { sentences: string[]; sentenceWords: string[][]; }

interface EchoHit { count: number; indices: Set<number>; first: [number, number]; }
export interface PreparedEchoes {
    tokens: EchoTokens;
    counts: Map<string, number>;
    hits: Map<string, EchoHit>;
}

function addEchoHit(hits: Map<string, EchoHit>, word: string, count: number, indices: number[], first: [number, number]) {
    let hit = hits.get(word);
    if (!hit) {
        hit = { count: 0, indices: new Set(), first };
        hits.set(word, hit);
    }
    hit.count += count;
    for (const index of indices) hit.indices.add(index);
    if (first[0] < hit.first[0] || (first[0] === hit.first[0] && first[1] < hit.first[1])) hit.first = first;
}

/** Scan a scene once. Cross-scene work is limited to the first/last two sentences. */
export function prepareEchoes(tokens: EchoTokens): PreparedEchoes {
    const counts = new Map<string, number>();
    const hits = new Map<string, EchoHit>();
    const history: { index: number; words: Set<string> }[] = [];
    tokens.sentenceWords.forEach((words, index) => {
        words.forEach((word, wordIndex) => {
            counts.set(word, (counts.get(word) ?? 0) + 1);
            const matches = history.filter(sentence => sentence.words.has(word));
            if (matches.length) addEchoHit(hits, word, 1, [...matches.map(match => match.index), index], [index, wordIndex]);
        });
        history.push({ index, words: new Set(words) });
        if (history.length > 2) history.shift();
    });
    return { tokens, counts, hits };
}

export function combinePreparedEchoes(parts: PreparedEchoes[]): NoteEchoCluster[] {
    const counts = new Map<string, number>();
    const hits = new Map<string, EchoHit>();
    const sentences: string[] = [];
    let previous: { index: number; words: Set<string> }[] = [];
    for (const part of parts) {
        const offset = sentences.length;
        for (const sentence of part.tokens.sentences) sentences.push(sentence);
        for (const [word, count] of part.counts) counts.set(word, (counts.get(word) ?? 0) + count);
        for (const [word, hit] of part.hits) {
            addEchoHit(hits, word, hit.count, [...hit.indices].map(index => index + offset), [hit.first[0] + offset, hit.first[1]]);
        }
        // Internal hits were already counted. Add only hits introduced by preceding scenes,
        // but include all matching context sentences when an internal hit also crosses a boundary.
        for (let i = 0; i < Math.min(2, part.tokens.sentenceWords.length); i++) {
            const words = part.tokens.sentenceWords[i]!;
            const external = previous.slice(-(2 - i));
            const localPrevious = new Set(i ? part.tokens.sentenceWords[0] : []);
            words.forEach((word, wordIndex) => {
                const matches = external.filter(sentence => sentence.words.has(word));
                if (!matches.length) return;
                addEchoHit(hits, word, localPrevious.has(word) ? 0 : 1,
                    [...matches.map(match => match.index), offset + i], [offset + i, wordIndex]);
            });
        }
        const start = Math.max(0, part.tokens.sentenceWords.length - 2);
        const tail = part.tokens.sentenceWords.slice(start).map((words, index) => ({ index: offset + start + index, words: new Set(words) }));
        previous = [...previous, ...tail].slice(-2);
    }
    return [...hits.entries()]
        .sort(([, a], [, b]) => b.count - a.count || a.first[0] - b.first[0] || a.first[1] - b.first[1])
        .map(([word, hit]) => ({ word, proximityHits: hit.count, totalInNote: counts.get(word) ?? 0,
            sentences: [...hit.indices].sort((a, b) => a - b).map(index => sentences[index]!.trim()) }));
}

export function combineEchoes(parts: EchoTokens[]): NoteEchoCluster[] {
    return combinePreparedEchoes(parts.map(prepareEchoes));
}

export function computeNoteProseAnalysis(text: string): NoteProseResults {
    return combineProseCounts([computeProseCounts(text)]);
}
export function computeNoteEchoFinder(text: string): NoteEchoCluster[] {
    return combineEchoes([tokenizeEchoes(text)]);
}
