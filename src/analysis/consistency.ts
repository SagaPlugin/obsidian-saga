// Editorial → Consistency: editorial usage differences on the active writing surface, in two classes kept apart.
// *Inconsistent variants*: several forms of a plausible equivalent expression occur and no applicable rule says which
// is intended (frequency never decides). *Style deviations*: an occurrence conflicts with an explicit, valid rule of the
// effective style sheet, even when the preferred form never occurs. Every position is an offset in a scene's visible
// text (the shared projection), so links, markup and frontmatter are never findings. Pure: no Obsidian or DOM access;
// per-scene hits are cached by the analysis cache and combined here, and corrections go through the shared planner.
import { isCommonWord } from './analysis';
import { dialogueRanges } from './analysis-rules';
import { fold, occurrence, type Occurrence, type SceneParts, type SceneRef } from './editorial-analysis';
import { COMPOUND_EXCLUSIONS, NUMBER_WORDS, SPELLING_FORMS, TITLE_WORDS, numberWord } from './consistency-lexicon';
import {
	conventionDefinition, formKey, type ConventionKey, type EffectiveAvoid, type EffectiveCharacterSheet, type EffectiveCharacterTerm, type EffectiveStyle,
	type EffectiveTerm, type StyleOwnerKind, type VoiceConventionKey, type VoiceScope,
} from './style-sheet';
import { voiceAt, type SceneVoices, type VoiceAt } from './speaker-attribution';
import { applyCasePolicy } from '../manuscript/replace/replace-text';
import type { Text } from '@codemirror/state';
import type { ReplacementRequest } from '../manuscript/replace/replace-plan';
import { normalizeVisibleText, visibleWordTokens } from '../shared/markdown-visible-text';

export type ConsistencyCategory = 'spelling' | 'capitalization' | 'compounds' | 'punctuation' | 'numbers' | 'terminology' | 'lore';
export const CONSISTENCY_CATEGORIES: readonly { id: ConsistencyCategory; label: string }[] = [
	{ id: 'terminology', label: 'Terminology' }, { id: 'spelling', label: 'Spelling' }, { id: 'capitalization', label: 'Capitalization' },
	{ id: 'compounds', label: 'Compounds' }, { id: 'punctuation', label: 'Punctuation' }, { id: 'numbers', label: 'Numbers' },
	{ id: 'lore', label: 'Lore names' },
];
export type FindingKind = 'variant' | 'deviation';

// ---------------------------------------------------------------------------------------------------------
// Lore names (read from the existing Lore index; Consistency adds no name index or resolver of its own)

export interface LoreNameInput { path: string; title: string; aliases: readonly string[]; applicable: boolean }
interface LoreNameForm { path: string; title: string; text: string; tokens: string[] }
interface NearMissReference { path: string; title: string; form: string; key: string; distance: number }

/** The Lore titles and aliases Consistency reads: applicable names for matching, every name as a known identity. */
export class LoreNames {
	/** Every title and alias of every indexed note (any applicability), case- and apostrophe-folded. */
	readonly known = new Set<string>();
	/** Every word of every indexed title and alias ("Billy" of "Billy Thompson"): a name in its own right, never a misspelling. */
	readonly knownWords = new Set<string>();
	readonly byFirstWord = new Map<string, LoreNameForm[]>();
	private readonly references: NearMissReference[] = [];
	private readonly deletionIndex = new Map<string, number[]>();
	readonly revision: string;

	constructor(inputs: readonly LoreNameInput[]) {
		const revision: string[] = [];
		for (const input of inputs) {
			const forms = [input.title, ...input.aliases].map(form => form.normalize('NFKC').replace(/\s+/gu, ' ').trim()).filter(Boolean);
			for (const form of forms) {
				this.known.add(formKey(form, false));
				for (const token of visibleWordTokens(form)) this.knownWords.add(fold(token.word.toLowerCase()));
			}
			revision.push(`${input.path}\u0000${input.applicable ? 1 : 0}\u0000${forms.join('\u0001')}`);
			if (!input.applicable) continue;
			for (const text of forms) {
				const tokens = visibleWordTokens(text).map(token => fold(token.word.toLowerCase()));
				if (!tokens.length || tokens.every(token => isCommonWord(token))) continue;
				const list = this.byFirstWord.get(tokens[0]!) ?? [];
				list.push({ path: input.path, title: input.title, text, tokens });
				this.byFirstWord.set(tokens[0]!, list);
				// D12: single-word titles and aliases of at least five letters; distance 1, or 2 from nine letters.
				const letters = (text.match(/\p{L}/gu) ?? []).length;
				if (tokens.length === 1 && letters >= 5 && /^\p{L}+$/u.test(tokens[0]!)) {
					const index = this.references.push({ path: input.path, title: input.title, form: text, key: tokens[0]!, distance: letters >= 9 ? 2 : 1 }) - 1;
					for (const variant of deletions(tokens[0]!, letters >= 9 ? 2 : 1)) {
						const list = this.deletionIndex.get(variant) ?? [];
						list.push(index);
						this.deletionIndex.set(variant, list);
					}
				}
			}
		}
		this.revision = revision.sort().join('\u0002');
	}

	isKnown(form: string): boolean { return this.known.has(formKey(form, false)); }

	/** References within their Damerau–Levenshtein limit of `word` (lower case), excluding exact names. */
	nearMisses(word: string): NearMissReference[] {
		const found = new Set<number>();
		for (const variant of deletions(word, word.length >= 7 ? 2 : 1)) for (const index of this.deletionIndex.get(variant) ?? []) found.add(index);
		return [...found].map(index => this.references[index]!).filter(reference => {
			const distance = osaDistance(word, reference.key, reference.distance);
			return distance > 0 && distance <= reference.distance;
		});
	}
}

/** The word and every form with up to `depth` characters deleted. */
function deletions(word: string, depth: number): Set<string> {
	const result = new Set([word]);
	let frontier = [word];
	for (let level = 0; level < depth; level++) {
		const next: string[] = [];
		for (const item of frontier) for (let index = 0; index < item.length; index++) {
			const shorter = item.slice(0, index) + item.slice(index + 1);
			if (!result.has(shorter)) { result.add(shorter); next.push(shorter); }
		}
		frontier = next;
	}
	return result;
}

/** Optimal string alignment (restricted Damerau–Levenshtein) distance, stopping above `limit`. */
export function osaDistance(left: string, right: string, limit: number): number {
	if (Math.abs(left.length - right.length) > limit) return limit + 1;
	let before: number[] = [], previous = Array.from({ length: right.length + 1 }, (_unused, index) => index);
	for (let i = 1; i <= left.length; i++) {
		const current = [i];
		let best = i;
		for (let j = 1; j <= right.length; j++) {
			const cost = left[i - 1] === right[j - 1] ? 0 : 1;
			let value = Math.min(previous[j]! + 1, current[j - 1]! + 1, previous[j - 1]! + cost);
			if (i > 1 && j > 1 && left[i - 1] === right[j - 2] && left[i - 2] === right[j - 1]) value = Math.min(value, before[j - 2]! + 1);
			current.push(value);
			best = Math.min(best, value);
		}
		if (best > limit) return limit + 1;
		before = previous; previous = current;
	}
	return previous[right.length]!;
}

// ---------------------------------------------------------------------------------------------------------
// Compiled rules

interface CompiledTerm { term: EffectiveTerm; variants: RegExp | null; preferred: RegExp }
interface CompiledAvoid { rule: EffectiveAvoid; pattern: RegExp }
/** One character sheet's patterns; its hits are scanned everywhere and decided only in that character's voice. */
interface CompiledVoice { sheet: EffectiveCharacterSheet; terms: (CompiledTerm & { term: EffectiveCharacterTerm })[]; avoid: CompiledAvoid[] }
export interface ConsistencyRules {
	/** Everything findings depend on. */
	key: string;
	/** What per-scene hits depend on (terminology and Avoid rules and Lore names, not conventions or exceptions). */
	hitsKey: string;
	terms: CompiledTerm[];
	/** Character style sheets (empty without any). */
	voices: CompiledVoice[];
	lore: LoreNames;
}

