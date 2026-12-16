// Pure editorial rule detectors over a visible-text slice. The editor decorations run them on
// viewport text; Editorial Metrics runs them on whole scene text. Each returns ranges relative to
// the slice it was given, in the order and with the attributes the decorations have always used.
import { findPassivePhrases } from './analysis';
import { visibleWords } from '../shared/markdown-visible-text';

export interface RuleRange { from: number; to: number; }
export interface WordWatcherRange extends RuleRange { kind: 'forbidden' | 'adverb'; }
export interface ShowVsTellRange extends RuleRange { type: 'abstract-noun-subject' | 'named-emotion'; label: string; }
export interface LengthRange extends RuleRange { words: number; }

/** The settings the rule detectors read; the Lexicon and Show vs Tell lists. */
export interface RuleSettings {
	forbiddenWords?: readonly string[];
	adverbExceptions?: readonly string[];
	filterWords?: readonly string[];
	showVsTellVerbs?: readonly string[];
	showVsTellLinkingVerbs?: readonly string[];
}

/** The existing sentence fragment: any run up to and including `. ! ?` or newline terminators. */
export const SENTENCE_PATTERN = /[^.!?\n]+[.!?\n]*/g;
/** The existing double-quote dialogue recognizer; the default unless the effective style sheet sets single quotes (D2). */
export const DIALOGUE_PATTERN = /(["“][^"”]*["”])/g;
/**
 * Single-quoted dialogue (D2, when the effective style sheet sets it): an opening `'` or `‘` not preceded by a letter,
 * digit or apostrophe, up to the first `'` or `’` that follows a non-space character and is not followed by a letter or
 * digit, on one line. Apostrophes inside words (don't, it’s) therefore never close a passage; a plural possessive
 * (`the boys' toys`) or a leading elision (`'tis`) can, which is why this recognizer is a disclosed heuristic.
 */
export const SINGLE_DIALOGUE_PATTERN = /(?<![\p{L}\p{N}'’])['‘](?=[^\s'’])[^\n]*?[^\s‘]['’](?![\p{L}\p{N}])/gu;

export type DialogueQuotes = 'double' | 'single';
let activeQuotes: DialogueQuotes = 'double';

/** The quotation convention the one shared dialogue recognizer follows. */
export function dialogueQuotes(): DialogueQuotes { return activeQuotes; }
/** Follow the effective style sheet's dialogue quotes; returns whether the convention changed (callers invalidate). */
export function setDialogueQuotes(quotes: DialogueQuotes): boolean {
	if (quotes === activeQuotes) return false;
	activeQuotes = quotes;
	return true;
}
/** A fresh global pattern for the active convention. */
export function dialoguePattern(quotes: DialogueQuotes = activeQuotes): RegExp {
	return new RegExp(quotes === 'single' ? SINGLE_DIALOGUE_PATTERN : DIALOGUE_PATTERN);
}
/** One sentence naming what counts as dialogue now, for tooltips and menus. */
export function dialogueBasis(quotes: DialogueQuotes = activeQuotes): string {
	return quotes === 'single'
		? 'Dialogue is text inside single quotes (straight or curly), as the style sheet sets; double-quoted text counts as narration. Single quotes are recognized heuristically: an apostrophe that ends a word can close a passage.'
		: 'Dialogue is text inside double quotes (straight or curly); single-quoted speech counts as narration unless the style sheet sets single quotes.';
}

/** Word-containing sentence fragments with their visible word counts. */
export function sentenceRanges(text: string): LengthRange[] {
	const result: LengthRange[] = [];
	for (const match of text.matchAll(SENTENCE_PATTERN)) {
		const words = visibleWords(match[0]).length;
		if (words) result.push({ from: match.index, to: match.index + match[0].length, words });
	}
	return result;
}

/** Word-containing non-empty lines: the paragraph unit of Paragraph length highlighting. */
export function paragraphRanges(text: string): LengthRange[] {
	const result: LengthRange[] = [];
	for (const match of text.matchAll(/[^\n]+/g)) {
		const words = visibleWords(match[0]).length;
		if (words) result.push({ from: match.index, to: match.index + match[0].length, words });
	}
	return result;
}

/** Dialogue passages under the active (or given) quotation convention; the one recognizer every consumer uses. */
export function dialogueRanges(text: string, quotes: DialogueQuotes = activeQuotes): RuleRange[] {
	return [...text.matchAll(dialoguePattern(quotes))].map(match => ({ from: match.index, to: match.index + match[0].length }));
}

/** Passive candidates per sentence fragment; every fragment is examined, as the highlight does. */
export function passiveRanges(text: string): RuleRange[] {
	const result: RuleRange[] = [];
	for (const match of text.matchAll(SENTENCE_PATTERN)) {
		if (!match[0]) continue;
		for (const phrase of findPassivePhrases(match[0])) {
			result.push({ from: match.index + phrase.startIdx, to: match.index + phrase.endIdx });
		}
	}
	return result;
}

/** Word watcher: configured forbidden words first, otherwise `-ly` words longer than three letters that are not exceptions. */
export function wordWatcherRanges(text: string, settings: RuleSettings): WordWatcherRange[] {
	const wordRegex = /\b[a-zA-Z\x7f-\xff-]+(?:\b|')/g;
	const forbiddenList = settings.forbiddenWords || [];
	const exceptionList = settings.adverbExceptions || [];
	const result: WordWatcherRange[] = [];
	let match: RegExpExecArray | null;
	while ((match = wordRegex.exec(text)) !== null) {
		const lowerWord = match[0].toLowerCase();
		const from = match.index, to = from + match[0].length;
		if (forbiddenList.includes(lowerWord)) result.push({ from, to, kind: 'forbidden' });
		else if (lowerWord.endsWith('ly') && lowerWord.length > 3 && !exceptionList.includes(lowerWord)) result.push({ from, to, kind: 'adverb' });
	}
	return result;
}

const DEFAULT_FILTER_WORDS = [
	'saw', 'heard', 'noticed', 'realized', 'felt', 'knew', 'understood',
	'wondered', 'thought', 'decided', 'remembered', 'forgot', 'recognized',
	'perceived', 'sensed', 'detected', 'observed', 'watched', 'listened',
	'looked', 'glanced', 'stared', 'examined', 'inspected', 'studied',
	'seemed', 'appeared'
];

/** Filter words: single words at word boundaries, then each multi-word phrase. */
export function filterWordRanges(text: string, settings: RuleSettings): RuleRange[] {
	const filterWords = settings.filterWords || DEFAULT_FILTER_WORDS;
	const singleWords = filterWords.filter(w => !w.includes(' '));
	const phrases = filterWords.filter(w => w.includes(' '));
	const result: RuleRange[] = [];
	if (singleWords.length > 0) {
		const wordRegex = new RegExp(`\\b(?:${singleWords.join('|')})\\b`, 'gi');
		let match: RegExpExecArray | null;
		while ((match = wordRegex.exec(text)) !== null) {
			if (match[0].length) result.push({ from: match.index, to: match.index + match[0].length });
		}
	}
	for (const phrase of phrases) {
		const phraseRegex = new RegExp(phrase.replace(/\s+/g, '\\s+'), 'gi');
		let match: RegExpExecArray | null;
		while ((match = phraseRegex.exec(text)) !== null) {
			if (match[0].length) result.push({ from: match.index, to: match.index + match[0].length });
		}
	}
	return result;
}

// Local grammatical exclusions, not an emotion whitelist or Word Watcher settings.
const tellSubjectBarrier = 'and|or|but|yet|while|because|although|if|then|when|where|was|were|is|are|am|been|being|not|very|quite|too|so';
const tellDeterminer = /^(?:a|an|the|this|that|these|those|my|your|his|her|its|our|their|some|any|no|each|every)$/i;
const tellSubjectAdjective = /^(?:old|new|young|rusty|strange|sudden|same|first|last|little|big)$/i;
const tellComplementBarrier = /^(?:and|or|but|yet|while|because|although|if|then|that|when|where|who|which|he|she|it|they|we|you|i|was|were|is|are|am|has|have|had|will|would|can|could|shall|should)$/i;
const tellPreposition = /^(?:in|through|for|at|on|into|onto|over|under|from|to|with|by|of|up|out|off|around|across|after|before)$/i;
const tellAdjectivalIng = /^(?:interesting|boring|exciting|frightening|terrifying|alarming|charming|amazing|surprising|confusing|disgusting|exhausting|tiring|annoying|irritating|disappointing|overwhelming|convincing|willing|unwilling)$/i;
const tellContractedState = /^(?:afraid|tired|worried|frightened|scared|terrified|excited|thrilled|ashamed|embarrassed|relieved|disappointed|frustrated|annoyed|irritated|bored|confused|surprised|shocked|stunned|disgusted|satisfied|relaxed|stressed|exhausted|overwhelmed|prepared|dressed|closed|broken)$/i;

function invalidTellSubject(subject: string): boolean {
	const words = subject.split(/\s+/);
	// Demonstratives can stand alone as pronouns ("This felt wrong").
	if (words.length === 1 && /^(?:this|that|these|those)$/i.test(subject)) return false;
	return tellDeterminer.test(words[0] ?? '') && words.slice(1).every(word => tellSubjectAdjective.test(word));
}

/** Validate only the existing (at most three word) complement; retain its source spelling. */
function tellStateComplement(complement: string, linking: string, subject: string, nextLinker: boolean): string {
	// Preserve existential coverage and the existing B-before-D same-start precedence.
	if (/^there$/i.test(subject)) return complement;
	const words = [...complement.matchAll(/[a-zA-Z-]+/g)];
	const first = words[0]?.[0] ?? '';
	if (!first || tellComplementBarrier.test(first)) return '';
	if (/^(?:so|very|quite|too|not|never|just)$/i.test(first)) return '';
	if (/ing$/i.test(first) && !tellAdjectivalIng.test(first)) return '';
	// Sensory/action verbs with an object are not linking states ("sounded the alarm").
	if (/^(?:look|feel|felt|sound|appear)/i.test(linking) && tellDeterminer.test(first)) return '';
	if (/^look/i.test(linking) && tellPreposition.test(first)) return '';
	if (/^(?:feel|felt)/i.test(linking) && /^(?:for|through|around|under|over|into)$/i.test(first)) return '';
	if (/^sound/i.test(linking) && /^(?:out|off)$/i.test(first)) return '';
	if (/^appear/i.test(linking) && /^(?:on|at|in|from|through|before)$/i.test(first)) return '';
	// 's may be "has"; ordinary participles need reviewed state evidence here.
	if (/^['’]s$/i.test(linking) && !tellContractedState.test(first)
		&& /(?:ed$|^(?:found|seen|known|done|gone|been|had|made|taken|given|got|read|left|lost|sent|won|run|sung|thrown|written|spoken|eaten|drunk|bought|brought|thought|felt|heard|kept|put|cut|set)$)/i.test(first)) return '';
	let end = 1;
	for (let index = 1; index < words.length; index++) {
		const word = words[index]?.[0] ?? '';
		if (/^(?:and|or)$/i.test(word)) {
			const next = words[index + 1]?.[0];
			if (!next || tellComplementBarrier.test(next) || tellDeterminer.test(next) || nextLinker) break;
			continue;
		}
		if (tellComplementBarrier.test(word) || tellPreposition.test(word)) break;
		end = index + 1;
	}
	const last = words[end - 1];
	return last ? complement.slice(0, last.index + last[0].length) : '';
}

const DEFAULT_NOUN_VERBS: readonly (readonly [string, readonly string[]])[] = [
	['fear', ['gripped', 'clutched', 'seized', 'paralyzed', 'strangled', 'choked']],
	['anger', ['surged', 'boiled', 'exploded', 'erupted', 'flared', 'ignited', 'simmered', 'festered']],
	['rage', ['consumed', 'engulfed', 'overtook', 'blinded', 'clouded']],
	['jealousy', ['flared', 'bit', 'stung', 'gnawed', 'poisoned']],
	['panic', ['set in', 'rose', 'surged', 'gripped', 'seized']],
	['terror', ['gripped', 'paralyzed', 'froze', 'seized']],
	['dread', ['settled', 'loomed', 'crept', 'weighed']],
	['anxiety', ['spiked', 'surged', 'rose', 'gnawed', 'churned']],
	['grief', ['crushed', 'overwhelmed', 'engulfed', 'drowned']],
	['despair', ['set in', 'deepened', 'settled', 'crushed']],
	['hope', ['rose', 'blossomed', 'flickered', 'sparked']],
	['joy', ['bubbled', 'surged', 'welled', 'overflowed']],
	['sadness', ['weighed', 'settled', 'descended', 'blanketed', 'smothered']],
	['frustration', ['mounted', 'built', 'simmered', 'boiled']],
	['nervousness', ['spiked', 'fluttered', 'churned']],
	['excitement', ['built', 'rose', 'surged', 'bubbled']],
	['relief', ['flooded', 'washed', 'rushed']],
	['loneliness', ['set in', 'crept', 'settled', 'weighed']],
	['longing', ['ached', 'pulsed', 'burned']],
	['desire', ['burned', 'smoldered', 'flared']],
	['obsession', ['consumed', 'drove', 'haunted']],
];
const DEFAULT_LINKING_VERBS = ['was', 'were', 'is', 'are', 'am', 'been', 'being', 'became', 'become', 'felt', 'feel', 'feels', 'seemed', 'seem', 'seems', 'appeared', 'appear', 'appears', 'looked', 'look', 'looks', 'sounded', 'sound', 'sounds', 'remained', 'remain', 'remains'];
const FILTER_VERBS = ['noticed', 'saw', 'see', 'heard', 'hear', 'felt', 'feel', 'smelled', 'smell', 'tasted', 'taste', 'realized', 'realize', 'realising', 'knew', 'know', 'thought', 'think', 'remembered', 'remember', 'decided', 'decide', 'watched', 'watch'];

const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/**
 * Show vs Tell: families A (configured emotion noun–verb pairs), B (linking states), C (sensory/cognitive
 * filters), D (existential `there`) and E (`-ly` adverbs), in that order. An earlier family's match
 * suppresses a later match at the same start only.
 */
export function showVsTellRanges(text: string, settings: RuleSettings): ShowVsTellRange[] {
	const nounVerbMap = new Map<string, string[]>();
	for (const mapping of (settings.showVsTellVerbs || [])) {
		const [noun, verbsStr] = mapping.split(':');
		if (noun && verbsStr) {
			nounVerbMap.set(noun.trim().toLowerCase(), verbsStr.split(',').map(v => v.trim().toLowerCase()));
		}
	}
	if (nounVerbMap.size === 0) for (const [noun, verbs] of DEFAULT_NOUN_VERBS) nounVerbMap.set(noun, [...verbs]);

	const linkingVerbs = (settings.showVsTellLinkingVerbs || []).length > 0
		? settings.showVsTellLinkingVerbs! : DEFAULT_LINKING_VERBS;
	const linkingPattern = linkingVerbs.map(escapeRegExp).join('|');
	const filterPattern = FILTER_VERBS.map(escapeRegExp).join('|');

	const optModifiers = `(?:\\s+\\w+ly|\\s+so|\\s+very|\\s+quite|\\s+too|\\s+constantly|\\s+finally)*`;
	const localSubjectWord = `(?!(?:${tellSubjectBarrier})\\b)(?!that[ \\t]+(?:he|she|it|they|we|you|i)\\b)[a-zA-Z]+(?:['’][a-zA-Z]+)?`;
	const localSubject = `${localSubjectWord}(?:[ \\t]+${localSubjectWord}){0,2}`;
	// Keep each side's modifier search bounded; complements retain the existing three-word cap.
	const localModifiers = `(?:[ \\t]+(?:\\w+ly|so|very|quite|too|not|never|just)){0,8}`;
	const configuredLinkers = new Set(linkingVerbs.map(verb => verb.toLowerCase()));
	const negativeLinkers = Object.entries({ was: 'wasn', were: 'weren', is: 'isn', are: 'aren' })
		.filter(([verb]) => configuredLinkers.has(verb)).map(([, stem]) => `${stem}['’]t`);
	const contractedLinkers = [configuredLinkers.has('is') ? 's' : '', configuredLinkers.has('are') ? 're' : '', configuredLinkers.has('am') ? 'm' : ''].filter(Boolean);
	const stateLinkingPattern = [linkingPattern, ...negativeLinkers].filter(Boolean).join('|');
	const contractedPattern = contractedLinkers.length ? `|(['’](?:${contractedLinkers.join('|')}))` : '';

	const result: ShowVsTellRange[] = [];
	const coveredPositions = new Set<number>();
	const push = (from: number, length: number, type: ShowVsTellRange['type'], label: string): void => {
		const to = from + length;
		if (from < 0 || to > text.length || from >= to || coveredPositions.has(from)) return;
		coveredPositions.add(from);
		result.push({ from, to, type, label });
	};
	let match: RegExpExecArray | null;

	// --- PATTERN 1: Abstract Emotional Noun as Active Subject ---
	for (const [noun, verbs] of nounVerbMap) {
		const verbPattern = verbs.map(escapeRegExp).join('|');
		const regex = new RegExp(`\\b(${escapeRegExp(noun)})\\s+(?:(?:through|over|in|into|back|up)\\s+)?(${verbPattern})\\b`, 'gi');
		while ((match = regex.exec(text)) !== null) push(match.index, match[0].length, 'abstract-noun-subject', `Abstract Noun: "${match[0]}"`);
	}

	// --- PATTERN 2: Universal State-of-Being Telling ---
	const stateOfBeingRegex = new RegExp(
		`\\b(${localSubject})${localModifiers}(?:[ \\t]+(${stateLinkingPattern})${contractedPattern})${localModifiers}[ \\t]+(?<complement>[a-zA-Z-]+(?:[ \\t]+[a-zA-Z-]+){0,2})\\b`,
		'gi'
	);
	const nextStateLinkRegex = new RegExp(`(?:${localModifiers}[ \\t]+(?:${stateLinkingPattern})\\b${contractedPattern})`, 'iy');
	while ((match = stateOfBeingRegex.exec(text)) !== null) {
		const subject = match[1] ?? '', linking = match[2] || match[3] || '';
		const complement = match.groups?.complement ?? '';
		nextStateLinkRegex.lastIndex = stateOfBeingRegex.lastIndex;
		const accepted = tellStateComplement(complement, linking, subject, nextStateLinkRegex.test(text));
		if (!accepted || invalidTellSubject(subject)) {
			stateOfBeingRegex.lastIndex = match.index + match[0].length - complement.length;
			continue;
		}
		// Leave the next independent clause available to the same regex.
		const phrase = match[0].slice(0, match[0].length - complement.length) + accepted;
		stateOfBeingRegex.lastIndex = match.index + phrase.length;
		push(match.index, phrase.length, 'named-emotion', `State of Being: "${phrase}"`);
	}

	// --- PATTERN 3: Sensory & Cognitive Filters ---
	// C retains multiline noun subjects, but never crosses a blank paragraph.
	const filterGap = `(?:[ \\t]+|[ \\t]*\\r?\\n[ \\t]*(?![ \\t]*\\r?\\n))`;
	const filterSubject = `${localSubjectWord}(?:${filterGap}${localSubjectWord}){0,2}`;
	const filterRegex = new RegExp(`\\b(${filterSubject})(?:${filterGap}(?:\\w+ly|so|very|quite|too|not|never)){0,8}${filterGap}(${filterPattern})\\b`, 'gi');
	while ((match = filterRegex.exec(text)) !== null) {
		if (invalidTellSubject(match[1] ?? '')) continue;
		push(match.index, match[0].length, 'named-emotion', `Sensory/Cognitive Filter: "${match[0]}"`);
	}

	// --- PATTERN 4: Expletive Constructions (There was/were) ---
	const thereWasRegex = new RegExp(`\\b(there)\\s+(was|were|is|are)${optModifiers}\\s+(?:a|an|the|no|some|any)?\\s*([a-zA-Z-]+(?:\\s+[a-zA-Z-]+){0,2})\\b`, 'gi');
	while ((match = thereWasRegex.exec(text)) !== null) push(match.index, match[0].length, 'named-emotion', `Expletive Tell: "${match[0]}"`);

	// --- PATTERN 5: Broad Adverb Telling Markers ---
	const adverbRegex = new RegExp(`\\b(?!(?:only|lonely|holy|likely|unlikely|lovely|silly|ugly|friendly|family|reply|assembly|comely|homely|elderly|scholarly|costly|lively|cowardly)\\b)\\w+ly\\b`, 'gi');
	while ((match = adverbRegex.exec(text)) !== null) push(match.index, match[0].length, 'named-emotion', `Adverb Tell: "${match[0]}"`);

	return result;
}
