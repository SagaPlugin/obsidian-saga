// Pure replacement text rules shared by manuscript Find and Replace and (later) Consistency: bounded regular
// expression search (run inside a terminable worker), `$` template expansion and the Preserve case policy.
// No editor, vault or DOM access.

/** At most this many characters may one occurrence's expanded replacement have. */
export const MAX_EXPANSION = 10_000;

/** One regular-expression match with the UTF-16 spans of its groups (null when a group did not participate). */
export interface RegexHit {
	from: number;
	to: number;
	groups: (readonly [number, number] | null)[];
	named: Record<string, readonly [number, number] | null>;
}

export interface RegexSearchRequest { pattern: string; matchCase: boolean; texts: readonly string[]; limit: number }
/** `limitedAt`: the index of the first text not searched completely once `limit` matches were found, else null. */
export interface RegexSearchResult { hits: RegexHit[][]; limitedAt: number | null; zeroLength: number }

/** `m`: `^`/`$` at line boundaries, as in an editor; `u`: code-point semantics; `d`: group indices. */
export function regexFlags(matchCase: boolean): string { return matchCase ? 'gmud' : 'gimud'; }

/** Compile once to report an invalid pattern immediately; compiling never runs the expression. */
export function compileRegex(pattern: string, matchCase: boolean): RegExp | { error: string } {
	try { return new RegExp(pattern, regexFlags(matchCase)); }
	catch (error) { return { error: error instanceof Error ? error.message.replace(/^Invalid regular expression: /u, '') : 'Invalid regular expression.' }; }
}

type IndexedMatch = RegExpMatchArray & { indices?: ([number, number] | undefined)[] & { groups?: Record<string, [number, number] | undefined> } };

/**
 * Every non-empty match in each text, in order, until `limit` matches in total. Zero-length matches are counted and
 * skipped: they cannot be navigated to or replaced. This is the worker's whole job; the main thread never runs it.
 */
export function searchRegex(request: RegexSearchRequest): RegexSearchResult {
	const compiled = compileRegex(request.pattern, request.matchCase);
	if (!(compiled instanceof RegExp)) throw new Error(compiled.error);
	const hits: RegexHit[][] = [];
	let total = 0, limitedAt: number | null = null, zeroLength = 0;
	for (const [textIndex, text] of request.texts.entries()) {
		const scene: RegexHit[] = [];
		hits.push(scene);
		if (limitedAt !== null) continue;
		compiled.lastIndex = 0;
		for (const match of text.matchAll(compiled) as IterableIterator<IndexedMatch>) {
			const from = match.index ?? 0, to = from + match[0].length;
			if (to === from) { zeroLength++; continue; }
			if (total >= request.limit) { limitedAt = textIndex; break; }
			const indices = match.indices;
			const groups: (readonly [number, number] | null)[] = [];
			for (let index = 1; index < match.length; index++) {
				const span = indices?.[index];
				groups.push(span ? [span[0], span[1]] : null);
			}
			const named: Record<string, readonly [number, number] | null> = {};
			for (const [name, span] of Object.entries(indices?.groups ?? {})) named[name] = span ? [span[0], span[1]] : null;
			scene.push({ from, to, groups, named });
			total++;
		}
	}
	return { hits, limitedAt, zeroLength };
}

export type Expansion = { text: string } | { error: string };

/**
 * Expand a regex replacement template for one match: `$$` is a dollar sign, `$&` the whole match, `$1`–`$99`
 * numbered groups (two digits when that group exists, as in JavaScript) and `$<name>` named groups. A group that did
 * not participate expands to nothing. Any other `$` form, an unknown group, or a group outside the matched span (a
 * lookaround capture) is refused rather than guessed.
 */
export function expandTemplate(template: string, hit: RegexHit, source: string): Expansion {
	let text = '';
	const group = (span: readonly [number, number] | null, label: string): string | { error: string } => {
		if (!span) return '';
		if (span[0] < hit.from || span[1] > hit.to) return { error: `${label} refers to text outside the match.` };
		return source.slice(span[0], span[1]);
	};
	for (let index = 0; index < template.length; index++) {
		const character = template[index]!;
		if (character !== '$') { text += character; continue; }
		const next = template[index + 1];
		if (next === '$') { text += '$'; index++; continue; }
		if (next === '&') { text += source.slice(hit.from, hit.to); index++; continue; }
		if (next === '<') {
			const close = template.indexOf('>', index + 2);
			if (close < 0) return { error: 'A $< group reference is not closed with >.' };
			const name = template.slice(index + 2, close);
			if (!Object.prototype.hasOwnProperty.call(hit.named, name)) return { error: `There is no group named “${name}”.` };
			const value = group(hit.named[name]!, `$<${name}>`);
			if (typeof value !== 'string') return value;
			text += value; index = close; continue;
		}
		if (next && /[0-9]/u.test(next)) {
			const two = template.slice(index + 1, index + 3);
			const choices = /^[0-9]{2}$/u.test(two) ? [two, next] : [next];
			const chosen = choices.find(choice => Number(choice) >= 1 && Number(choice) <= hit.groups.length);
			if (!chosen) return { error: `There is no group $${/^[0-9]{2}$/u.test(two) ? two : next}.` };
			const value = group(hit.groups[Number(chosen) - 1] ?? null, `$${chosen}`);
			if (typeof value !== 'string') return value;
			text += value; index += chosen.length; continue;
		}
		return { error: 'Unsupported $ substitution. Use $$ for a dollar sign.' };
	}
	return text.length > MAX_EXPANSION ? { error: `The replacement would be longer than ${MAX_EXPANSION.toLocaleString()} characters.` } : { text };
}

/** Literal mode: the field is plain text. */
export function literalExpansion(template: string): Expansion {
	return template.length > MAX_EXPANSION ? { error: `The replacement is longer than ${MAX_EXPANSION.toLocaleString()} characters.` } : { text: template };
}

/**
 * Preserve case (whole-word mode only): an all-lower-case match gives a lower-case replacement, an all-upper-case
 * match (two or more letters) an upper-case one, and a Title-case match a capitalized first letter. Anything else, or
 * a match without letters, keeps the replacement exactly as typed.
 */
export function applyCasePolicy(matched: string, replacement: string, preserveCase: boolean): string {
	if (!preserveCase) return replacement;
	const letters = [...matched.replace(/[^\p{L}]/gu, '')];
	if (!letters.length) return replacement;
	const joined = letters.join(''), upper = joined.toLocaleUpperCase(), lower = joined.toLocaleLowerCase();
	if (upper === lower) return replacement;
	if (letters.length > 1 && joined === upper) return replacement.toLocaleUpperCase();
	if (joined === lower) return replacement.toLocaleLowerCase();
	const [first, ...rest] = letters;
	if (first === first!.toLocaleUpperCase() && rest.join('') === rest.join('').toLocaleLowerCase())
		return replacement.replace(/\p{L}/u, letter => letter.toLocaleUpperCase());
	return replacement;
}