const escape = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
/** A form as a pattern: whole words, any run of spaces between words, either apostrophe. */
const formPattern = (form: string): string => escape(form).replace(/\s+/gu, '\\s+').replace(/['’]/gu, "['’]");
const BEFORE = '(?<![\\p{L}\\p{N}\\p{M}_]|[\\p{L}\\p{N}]-)', AFTER = '(?![\\p{L}\\p{N}\\p{M}_]|-[\\p{L}\\p{N}])';
const wholeForms = (forms: readonly string[], matchCase: boolean): RegExp =>
	new RegExp(`${BEFORE}(?:${[...forms].sort((a, b) => b.length - a.length).map(formPattern).join('|')})${AFTER}`, matchCase ? 'gu' : 'giu');

const compileTerm = <T extends EffectiveTerm>(term: T): CompiledTerm & { term: T } =>
	({ term, preferred: wholeForms([term.preferred], false), variants: term.variants.length ? wholeForms(term.variants, term.matchCase) : null });

export function compileRules(style: EffectiveStyle, lore: LoreNames): ConsistencyRules {
	const voices = (style.characters ?? []).map((sheet): CompiledVoice => ({ sheet, terms: sheet.terms.map(compileTerm),
		avoid: sheet.avoid.map(rule => ({ rule, pattern: wholeForms(rule.forms, rule.matchCase) })) }));
	const voicePatterns = voices.flatMap(voice => [...voice.sheet.terms.map(term => [term.id, term.preferred, term.variants, term.matchCase]),
		...voice.sheet.avoid.map(rule => [rule.id, rule.forms, rule.matchCase])]);
	// Without character rules the hits key is exactly the general one.
	const patterns = JSON.stringify(style.terms.map(term => [term.id, term.preferred, term.variants, term.matchCase])) + (voicePatterns.length ? JSON.stringify(voicePatterns) : '');
	return {
		key: `${style.key}\u0000${lore.revision}`,
		hitsKey: `${patterns}\u0000${lore.revision}`,
		lore,
		terms: style.terms.map(compileTerm),
		voices,
	};
}

// ---------------------------------------------------------------------------------------------------------
// Per-scene hits

/** One raw candidate in a scene's visible text. `group` and `form` identify what it would be grouped with. */
export interface SceneHit { category: ConsistencyCategory | 'term' | 'quotes' | 'avoid'; group: string; form: string; from: number; to: number; initial: boolean; data?: number }
export interface SceneHits {
	hits: SceneHit[];
	/** Capitalized-only word candidates for Lore near-misses: folded lower-case stem → spans; null once seen lower case. */
	capitalized: Map<string, [number, number][] | null>;
	/** The scene's lower-case (folded) vocabulary, to look up closed compounds without keeping every word's spans. */
	words: Set<string>;
	/** Open pairs of two uncommon words by their joined key; they matter only when a closed or hyphenated form exists. */
	open: Map<string, [number, number][]>;
}

const POSSESSIVE = /['’]s$/u;
const isAllCaps = (text: string): boolean => (text.match(/\p{L}/gu) ?? []).length > 1 && text === text.toLocaleUpperCase() && text !== text.toLocaleLowerCase();
const startsUpper = (text: string): boolean => /^\p{Lu}/u.test(text);

/** Whether visible offset `from` starts a word that opens a sentence, a line or a dialogue passage. */
function initialWords(parts: SceneParts): Set<number> {
	const initial = new Set<number>();
	for (const sentence of parts.sentences) initial.add(sentence.first);
	for (const passage of parts.dialogue) initial.add(passage.first);
	return initial;
}

function tokenAt(parts: SceneParts, offset: number): number {
	let low = 0, high = parts.from.length;
	while (low < high) { const mid = (low + high) >>> 1; if (parts.from[mid]! < offset) low = mid + 1; else high = mid; }
	return low < parts.from.length && parts.from[low] === offset ? low : -1;
}

export function sceneHits(parts: SceneParts, rules: ConsistencyRules): SceneHits {
	const { text } = parts;
	const hits: SceneHit[] = [];
	const initial = initialWords(parts);
	const capitalized = new Map<string, [number, number][] | null>();
	const words = new Set<string>();
	const open = new Map<string, [number, number][]>();
	const source = (index: number): string => text.slice(parts.from[index], parts.to[index]);
	const joined = (index: number): boolean => index + 1 < parts.lower.length && parts.sentenceOf[index] === parts.sentenceOf[index + 1]
		&& /^[ \t]+$/u.test(text.slice(parts.to[index], parts.from[index + 1]));

	for (let index = 0; index < parts.lower.length; index++) {
		const lower = fold(parts.lower[index]!), original = source(index), from = parts.from[index]!, to = parts.to[index]!;
		const first = initial.has(index);
		words.add(lower);
		const spelling = SPELLING_FORMS.get(lower);
		if (spelling) hits.push({ category: 'spelling', group: spelling.pair, form: spelling.variety, from, to, initial: first });
		const stem = lower.replace(POSSESSIVE, '');
		const stemTo = to - (lower.length - stem.length);
		if (TITLE_WORDS.has(stem) && !first && !isAllCaps(original) && !(joined(index) && startsUpper(source(index + 1))))
			hits.push({ category: 'capitalization', group: `title:${stem}`, form: startsUpper(original) ? 'upper' : 'lower', from, to: stemTo, initial: false });
		// Compounds: hyphenated words and open pairs of two uncommon words (closed forms are looked up when combining).
		if (lower.includes('-')) {
			const pieces = lower.split('-');
			if (pieces.length === 2 && pieces.every(piece => /^\p{L}{2,}$/u.test(piece)))
				hits.push({ category: 'compounds', group: pieces.join(''), form: 'hyphen', from, to, initial: first });
		} else if (joined(index) && /^\p{L}{2,}$/u.test(lower)) {
			const next = fold(parts.lower[index + 1]!);
			if (/^\p{L}{2,}$/u.test(next) && !isCommonWord(lower) && !isCommonWord(next)) {
				const spans = open.get(lower + next), span: [number, number] = [from, parts.to[index + 1]!];
				if (spans) spans.push(span); else open.set(lower + next, [span]);
			}
		}
		// Numbers written as words.
		const value = NUMBER_WORDS.get(lower);
		if (value !== undefined) hits.push({ category: 'numbers', group: 'numbers', form: 'words', from, to, initial: first, data: value });
		// Near-miss candidates: words always written with a capital.
		if (stem.length >= 5 && /^\p{L}+$/u.test(stem) && !isCommonWord(stem) && !SPELLING_FORMS.has(stem)) {
			if (!startsUpper(original)) capitalized.set(stem, null);
			else if (capitalized.get(stem) !== null) {
				const spans = capitalized.get(stem);
				if (spans) spans.push([from, stemTo]); else capitalized.set(stem, [[from, stemTo]]);
			}
		}
		// Lore names (applicable titles and aliases) as written, for capitalization differences; a one-word name also
		// matches its possessive ("Citadel's"), whose span is the name alone.
		const possessive = stem !== lower ? (rules.lore.byFirstWord.get(stem) ?? []).filter(entry => entry.tokens.length === 1) : [];
		for (const name of [...rules.lore.byFirstWord.get(lower) ?? [], ...possessive]) {
			let last = index, matched = true;
			for (let step = 1; step < name.tokens.length; step++) {
				if (!joined(last) || fold(parts.lower[last + 1]!) !== name.tokens[step]) { matched = false; break; }
				last++;
			}
			if (!matched) continue;
			const end = name.tokens.length === 1 && name.tokens[0] !== lower ? stemTo : parts.to[last]!;
			hits.push({ category: 'lore', group: `${name.path}\u0000${name.text}`, form: text.slice(from, end).replace(/\s+/gu, ' '), from, to: end, initial: first });
		}
	}

	// Digits.
	for (const match of text.matchAll(/(?<![\p{L}\p{N}\p{Sc}#/.,:-])\d{1,3}(?![\p{L}\p{N}%°/]|[.,:/-]\d)/gu)) {
		const from = match.index, token = tokenAt(parts, from);
		hits.push({ category: 'numbers', group: 'numbers', form: 'digits', from, to: from + match[0].length, initial: token >= 0 && initial.has(token), data: Number(match[0]) });
	}
	// Dialogue quotation marks: passages of each style that are not quoted inside the other style.
	const doubles = dialogueRanges(text, 'double'), singles = dialogueRanges(text, 'single');
	const inside = (range: { from: number; to: number }, others: readonly { from: number; to: number }[]) => others.some(other => other.from < range.from && range.to < other.to);
	for (const range of doubles) if (!inside(range, singles)) hits.push({ category: 'quotes', group: 'quotes', form: 'double', from: range.from, to: range.to, initial: false });
	for (const range of singles) if (!inside(range, doubles)) hits.push({ category: 'quotes', group: 'quotes', form: 'single', from: range.from, to: range.to, initial: false });
	// Quotation mark form: every double mark, and the marks around recognized single-quoted passages. `data`: 1 opens, 2 closes.
	const edges = new Map<number, number>();
	for (const range of [...doubles, ...singles]) { edges.set(range.from, 1); edges.set(range.to - 1, 2); }
	for (const match of text.matchAll(/["“”]/gu)) hits.push({ category: 'punctuation', group: 'quoteForm', form: match[0] === '"' ? 'straight' : 'curly', from: match.index, to: match.index + 1, initial: false, data: edges.get(match.index) ?? 0 });
	for (const range of singles) for (const at of [range.from, range.to - 1]) {
		hits.push({ category: 'punctuation', group: 'quoteForm', form: text[at] === "'" ? 'straight' : 'curly', from: at, to: at + 1, initial: false, data: edges.get(at) ?? 0 });
	}
	// Apostrophes between two letters.
	for (const match of text.matchAll(/(?<=\p{L})['’](?=\p{L})/gu)) {
		if (edges.has(match.index)) continue;
		hits.push({ category: 'punctuation', group: 'apostrophes', form: match[0] === "'" ? 'straight' : 'curly', from: match.index, to: match.index + 1, initial: false });
	}
	// Ellipses.
	for (const match of text.matchAll(/…|(?<!\.)\.\.\.(?!\.)|(?<![.\S])\.(?: \.){2}(?! ?\.)/gu))
		hits.push({ category: 'punctuation', group: 'ellipsis', form: match[0] === '…' ? 'character' : match[0] === '...' ? 'periods' : 'spaced', from: match.index, to: match.index + match[0].length, initial: false });
	// Dashes between two words or numbers.
	for (const match of text.matchAll(/(?<=[\p{L}\p{N}])(?:(—|--)|( (?:—|–|--) ))(?=[\p{L}\p{N}])/gu)) {
		const mark = match[0].trim();
		const form = mark === '--' ? 'hyphens' : match[1] ? 'em-closed' : mark === '—' ? 'em-spaced' : 'en-spaced';
		hits.push({ category: 'punctuation', group: 'dash', form, from: match.index, to: match.index + match[0].length, initial: false });
	}
	// Terminology rules: variants, and other capitalizations of a Match case rule's preferred form. Character sheet terms are
	// scanned the same way; their hits are decided only in that character's voice when combining.
	const voiceTerms = new Set((rules.voices ?? []).flatMap(voice => voice.terms));
	for (const compiled of [...rules.terms, ...voiceTerms]) {
		const { term } = compiled;
		const preferred = [...text.matchAll(compiled.preferred)].map(match => ({ from: match.index, to: match.index + match[0].length, text: match[0] }));
		// A character's preferred form is accepted in their voice whatever the general rules say, so its occurrences are hits too.
		if (voiceTerms.has(compiled)) for (const range of preferred) {
			if (term.matchCase && range.text !== term.preferred) continue;
			const token = tokenAt(parts, range.from);
			hits.push({ category: 'term', group: term.id, form: 'preferred', from: range.from, to: range.to, initial: token >= 0 && initial.has(token) });
		}
		// A variant inside an occurrence of the preferred form itself ("Mr" in "Mr.") is not a deviation.
		const exact = term.matchCase ? preferred.filter(range => range.text === term.preferred) : preferred;
		const taken = new Set<number>();
		if (compiled.variants) for (const match of text.matchAll(compiled.variants)) {
			const from = match.index, to = from + match[0].length;
			if (exact.some(range => range.from < to && from < range.to)) continue;
			const token = tokenAt(parts, from);
			taken.add(from);
			hits.push({ category: 'term', group: term.id, form: 'variant', from, to, initial: token >= 0 && initial.has(token) });
		}
		if (term.matchCase) for (const range of preferred) {
			if (range.text === term.preferred || isAllCaps(range.text) || taken.has(range.from)) continue;
			const token = tokenAt(parts, range.from), first = token >= 0 && initial.has(token);
			if (first && range.text.slice(1) === term.preferred.slice(1)) continue;
			hits.push({ category: 'term', group: term.id, form: 'case', from: range.from, to: range.to, initial: first });
		}
	}
	// Avoid rules of character sheets: every whole-word occurrence of an avoided form.
	for (const { rule, pattern } of (rules.voices ?? []).flatMap(voice => voice.avoid)) for (const match of text.matchAll(pattern)) {
		const token = tokenAt(parts, match.index);
		hits.push({ category: 'avoid', group: rule.id, form: 'avoid', from: match.index, to: match.index + match[0].length, initial: token >= 0 && initial.has(token) });
	}
	return { hits, capitalized, words, open };
}

// ---------------------------------------------------------------------------------------------------------
// Findings

export interface FindingSpan {
	scene: number; from: number; to: number; form: string;
	/** A deviation's correction, or null. */
	replacement: string | null;
	reason?: string;
	/** A variant occurrence's other forms: replacing one occurrence with one of them is the author's explicit choice. */
	alternatives?: { label: string; replacement: string }[];
	/** A character-rule occurrence's voice: the POV narration, or the attributed dialogue and its tag. */
	voice?: VoiceAt;
}
/** A named character's share of a form's occurrences (the variant breakdown, CS-07). */
export interface FormVoice { path: string; name: string; count: number }
export interface FindingForm {
	form: string; label: string; count: number;
	/** Occurrences per named voice, most first (only when voices are known), and the rest. */
	voices?: FormVoice[]; other?: number;
}
/** A character whose voice holds a finding's occurrences, or whose rule a finding comes from. */
export interface FindingCharacter { path: string; name: string }

/** What *Set as preferred* records: a terminology rule, or a convention value per form. */
export type PreferenceAction =
	| { kind: 'term'; matchCase: boolean; choices: readonly string[]; variants: readonly string[] }
	| { kind: 'convention'; key: ConventionKey; values: Readonly<Record<string, string>> };

/** How *Open in Find and Replace* represents a finding, and what it cannot represent. */
export interface FindHandoff { query: string; replacement: string; matchCase: boolean; wholeWord: boolean; preserveCase: boolean; disclosure: string | null }

export interface ConsistencyFinding {
	key: string;
	kind: FindingKind;
	category: ConsistencyCategory;
	title: string;
	forms: FindingForm[];
	/** The rule a deviation conflicts with, and its owner. */
	rule: { label: string; owner: StyleOwnerKind } | null;
	/** The character whose sheet the rule belongs to (a voice-rule deviation). */
	voice?: FindingCharacter;
	/** An Avoid rule's finding: it can be allowed only by this book against a Series sheet rule. */
	avoided?: true;
	/** Characters whose voice holds occurrences: offered as owners of Set as preferred and Allow (CS-07). */
	characters?: FindingCharacter[];
	spans: FindingSpan[];
	note: string | null;
	/** Why no occurrence can be replaced from Consistency, if so. */
	reviewOnly: string | null;
	preference: PreferenceAction | null;
	/** The forms *Allow variants* records as an exception. */
	allow: { forms: string[]; matchCase: boolean } | null;
	/** A Lore near-miss that is a different name: records that this pairing alone is intended. */
	distinct: { forms: string[]; name: string } | null;
	find: FindHandoff | null;
}

export interface ConsistencyReport {
	findings: ConsistencyFinding[];
	variants: number;
	deviations: number;
	occurrences: number;
}

interface CollectedHit extends SceneHit { scene: number; text: string; voice?: VoiceAt | null }

/** A surface scene for combining: its parts, its cached hits and, when known, its voices. */
export interface ConsistencyScene { ref: SceneRef; hits: SceneHits; voices?: SceneVoices }
/** Display names of characters. */
export interface VoiceNames { title(path: string): string }

const VOICE_CATEGORY: Record<VoiceConventionKey, SceneHit['category']> = { spelling: 'spelling', titles: 'capitalization', numbers: 'numbers' };
/** Character exceptions cover words, never punctuation (house style, CS-03). */
const WORD_CATEGORIES = new Set<SceneHit['category']>(['spelling', 'capitalization', 'compounds', 'numbers', 'term', 'avoid', 'lore']);
const coversScope = (voice: VoiceAt | null | undefined, path: string, scope: VoiceScope | undefined): boolean =>
	!!voice && voice.path === path && (!scope || scope === voice.source);

const PUNCTUATION_LABELS: Record<string, Record<string, string>> = {
	quotes: { double: 'Double quotation marks', single: 'Single quotation marks' },
	quoteForm: { curly: 'Curly quotation marks', straight: 'Straight quotation marks' },
	apostrophes: { curly: 'Curly apostrophes', straight: 'Straight apostrophes' },
	ellipsis: { character: 'Ellipsis character (…)', periods: 'Three periods (...)', spaced: 'Spaced periods (. . .)' },
	dash: { 'em-closed': 'Closed em dash (a—b)', 'em-spaced': 'Spaced em dash (a — b)', 'en-spaced': 'Spaced en dash (a – b)', hyphens: 'Double hyphen (--)' },
};
const PUNCTUATION_MARKS: Record<string, Record<string, string>> = {
	quoteForm: { curly: '“', straight: '"' }, apostrophes: { curly: '’', straight: "'" },
	ellipsis: { character: '…', periods: '...', spaced: '. . .' }, dash: { 'em-closed': '—', 'em-spaced': ' — ', 'en-spaced': ' – ', hyphens: '--' },
};
const CONVENTION_GROUP: Record<string, ConventionKey> = { quotes: 'quotes', quoteForm: 'quoteForm', apostrophes: 'apostrophes', ellipsis: 'ellipsis', dash: 'dash' };

const ownerName = (owner: StyleOwnerKind) => owner === 'project' ? 'this project' : 'this Series';
const capitalizeFirst = (text: string): string => text.replace(/\p{L}/u, letter => letter.toLocaleUpperCase());
const lowerFirst = (text: string): string => text.replace(/\p{L}/u, letter => letter.toLocaleLowerCase());
const plural = (count: number, one: string, many = `${one}s`) => `${count.toLocaleString()} ${count === 1 ? one : many}`;
/** A terminology deviation's correction: the exact preferred form with Match case, otherwise in the occurrence's case. */
const termReplacement = (term: EffectiveTerm, hit: { initial: boolean; text: string }): string => term.matchCase
	? (hit.initial && /^\p{Ll}/u.test(term.preferred) ? capitalizeFirst(term.preferred) : term.preferred)
	: applyCasePolicy(hit.text, term.preferred, true);

/** Whether a Spelling, Titles without a name or Numbers hit follows the convention's value. */
function conforms(key: VoiceConventionKey, value: string | number, hit: SceneHit & { text: string }): boolean {
	if (key === 'spelling') {
		const form = SPELLING_FORMS.get(fold(hit.text.toLowerCase()))!;
		return form.variety === value || (value === 'british' && !!form.ize);
	}
	if (key === 'titles') return hit.form === (value === 'capitalized' ? 'upper' : 'lower');
	return hit.form === 'digits' ? hit.data! >= (value as number) : hit.data! < (value as number);
}

/** Combine the surface's scene hits into findings under the effective style sheet. Frequency never decides a preference. */
export function combineConsistency(scenes: readonly ConsistencyScene[], style: EffectiveStyle, rules: ConsistencyRules, names?: VoiceNames): ConsistencyReport {
	// Voices are known when the caller attributed them (the plugin always does); without them nothing below changes.
	const voiced = scenes.some(scene => scene.voices);
	const voiceOf = (scene: number, from: number): VoiceAt | null => {
		const entry = scenes[scene]!;
		return entry.voices ? voiceAt(entry.ref.parts, entry.voices, from) : null;
	};
	const all: CollectedHit[] = [];
	scenes.forEach(({ ref, hits }, scene) => {
		for (const hit of hits.hits) all.push({ ...hit, scene, text: ref.parts.text.slice(hit.from, hit.to), ...(voiced ? { voice: voiceOf(scene, hit.from) } : {}) });
	});
	const spanKey = (hit: { scene: number; from: number; to: number }) => `${hit.scene}:${hit.from}:${hit.to}`;
	const claimed = new Set<string>();
	/** Occurrences a character sheet decided without a finding (conforming, allowed or excepted in that voice): never counted. */
	const suppressed = new Set<string>();
	const taken = (hit: { scene: number; from: number; to: number }) => claimed.has(spanKey(hit)) || suppressed.has(spanKey(hit));
	const findings: ConsistencyFinding[] = [];
	const characterName = (path: string): string => names?.title(path) ?? path.split('/').pop()?.replace(/\.md$/iu, '') ?? path;

	// Exceptions always outrank rules (D10): an occurrence of a permitted form is never a finding.
	const distinctNames = style.exceptions.filter(exception => exception.distinctFrom).map(exception => ({
		keys: new Set(exception.forms.map(form => formKey(form, false))), other: formKey(exception.distinctFrom!, false) }));
	/** Whether the author recorded `form` and `name` as different names (in either direction). */
	const different = (form: string, name: string): boolean => {
		const left = formKey(form, false), right = formKey(name, false);
		return distinctNames.some(entry => (entry.keys.has(left) && entry.other === right) || (entry.keys.has(right) && entry.other === left));
	};
	/** Different names recorded in a character's sheet end that near-miss pairing in that character's voice only. */
	const voiceDistinct = new Map((rules.voices ?? []).map(voice => [voice.sheet.character, voice.sheet.exceptions.filter(exception => exception.distinctFrom)
		.map(exception => ({ keys: new Set(exception.forms.map(form => formKey(form, false))), other: formKey(exception.distinctFrom!, false), scope: exception.scope }))] as const));
	const voiceDifferent = (hit: CollectedHit, form: string, reference: { form: string; title: string }): boolean => {
		const entries = hit.voice ? voiceDistinct.get(hit.voice.path) : undefined;
		if (!entries?.length) return false;
		const left = formKey(form, false);
		return [reference.form, reference.title].some(name => {
			const right = formKey(name, false);
			return entries.some(entry => coversScope(hit.voice, hit.voice!.path, entry.scope)
				&& ((entry.keys.has(left) && entry.other === right) || (entry.keys.has(right) && entry.other === left)));
		});
	};
	const exceptions = style.exceptions.filter(exception => !exception.distinctFrom).map(exception => ({ keys: new Set(exception.forms.map(form => formKey(form, exception.matchCase))),
		matchCase: exception.matchCase, context: exception.context ? formKey(exception.context, false) : null }));
	const excepted = (hit: CollectedHit): boolean => {
		if (!exceptions.length) return false;
		const written = hit.text.trim();
		return exceptions.some(exception => {
			if (!exception.keys.has(formKey(written, exception.matchCase))) return false;
			if (!exception.context) return true;
			const sentence = occurrence(scenes[hit.scene]!.ref, hit.from, hit.to).context;
			return formKey(sentence, false).includes(exception.context);
		});
	};
	const indexed = new Map<string, CollectedHit[]>();
	for (const hit of all) {
		if (excepted(hit)) continue;
		for (const key of [hit.category, `${hit.category}\u0000${hit.group}`]) { const list = indexed.get(key); if (list) list.push(hit); else indexed.set(key, [hit]); }
	}
	const byGroup = (category: SceneHit['category'], group?: string) =>
		(indexed.get(group === undefined ? category : `${category}\u0000${group}`) ?? []).filter(hit => !taken(hit));
	const claim = (spans: readonly FindingSpan[]) => { for (const span of spans) claimed.add(spanKey(span)); };
	const formCounts = (hits: readonly CollectedHit[], label: (hit: CollectedHit) => string): FindingForm[] => {
		const counts = new Map<string, FindingForm>();
		const perVoice = new Map<string, Map<string, number>>();
		for (const hit of hits) {
			const name = label(hit), entry = counts.get(name);
			if (entry) entry.count++; else counts.set(name, { form: name, label: name, count: 1 });
			if (!voiced) continue;
			const voices = perVoice.get(name) ?? new Map<string, number>(), path = hit.voice?.path ?? '';
			voices.set(path, (voices.get(path) ?? 0) + 1);
			perVoice.set(name, voices);
		}
		// The per-voice breakdown (CS-07): named voices, most first, and everything else.
		if (voiced) for (const [name, entry] of counts) {
			const voices = perVoice.get(name)!;
			entry.voices = [...voices].filter(([path]) => path).map(([path, count]) => ({ path, name: characterName(path), count }))
				.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name));
			entry.other = voices.get('') ?? 0;
		}
		return [...counts.values()].sort((a, b) => a.form.localeCompare(b.form));
	};
	const conventionRule = (key: ConventionKey) => {
		const convention = style.conventions[key], definition = conventionDefinition(key);
		const value = definition.options?.find(option => option.id === convention.value)?.label ?? String(convention.value);
		return { label: `${definition.label}: ${value} (${ownerName(convention.status === 'inherited' ? 'series' : 'project')})`, owner: convention.status === 'inherited' ? 'series' as const : 'project' as const };
	};
	const loreConflict = (forms: readonly string[]): string | null => {
		const known = forms.filter(form => rules.lore.isKnown(form));
		return known.length ? `${known.map(form => `“${form}”`).join(', ')} ${known.length === 1 ? 'is a' : 'are'} Lore ${known.length === 1 ? 'title or alias' : 'titles or aliases'}. The rule is shown for review; Lore names are never corrected automatically.` : null;
	};

	/** Deviations from a Spelling, Titles or Numbers value, grouped as each convention groups them. */
	function conventionFindings(key: VoiceConventionKey, wrong: readonly CollectedHit[], value: string | number, rule: { label: string; owner: StyleOwnerKind }, prefix: string,
		voice: FindingCharacter | null): void {
		const voiceSpan = (hit: CollectedHit) => voice && hit.voice ? { voice: hit.voice } : {};
		const groups = new Map<string, CollectedHit[]>();
		for (const hit of wrong) {
			const group = key === 'numbers' ? `${hit.form}:${hit.data!}` : hit.group;
			const list = groups.get(group) ?? []; list.push(hit); groups.set(group, list);
		}
		const owned = voice ? { voice } : {};
		for (const [group, hits] of groups) {
			if (key === 'spelling') {
				const target = SPELLING_FORMS.get(fold(hits[0]!.text.toLowerCase()))!.counterpart;
				const spans = hits.map((hit): FindingSpan => ({ scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: applyCasePolicy(hit.text, target, true), ...voiceSpan(hit) }));
				claim(spans);
				findings.push({ key: `deviation:${prefix}spelling:${group}`, kind: 'deviation', category: 'spelling', title: `${fold(hits[0]!.text.toLowerCase())} → ${target}`,
					forms: formCounts(hits, hit => hit.text.toLowerCase()), rule, ...owned, spans, note: null, reviewOnly: null, preference: null,
					distinct: null, allow: { forms: [fold(hits[0]!.text.toLowerCase())], matchCase: false }, find: voice ? null : handoff(hits, target, false, true) });
			} else if (key === 'titles') {
				const fix = (text: string) => value === 'capitalized' ? capitalizeFirst(text) : lowerFirst(text);
				const spans = hits.map((hit): FindingSpan => ({ scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: fix(hit.text), ...voiceSpan(hit) }));
				claim(spans);
				findings.push({ key: `deviation:${prefix}${group}`, kind: 'deviation', category: 'capitalization', title: `${hits[0]!.text} → ${fix(hits[0]!.text)}`,
					forms: formCounts(hits, hit => hit.text), rule, ...owned, spans, note: 'A title used on its own in a sentence.', reviewOnly: null, preference: null,
					distinct: null, allow: { forms: [hits[0]!.text], matchCase: true },
					find: voice ? null : handoff(hits, fix(hits[0]!.text), true, false, 'Find also matches the title before a name and at the start of a sentence; review each match.') });
			} else {
				const number = hits[0]!.data!, digits = hits[0]!.form === 'digits';
				const word = numberWord(number);
				const spans = hits.map((hit): FindingSpan => {
					const replacement = digits ? (word ? (hit.initial ? capitalizeFirst(word) : word) : null) : String(number);
					return { scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement, ...(replacement === null ? { reason: 'Only numbers up to ninety-nine are spelled out automatically.' } : {}), ...voiceSpan(hit) };
				});
				claim(spans);
				findings.push({ key: `deviation:${prefix}numbers:${group}`, kind: 'deviation', category: 'numbers', title: `${digits ? number : word ?? number} → ${digits ? word ?? 'words' : number}`,
					forms: formCounts(hits, hit => hit.text.toLowerCase()), rule, ...owned, spans, note: null, reviewOnly: null, preference: null,
					distinct: null, allow: { forms: [hits[0]!.text.toLowerCase()], matchCase: false },
					find: voice ? null : digits && word ? handoff(hits, word, false, true, 'Find also matches the number inside dates, lists and headings; review each match.')
						: !digits ? handoff(hits, String(number), false, false, null) : null });
			}
		}
	}

	// 0. Character style sheets (CS-01, CS-09): in a character's voice their sheet decides first, before every general rule
	// and general exception. Occurrences it accepts (conforming, allowed or excepted) leave the general rules and the
	// variant groups without a finding; the rest become that character's deviations.
	if (voiced && rules.voices?.length) {
		// Each voice's hits, indexed by category and by category and group, as the general rules index theirs.
		const byVoice = new Map<string, Map<string, CollectedHit[]>>();
		for (const hit of all) {
			if (!hit.voice) continue;
			const index = byVoice.get(hit.voice.path) ?? new Map<string, CollectedHit[]>();
			byVoice.set(hit.voice.path, index);
			for (const key of ['', hit.category, `${hit.category}\u0000${hit.group}`]) { const list = index.get(key); if (list) list.push(hit); else index.set(key, [hit]); }
		}
		for (const compiled of rules.voices) {
			const { sheet } = compiled, path = sheet.character, index = byVoice.get(path);
			if (!index) continue;
			const hits = index.get('')!, group = (category: SceneHit['category'], name?: string) => index.get(name === undefined ? category : `${category}\u0000${name}`) ?? [];
			const character: FindingCharacter = { path, name: characterName(path) };
			const owned = (owner: StyleOwnerKind, scope: VoiceScope | undefined) => `(${character.name}${scope ? `’s ${scope}` : ''}, ${ownerName(owner)})`;
			const voiceExceptions = sheet.exceptions.filter(exception => !exception.distinctFrom).map(exception => ({
				keys: new Set(exception.forms.map(form => formKey(form, exception.matchCase))), matchCase: exception.matchCase,
				context: exception.context ? formKey(exception.context, false) : null, scope: exception.scope }));
			if (voiceExceptions.length) for (const hit of hits) {
				if (!WORD_CATEGORIES.has(hit.category)) continue;
				const written = hit.text.trim();
				if (voiceExceptions.some(exception => coversScope(hit.voice, path, exception.scope) && exception.keys.has(formKey(written, exception.matchCase))
					&& (!exception.context || formKey(occurrence(scenes[hit.scene]!.ref, hit.from, hit.to).context, false).includes(exception.context)))) suppressed.add(spanKey(hit));
			}
			// A general term sharing a form with one of this sheet's terms does not apply in this voice.
			for (const { term, by } of sheet.shadowsGeneral) for (const hit of group('term', term.id)) {
				if (coversScope(hit.voice, path, by.scope)) suppressed.add(spanKey(hit));
			}
			// The character's preferred forms are accepted in their voice (a general convention or rule does not flag them).
			for (const { term } of compiled.terms) for (const hit of group('term', term.id)) {
				if (hit.form === 'preferred' && coversScope(hit.voice, path, term.scope) && !taken(hit)) suppressed.add(spanKey(hit));
			}
			for (const { term } of compiled.terms) {
				const found = group('term', term.id).filter(hit => hit.form !== 'preferred' && coversScope(hit.voice, path, term.scope) && !taken(hit));
				if (!found.length) continue;
				const conflict = loreConflict(term.variants);
				const spans = found.map((hit): FindingSpan => ({ scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: conflict ? null : termReplacement(term, hit), voice: hit.voice! }));
				claim(spans);
				findings.push({ key: `deviation:voice:${path}:term:${term.id}`, kind: 'deviation', category: 'terminology', title: `${[...new Set(found.map(hit => hit.text))].slice(0, 3).join(', ')} → ${term.preferred}`,
					forms: formCounts(found, hit => hit.text), rule: { label: `Prefer “${term.preferred}”${term.matchCase ? ' (match case)' : ''} ${owned(term.owner, term.scope)}`, owner: term.owner },
					voice: character, spans, note: term.note ?? null, reviewOnly: conflict, preference: null, distinct: null,
					allow: { forms: [...new Set(found.map(hit => hit.text))], matchCase: term.matchCase }, find: null });
			}
			for (const { rule } of compiled.avoid) {
				const found = group('avoid', rule.id).filter(hit => coversScope(hit.voice, path, rule.scope) && !taken(hit));
				if (!found.length) continue;
				const forms = [...new Set(found.map(hit => hit.text))];
				const spans = found.map((hit): FindingSpan => ({ scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: null,
					reason: 'An avoided form has no replacement; change the wording yourself.', voice: hit.voice! }));
				claim(spans);
				findings.push({ key: `deviation:voice:${path}:avoid:${rule.id}`, kind: 'deviation', category: 'terminology', title: `${character.name} avoids ${forms.slice(0, 3).map(form => `“${form}”`).join(', ')}`,
					forms: formCounts(found, hit => hit.text), rule: { label: `Avoid ${rule.forms.map(form => `“${form}”`).join(', ')}${rule.matchCase ? ' (match case)' : ''} ${owned(rule.owner, rule.scope)}`, owner: rule.owner },
					voice: character, avoided: true, spans, note: rule.note ?? null,
					reviewOnly: `${character.name} avoids this. There is no replacement: change the wording yourself${rule.owner === 'series' ? ', or allow it for this book' : ''}.`,
					preference: null, distinct: null, allow: rule.owner === 'series' ? { forms, matchCase: rule.matchCase } : null, find: null });
			}
			for (const key of ['spelling', 'titles', 'numbers'] as const) {
				const convention = sheet.conventions[key];
				if (convention.status === 'unset') continue;
				const found = group(VOICE_CATEGORY[key]).filter(hit => coversScope(hit.voice, path, convention.scope) && !taken(hit));
				const value = convention.value;
				const wrong = convention.allowed || value === null ? [] : found.filter(hit => !conforms(key, value, hit));
				const deviating = new Set(wrong);
				for (const hit of found) if (!deviating.has(hit)) suppressed.add(spanKey(hit));
				if (!wrong.length || value === null) continue;
				const definition = conventionDefinition(key), owner: StyleOwnerKind = convention.status === 'inherited' ? 'series' : 'project';
				const shown = definition.options?.find(option => option.id === value)?.label ?? String(value);
				conventionFindings(key, wrong, value, { label: `${definition.label}: ${shown} ${owned(owner, convention.scope)}`, owner }, `voice:${path}:`, character);
			}
		}
	}

	// 1. Terminology rules: explicit, so they come first and claim their occurrences.
	for (const { term } of rules.terms) {
		const hits = byGroup('term', term.id);
		if (!hits.length) continue;
		const conflict = loreConflict(term.variants);
		const spans = hits.map((hit): FindingSpan => ({ scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: conflict ? null : termReplacement(term, hit) }));
		claim(spans);
		findings.push({ key: `deviation:term:${term.id}`, kind: 'deviation', category: 'terminology', title: `${[...new Set(hits.map(hit => hit.text))].slice(0, 3).join(', ')} → ${term.preferred}`,
			forms: formCounts(hits, hit => hit.text), rule: { label: `Prefer “${term.preferred}”${term.matchCase ? ' (match case)' : ''} (${ownerName(term.owner)})`, owner: term.owner },
			spans, note: term.note ?? null, reviewOnly: conflict, preference: null, distinct: null, allow: { forms: [...new Set(hits.map(hit => hit.text))], matchCase: term.matchCase },
			find: handoff(hits, term.preferred, term.matchCase, !term.matchCase) });
	}

	// 2. Conventions.
	const spelling = style.conventions.spelling.value;
	if (spelling) conventionFindings('spelling', byGroup('spelling').filter(hit => !conforms('spelling', spelling, hit)), spelling, conventionRule('spelling'), '', null);
	const titles = style.conventions.titles.value;
	if (titles) conventionFindings('titles', byGroup('capitalization').filter(hit => !conforms('titles', titles, hit)), titles, conventionRule('titles'), '', null);
	const below = style.conventions.numbers.value;
	if (typeof below === 'number') conventionFindings('numbers', byGroup('numbers').filter(hit => !conforms('numbers', below, hit)), below, conventionRule('numbers'), '', null);
	for (const [group, key] of Object.entries(CONVENTION_GROUP)) {
		const value = style.conventions[key].value;
		if (typeof value !== 'string') continue;
		const category: SceneHit['category'] = group === 'quotes' ? 'quotes' : 'punctuation';
		const groups = new Map<string, CollectedHit[]>();
		for (const hit of byGroup(category, group)) {
			if (hit.form === value) continue;
			const list = groups.get(hit.form) ?? []; list.push(hit); groups.set(hit.form, list);
		}
		for (const [form, hits] of groups) {
			const spans = hits.map((hit): FindingSpan => {
				const replacement = punctuationReplacement(group, value, hit);
				return { scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement,
					...(replacement === null ? { reason: group === 'quotes' ? 'Change the quotation marks of a passage by hand.' : 'This mark is not at a recognized quotation; change it by hand.' } : {}) };
			});
			claim(spans);
			const labels = PUNCTUATION_LABELS[group]!;
			findings.push({ key: `deviation:${group}:${form}`, kind: 'deviation', category: 'punctuation', title: `${labels[form]} → ${labels[value]}`,
				forms: [{ form, label: labels[form]!, count: hits.length }], rule: conventionRule(key), spans,
				note: group === 'quotes' ? 'Passages quoted in the other style and not quoted inside dialogue. Single quotes are recognized heuristically.' : null,
				reviewOnly: group === 'quotes' ? 'Quotation marks around a whole passage are changed by hand.' : null, preference: null,
				distinct: null, allow: group === 'quotes' ? null : { forms: [hits[0]!.text.trim()], matchCase: true },
				find: punctuationHandoff(group, form, value) });
		}
	}

	// 3. Inconsistent variants: only where no applicable rule establishes a preference.
	const variant = (finding: Omit<ConsistencyFinding, 'kind' | 'rule' | 'find' | 'distinct'> & { find?: FindHandoff | null; distinct?: ConsistencyFinding['distinct'] }) => {
		claim(finding.spans);
		findings.push({ ...finding, kind: 'variant', rule: null, find: finding.find ?? null, distinct: finding.distinct ?? null });
	};
	/** Variant spans, each with the group's other forms it can be changed to (in the occurrence's own case where that applies). */
	const toSpans = (hits: readonly CollectedHit[], alternatives: (hit: CollectedHit) => { label: string; replacement: string | null }[] = () => []) =>
		hits.map((hit): FindingSpan => {
			const options = alternatives(hit).filter((option): option is { label: string; replacement: string } => option.replacement !== null && option.replacement !== hit.text);
			return { scene: hit.scene, from: hit.from, to: hit.to, form: hit.text, replacement: null, ...(options.length ? { alternatives: options } : {}) };
		});
	const otherForms = (forms: readonly string[], key: (hit: CollectedHit) => string) => (hit: CollectedHit) =>
		forms.filter(form => form !== key(hit)).map(form => ({ label: form, replacement: applyCasePolicy(hit.text, form, true) }));
	{
		const groups = new Map<string, CollectedHit[]>();
		for (const hit of byGroup('spelling')) { const list = groups.get(hit.group) ?? []; list.push(hit); groups.set(hit.group, list); }
		for (const [pair, hits] of groups) {
			if (new Set(hits.map(hit => hit.form)).size < 2) continue;
			if (spelling && !(spelling === 'british' && SPELLING_FORMS.get(pair)!.ize)) continue;
			const forms = [pair, SPELLING_FORMS.get(pair)!.counterpart];
			variant({ key: `variant:spelling:${pair}`, category: 'spelling', title: forms.join(' / '), forms: formCounts(hits, hit => hit.text.toLowerCase()),
				spans: toSpans(hits, otherForms(forms, hit => fold(hit.text.toLowerCase()))), note: spelling ? 'British spelling accepts both -ise and -ize; this manuscript mixes them.' : null, reviewOnly: 'No rule says which spelling is intended.',
				preference: { kind: 'term', matchCase: false, choices: forms, variants: forms }, allow: { forms, matchCase: false } });
		}
	}
	if (!titles) {
		const groups = new Map<string, CollectedHit[]>();
		for (const hit of byGroup('capitalization')) { const list = groups.get(hit.group) ?? []; list.push(hit); groups.set(hit.group, list); }
		for (const [group, hits] of groups) {
			if (new Set(hits.map(hit => hit.form)).size < 2) continue;
			const word = group.slice('title:'.length), forms = [capitalizeFirst(word), word];
			variant({ key: `variant:${group}`, category: 'capitalization', title: forms.join(' / '), forms: formCounts(hits, hit => hit.form === 'upper' ? forms[0]! : forms[1]!),
				spans: toSpans(hits, hit => [hit.form === 'upper' ? { label: forms[1]!, replacement: lowerFirst(hit.text) } : { label: forms[0]!, replacement: capitalizeFirst(hit.text) }]),
				note: 'A title used on its own in a sentence, capitalized in some places and not in others.', reviewOnly: 'No rule says which capitalization is intended.',
				preference: { kind: 'convention', key: 'titles', values: { [forms[0]!]: 'capitalized', [forms[1]!]: 'lowercase' } }, allow: { forms, matchCase: true } });
		}
	}
	{
		// Candidate keys: every hyphenated form, and open pairs whose closed form is a word somewhere on the surface.
		const vocabulary = new Set<string>();
		for (const { hits } of scenes) for (const word of hits.words) vocabulary.add(word);
		const keys = new Set(byGroup('compounds').map(hit => hit.group));
		for (const { hits } of scenes) for (const key of hits.open.keys()) if (vocabulary.has(key)) keys.add(key);
		for (const key of keys) if (COMPOUND_EXCLUSIONS.has(key)) keys.delete(key);
		const groups = new Map<string, CollectedHit[]>();
		const add = (hit: CollectedHit) => {
			if (excepted(hit) || taken(hit)) return;
			const list = groups.get(hit.group); if (list) list.push(hit); else groups.set(hit.group, [hit]);
		};
		for (const hit of byGroup('compounds')) if (keys.has(hit.group)) add(hit);
		scenes.forEach(({ ref, hits }, scene) => {
			const text = ref.parts.text;
			for (const [key, spans] of hits.open) if (keys.has(key)) for (const [from, to] of spans)
				add({ category: 'compounds', group: key, form: 'open', from, to, initial: false, scene, text: text.slice(from, to), ...(voiced ? { voice: voiceOf(scene, from) } : {}) });
			// Closed forms: only scenes whose vocabulary holds a candidate are walked, once.
			if (![...keys].some(key => hits.words.has(key))) return;
			const { lower, from, to } = ref.parts;
			for (let index = 0; index < lower.length; index++) {
				const word = fold(lower[index]!);
				if (keys.has(word)) add({ category: 'compounds', group: word, form: 'closed', from: from[index]!, to: to[index]!, initial: false, scene, text: text.slice(from[index], to[index]),
					...(voiced ? { voice: voiceOf(scene, from[index]!) } : {}) });
			}
		});
		for (const [key, hits] of groups) {
			if (new Set(hits.map(hit => hit.form)).size < 2) continue;
			const forms = [...new Set(hits.map(hit => hit.text.toLowerCase().replace(/\s+/gu, ' ')))];
			variant({ key: `variant:compounds:${key}`, category: 'compounds', title: forms.join(' / '), forms: formCounts(hits, hit => hit.text.toLowerCase().replace(/\s+/gu, ' ')),
				spans: toSpans(hits, otherForms(forms, hit => hit.text.toLowerCase().replace(/\s+/gu, ' '))), note: 'Open, closed and hyphenated forms can differ in meaning; check before choosing one.', reviewOnly: 'No rule says which form is intended.',
				preference: { kind: 'term', matchCase: false, choices: forms, variants: forms }, allow: { forms, matchCase: false } });
		}
	}
	for (const [group, key] of Object.entries(CONVENTION_GROUP)) {
		if (style.conventions[key].value !== null) continue;
		const hits = byGroup(group === 'quotes' ? 'quotes' : 'punctuation', group);
		const forms = [...new Set(hits.map(hit => hit.form))];
		if (forms.length < 2) continue;
		const labels = PUNCTUATION_LABELS[group]!;
		const values: Record<string, string> = {};
		for (const form of forms) if (conventionDefinition(key).options?.some(option => option.id === form)) values[labels[form]!] = form;
		variant({ key: `variant:${group}`, category: 'punctuation', title: forms.map(form => labels[form]).join(' / '), forms: formCounts(hits, hit => labels[hit.form]!),
			spans: toSpans(hits, hit => forms.filter(form => form !== hit.form && conventionDefinition(key).options?.some(option => option.id === form))
				.map(form => ({ label: labels[form]!, replacement: punctuationReplacement(group, form, hit) }))),
			note: group === 'quotes' ? 'Dialogue in double and in single quotation marks. Single quotes are recognized heuristically.' : null,
			reviewOnly: 'No convention says which form is intended.', preference: Object.keys(values).length ? { kind: 'convention', key, values } : null,
			allow: group === 'quotes' ? null : { forms: [...new Set(hits.map(hit => hit.text.trim()))], matchCase: true } });
	}
	// Lore names: capitalization differences of applicable titles and aliases, and near-misses (review only, D12).
	{
		const groups = new Map<string, CollectedHit[]>();
		for (const hit of byGroup('lore')) { const list = groups.get(hit.group) ?? []; list.push(hit); groups.set(hit.group, list); }
		for (const [group, hits] of groups) {
			const canonical = group.slice(group.indexOf('\u0000') + 1);
			const differing = hits.filter(hit => hit.form !== canonical && !isAllCaps(hit.form) && !(hit.initial && hit.form.slice(1) === canonical.slice(1)));
			if (!differing.length || differing.length === hits.length) continue;
			const shown = hits.filter(hit => hit.form === canonical || differing.includes(hit));
			const forms = [...new Set(shown.map(hit => hit.form))];
			variant({ key: `variant:lore-case:${group}`, category: 'lore', title: forms.join(' / '), forms: formCounts(shown, hit => hit.form),
				spans: toSpans(shown, hit => hit.form === canonical ? [] : [{ label: canonical, replacement: canonical }]),
				note: `Lore name “${canonical}”. A lower-case use may be an ordinary word; Lore names are never corrected automatically.`,
				reviewOnly: 'Lore names are reviewed, never corrected automatically.', preference: { kind: 'term', matchCase: true, choices: [canonical], variants: [] },
				allow: { forms, matchCase: true } });
		}
		const nearMisses = new Map<string, { reference: { path: string; title: string; form: string }; hits: CollectedHit[] }>();
		const capitalizedOnly = new Map<string, { scene: number; spans: [number, number][] }[]>();
		const lowerSeen = new Set<string>();
		scenes.forEach(({ hits }, scene) => {
			for (const [stem, spans] of hits.capitalized) {
				if (spans === null) { lowerSeen.add(stem); continue; }
				const list = capitalizedOnly.get(stem) ?? []; list.push({ scene, spans }); capitalizedOnly.set(stem, list);
			}
		});
		for (const [stem, entries] of capitalizedOnly) {
			if (lowerSeen.has(stem) || rules.lore.isKnown(stem) || rules.lore.isKnown(stem.replace(/e?s$/u, '')) || rules.lore.knownWords.has(stem)) continue;
			// A word close to several Lore names is listed under each of them (its occurrences still count once, by span);
			// close to several forms of one note, it is listed once, under the closest form.
			const closest = new Map<string, NearMissReference>();
			for (const reference of rules.lore.nearMisses(stem)) {
				if (different(stem, reference.form) || different(stem, reference.title)) continue;
				const best = closest.get(reference.path);
				if (!best || osaDistance(stem, reference.key, reference.distance) < osaDistance(stem, best.key, best.distance)) closest.set(reference.path, reference);
			}
			for (const reference of closest.values()) {
				const id = `${reference.path}\u0000${reference.form}`;
				const entry = nearMisses.get(id) ?? { reference, hits: [] };
				for (const { scene, spans } of entries) for (const [from, to] of spans) {
					const hit: CollectedHit = { category: 'lore', group: id, form: 'near', from, to, initial: false, scene, text: scenes[scene]!.ref.parts.text.slice(from, to),
						...(voiced ? { voice: voiceOf(scene, from) } : {}) };
					if (excepted(hit) || taken(hit) || voiceDifferent(hit, stem, reference)) continue;
					entry.hits.push(hit);
				}
				if (entry.hits.length) nearMisses.set(id, entry);
			}
		}
		for (const [id, { reference, hits }] of nearMisses) {
			const forms = [...new Set(hits.map(hit => hit.text))];
			variant({ key: `variant:lore-near:${id}:${forms.join('|')}`, category: 'lore', title: `${forms.join(', ')} ≈ ${reference.form}`, forms: formCounts(hits, hit => hit.text),
				spans: toSpans(hits, () => [{ label: reference.form, replacement: reference.form }]),
				note: `Close to the Lore name “${reference.form}”${reference.form !== reference.title ? ` (${reference.title})` : ''}. It may be a misspelling, or a different name.`,
				reviewOnly: 'No rule corrects possible misspellings of Lore names; change an occurrence yourself, or record a different name.',
				preference: { kind: 'term', matchCase: false, choices: [reference.form], variants: forms }, allow: null, distinct: { forms, name: reference.form } });
		}
	}

	const order = (finding: ConsistencyFinding) => CONSISTENCY_CATEGORIES.findIndex(category => category.id === finding.category);
	findings.sort((a, b) => order(a) - order(b) || (a.kind === b.kind ? 0 : a.kind === 'deviation' ? -1 : 1) || b.spans.length - a.spans.length || a.title.localeCompare(b.title));
	for (const finding of findings) finding.spans.sort((a, b) => a.scene - b.scene || a.from - b.from);
	// Owner choice (CS-07): the characters whose voice holds occurrences of a word finding, and a voice rule's own character.
	if (voiced) for (const finding of findings) {
		if (finding.category === 'punctuation') continue;
		const characters = new Map<string, FindingCharacter>();
		if (finding.voice) characters.set(finding.voice.path, finding.voice);
		for (const form of finding.forms) for (const voice of form.voices ?? []) if (!characters.has(voice.path)) characters.set(voice.path, { path: voice.path, name: voice.name });
		finding.characters = [...characters.values()];
	}
	return {
		findings,
		variants: findings.filter(finding => finding.kind === 'variant').length,
		deviations: findings.filter(finding => finding.kind === 'deviation').length,
		occurrences: claimed.size,
	};
}

function handoff(hits: readonly CollectedHit[], replacement: string, matchCase: boolean, preserveCase: boolean, disclosure: string | null = null): FindHandoff {
	const forms = [...new Set(hits.map(hit => matchCase ? hit.text : hit.text.toLowerCase()))];
	const notes = [disclosure, forms.length > 1 ? `Find searches for “${forms[0]}” only; ${plural(forms.length - 1, 'other form')} of this finding need a separate search.` : null,
		/\s/u.test(forms[0]!) ? 'Find matches these words with exactly one space between them.' : null].filter((note): note is string => !!note);
	return { query: forms[0]!, replacement, matchCase, wholeWord: true, preserveCase, disclosure: notes.length ? notes.join(' ') : null };
}

function punctuationReplacement(group: string, value: string, hit: CollectedHit): string | null {
	if (group === 'quotes') return null;
	if (group === 'quoteForm') {
		const single = hit.text === "'" || hit.text === '‘' || hit.text === '’';
		if (value === 'straight') return single ? "'" : '"';
		if (!hit.data) return null;
		return single ? (hit.data === 1 ? '‘' : '’') : (hit.data === 1 ? '“' : '”');
	}
	return PUNCTUATION_MARKS[group]?.[value] ?? null;
}

function punctuationHandoff(group: string, form: string, value: string): FindHandoff | null {
	if (group === 'quotes' || (group === 'quoteForm' && value === 'curly')) return null;
	const query = PUNCTUATION_MARKS[group]?.[form], target = PUNCTUATION_MARKS[group]?.[value];
	if (!query || target === undefined) return null;
	// Double hyphens may be closed or spaced, so only the mark itself is exchanged and its spacing kept.
	const replacement = form === 'hyphens' ? target.trim() : target;
	const disclosure = group === 'dash' ? `Find matches every such mark, also at line edges and beside quotation marks, which Consistency does not check${form === 'hyphens' ? '; the spacing around double hyphens is kept' : ''}. Review each match.`
		: group === 'ellipsis' ? 'Find also matches these periods inside longer runs; review each match.'
			: group === 'quoteForm' ? 'Find matches every curly double quotation mark; single marks need a separate search.' : null;
	return { query, replacement, matchCase: true, wholeWord: false, preserveCase: false, disclosure };
}

export type LocatedOccurrence = Occurrence & { span: FindingSpan };

/** A finding's occurrences on the analysed surface, with exact visible spans and context, in manuscript order. */
export function findingOccurrences(refs: readonly SceneRef[], finding: ConsistencyFinding, limit = Infinity): LocatedOccurrence[] {
	const result: LocatedOccurrence[] = [];
	for (const span of finding.spans) {
		if (result.length >= limit) break;
		const ref = refs[span.scene];
		if (ref) result.push({ ...occurrence(ref, span.from, span.to), span });
	}
	return result;
}

/** The part of a replacement surface correction requests read: its live documents and editors, and its projection. */
export interface CorrectionTargets {
	readonly bodyOnly: boolean;
	target(path: string): { doc(): Text; editor?(): unknown } | undefined;
}
export interface CorrectionScene { path: string; doc: Text; requests: ReplacementRequest[] }

/**
 * Exact replacement requests for these occurrences, verified against each scene's live text: the visible text the
 * analysis recorded must still be at the recorded offsets, and is mapped to its source range (the shared planner then
 * refuses a range holding hidden markup). Changed text becomes a refused request, never a guessed position.
 */
export function correctionRequests(surface: CorrectionTargets, occurrences: readonly LocatedOccurrence[]): { scenes: CorrectionScene[]; loading: number; changed: number } {
	const byPath = new Map<string, LocatedOccurrence[]>();
	for (const entry of occurrences) { const list = byPath.get(entry.path) ?? []; list.push(entry); byPath.set(entry.path, list); }
	const scenes: CorrectionScene[] = [];
	let loading = 0, changed = 0, id = 0;
	for (const [path, entries] of byPath) {
		const target = surface.target(path);
		if (!target?.editor?.()) { loading++; continue; }
		const doc = target.doc(), visible = normalizeVisibleText(doc.toString(), { bodyOnly: surface.bodyOnly });
		const requests = entries.map((entry): ReplacementRequest => {
			const ranges = visible.text.slice(entry.from, entry.to) === entry.text ? visible.sourceRanges(entry.from, entry.to) : [];
			if (!ranges.length) { changed++; return { id: id++, from: 0, to: 0, replacement: '', error: 'The text changed after the analysis. Review again.' }; }
			return { id: id++, from: ranges[0]!.from, to: ranges[ranges.length - 1]!.to, replacement: entry.span.replacement ?? '',
				...(entry.span.replacement === null ? { error: entry.span.reason ?? 'There is no safe replacement for this occurrence.' } : {}) };
		});
		scenes.push({ path, doc, requests });
	}
	return { scenes, loading, changed };
}
