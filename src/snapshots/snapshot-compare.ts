import { existingLinkRegions } from '../lore/linking/lore-link-occurrences';
import { normalizeVisibleText, visibleWords, type TextRange, type VisibleText } from '../shared/markdown-visible-text';

/**
 * The pure comparison model shared by stack review and the Snapshots workspace (docs/architecture.md › Comparison foundation). It accepts
 * verified scene bodies, never editors or vault objects, and returns deterministic ordered hunks. Display offsets
 * (the comparison string) are kept apart from exact source proposals (UTF-16 body offsets); a proposal is only
 * offered where the mapping is proven, and a coarse or ambiguous result never authorizes a write.
 */

export type ComparisonBasis = 'prose' | 'markdown';

/** Starting limits for fixture-based tuning, not measured performance targets (§6.1). */
export const DETAIL_INPUT_LIMIT = 256 * 1024;
export const ALIGNMENT_CELL_BUDGET = 262_144;
const COARSE_EXCERPT = 2_000;
const CONTEXT = 40;

interface Token { from: number; to: number; text: string; kind: 'word' | 'space' | 'break' | 'other' }
export type LineEndings = 'none' | 'lf' | 'crlf' | 'cr' | 'mixed';

export function lineEndingStyle(text: string): LineEndings {
	const kinds = new Set((text.match(/\r\n|\n|\r/gu) ?? []).map(ending => ending === '\r\n' ? 'crlf' : ending === '\n' ? 'lf' : 'cr'));
	return kinds.size === 0 ? 'none' : kinds.size > 1 ? 'mixed' : [...kinds][0] as LineEndings;
}

/** Folds CRLF and CR to LF; `toSource` maps a folded offset back to the original text. */
function foldLineEndings(text: string): { text: string; toSource: (at: number) => number } {
	const removed: number[] = [];
	let folded = '';
	for (let index = 0; index < text.length; index++) {
		if (text[index] === '\r' && text[index + 1] === '\n') { removed.push(folded.length); continue; }
		folded += text[index] === '\r' ? '\n' : text[index];
	}
	const before = (at: number) => { let low = 0, high = removed.length; while (low < high) { const mid = (low + high) >>> 1; if (removed[mid]! < at) low = mid + 1; else high = mid; } return low; };
	return { text: folded, toSource: at => at + before(at) };
}

/** One side of a comparison: projected and tokenized once per content revision and basis. */
export interface PreparedComparisonInput {
	basis: ComparisonBasis;
	/** Exact body source (YAML excluded), as stored or as the live editor holds it. */
	body: string;
	/** The comparison string: visible prose or the Markdown body, with line endings folded to LF (mapped back exactly). */
	text: string;
	/** The body's line-ending style; the Markdown basis reports a difference once per scene. */
	lineEndings: LineEndings;
	/** Words under Saga's shared lexical convention, from the prose projection in both bases. */
	words: number;
	tokens: Token[];
	/** Maps a comparison range to exact body source ranges (disjoint where hidden syntax intervenes). */
	sourceRanges(from: number, to: number): TextRange[];
	/** The one contiguous body range for a comparison range, or null: disjoint, synthetic or mid-character. */
	sourceRange(from: number, to: number): TextRange | null;
	/** An exact body insertion point for an empty range at `at`, or null when it cannot be proven. */
	sourceAnchor(at: number): number | null;
}

export type SourceProposal =
	| { kind: 'range'; from: number; to: number }
	| { kind: 'anchor'; at: number }
	| { kind: 'unmapped'; ranges: TextRange[] };

export interface ComparisonHunk {
	kind: 'insert' | 'delete' | 'replace';
	/** Comparison-string intervals; an empty interval is the position on that side. */
	old: TextRange;
	new: TextRange;
	oldText: string;
	newText: string;
	/** `exact` from token/grapheme alignment; `coarse` where detail was skipped (bounds). */
	confidence: 'exact' | 'coarse';
	/** The edit could equally be placed elsewhere along a repeat: its shown location is approximate. Every such
	 * placement gives the same text, so it stays recoverable (owner decision RD-5). */
	ambiguous: boolean;
	/** Excerpts were shortened (coarse results only). */
	truncated: boolean;
	/** Unchanged context on the current (new) side. */
	before: string;
	after: string;
	oldSource: SourceProposal;
	newSource: SourceProposal;
	/** A proposal the recovery path may revalidate; never authorization by itself. */
	writable: boolean;
	/** A change in formatting where the prose is unchanged (owner decision RD-16): its own marker, no word
	 * counts, never a prose recovery. Present only on hunks from `compareFormatting`. */
	formatting?: true;
}

export type SceneComparison =
	| { status: 'unavailable'; reason: string }
	| {
		status: 'identical' | 'detailed' | 'coarse';
		basis: ComparisonBasis;
		hunks: ComparisonHunk[];
		oldWords: number;
		newWords: number;
		/** Words in added/removed passages under the prose basis; null when not calculated (coarse or Markdown). */
		addedWords: number | null;
		removedWords: number | null;
		/** Why detail is limited, when coarse. */
		limit?: string;
		/** Markdown basis: the scene's line endings differ (for example CRLF then, LF now). */
		lineEndings?: { old: LineEndings; new: LineEndings };
	};

const TOKEN = /(?:\r\n|\n|\r)(?:[^\S\r\n]*(?:\r\n|\n|\r))*|[^\S\r\n]+|[\p{L}\p{N}][\p{L}\p{M}\p{N}]*(?:['’-][\p{L}\p{N}][\p{L}\p{M}\p{N}]*)*|[\s\S]/gu;

function tokenize(text: string): Token[] {
	const tokens: Token[] = [];
	for (const match of text.matchAll(TOKEN)) {
		const value = match[0], from = match.index;
		const kind: Token['kind'] = /^[\r\n]/u.test(value) ? 'break' : /^\s/u.test(value) ? 'space' : /^[\p{L}\p{N}]/u.test(value) ? 'word' : 'other';
		tokens.push({ from, to: from + value.length, text: value, kind });
	}
	return tokens;
}

const lineBreaks = (text: string) => (text.match(/\r\n|\n|\r/gu) ?? []).length;
const between = (text: string, at: number) => at > 0 && at < text.length
	&& ((text.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (text.charCodeAt(at) & 0xfc00) === 0xdc00 || text[at - 1] === '\r' && text[at] === '\n');

/** Prepares one side. Prose uses the shared visible-text projection (link syntax, markup and comments hidden). */
export function prepareComparisonInput(body: string, basis: ComparisonBasis): PreparedComparisonInput {
	const visible = normalizeVisibleText(body, { bodyOnly: true });
	const words = visibleWords(visible.text).length, lineEndings = lineEndingStyle(body);
	if (basis === 'markdown') {
		// Line endings are folded for alignment (owner decision RD-6) and reported once per scene instead of a
		// hunk on every line; source ranges and anchors map back to the exact body, CRLF included.
		const folded = foldLineEndings(body);
		return {
			basis, body, text: folded.text, words, lineEndings, tokens: tokenize(folded.text),
			sourceRanges: (from, to) => to > from ? [{ from: folded.toSource(from), to: folded.toSource(to) }] : [],
			sourceRange: (from, to) => {
				const start = folded.toSource(from), end = folded.toSource(to);
				return to > from && !between(body, start) && !between(body, end) ? { from: start, to: end } : null;
			},
			sourceAnchor: at => { const source = folded.toSource(at); return at < 0 || at > folded.text.length || between(body, source) ? null : source; },
		};
	}
	const folded = foldLineEndings(visible.text), text = folded.text, toVisible = folded.toSource;
	return {
		basis, body, text, words, lineEndings, tokens: tokenize(text),
		sourceRanges: (from, to) => to > from ? visible.sourceRanges(toVisible(from), toVisible(to)) : [],
		sourceRange: (from, to) => {
			const start = toVisible(from), end = toVisible(to);
			const ranges = to > from ? visible.sourceRanges(start, end) : [];
			const only = ranges.length === 1 ? ranges[0]! : null;
			return only && only.to - only.from === end - start && !between(body, only.from) && !between(body, only.to) ? only : null;
		},
		sourceAnchor: at => proseAnchor(visible, body, toVisible(at)),
	};
}

/** An insertion point proven by contiguous mapped neighbours, or an exact scene boundary. */
function proseAnchor(visible: VisibleText, body: string, at: number): number | null {
	const length = visible.text.length;
	if (at < 0 || at > length) return null;
	let anchor: number | null;
	if (at === 0) anchor = 0;
	else if (at === length) anchor = body.length;
	else {
		const left = visible.sourceRanges(at - 1, at), right = visible.sourceRanges(at, at + 1);
		anchor = left.length === 1 && right.length === 1 && left[0]!.to === right[0]!.from ? left[0]!.to : null;
	}
	return anchor === null || between(body, anchor) ? null : anchor;
}

function proposal(input: PreparedComparisonInput, range: TextRange): SourceProposal {
	if (range.from === range.to) {
		const at = input.sourceAnchor(range.from);
		return at === null ? { kind: 'unmapped', ranges: [] } : { kind: 'anchor', at };
	}
	// Disjoint ranges, synthetic text or a CRLF/surrogate midpoint never prove a byte range.
	const exact = input.sourceRange(range.from, range.to);
	return exact ? { kind: 'range', ...exact } : { kind: 'unmapped', ranges: input.sourceRanges(range.from, range.to) };
}

type Op = 'equal' | 'delete' | 'insert';

/** Token LCS with a deterministic tie-break (deletions first). */
function lcs(a: Token[], b: Token[]): Op[] {
	const n = a.length, m = b.length, width = m + 1;
	const table = new Uint32Array((n + 1) * width);
	for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
		table[i * width + j] = a[i]!.text === b[j]!.text ? table[(i + 1) * width + j + 1]! + 1
			: Math.max(table[(i + 1) * width + j]!, table[i * width + j + 1]!);
	}
	const ops: Op[] = [];
	let i = 0, j = 0;
	while (i < n && j < m) {
		if (a[i]!.text === b[j]!.text) { ops.push('equal'); i++; j++; }
		else if (table[(i + 1) * width + j]! >= table[i * width + j + 1]!) { ops.push('delete'); i++; }
		else { ops.push('insert'); j++; }
	}
	while (i++ < n) ops.push('delete');
	while (j++ < m) ops.push('insert');
	return ops;
}

interface Island { a0: number; a1: number; b0: number; b1: number }
interface RawHunk { a0: number; a1: number; b0: number; b1: number; coarse: boolean }

/** Paragraph spans (token index ranges) separated by blank-line break tokens. */
function paragraphs(tokens: Token[], from: number, to: number): { from: number; to: number; key: string }[] {
	const result: { from: number; to: number; key: string }[] = [];
	let start = from;
	const close = (end: number) => {
		if (end > start) result.push({ from: start, to: end, key: tokens.slice(start, end).map(token => token.text).join('') });
	};
	for (let index = from; index < to; index++) {
		if (tokens[index]!.kind === 'break' && lineBreaks(tokens[index]!.text) >= 2) { close(index); start = index + 1; }
	}
	close(to);
	return result;
}

/** Longest increasing subsequence of `values` (indices into it), deterministic. */
function increasing(values: number[]): number[] {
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

/** Islands between unique, monotonically ordered paragraph anchors. */
function islands(a: Token[], b: Token[], island: Island): Island[] {
	const pa = paragraphs(a, island.a0, island.a1), pb = paragraphs(b, island.b0, island.b1);
	const count = (list: typeof pa) => { const counts = new Map<string, number>(); for (const p of list) counts.set(p.key, (counts.get(p.key) ?? 0) + 1); return counts; };
	const ca = count(pa), cb = count(pb);
	const byKey = new Map(pb.map(p => [p.key, p]));
	const pairs = pa.filter(p => ca.get(p.key) === 1 && cb.get(p.key) === 1 && p.key.trim()).map(p => ({ a: p, b: byKey.get(p.key)! }));
	// Earliest old offset, then new offset, decides ties; keys are unique so the order is total.
	pairs.sort((x, y) => x.a.from - y.a.from || x.b.from - y.b.from);
	const chosen = increasing(pairs.map(pair => pair.b.from)).map(index => pairs[index]!);
	const result: Island[] = [];
	let a0 = island.a0, b0 = island.b0;
	for (const pair of chosen) {
		result.push({ a0, a1: pair.a.from, b0, b1: pair.b.from });
		a0 = pair.a.to; b0 = pair.b.to;
	}
	result.push({ a0, a1: island.a1, b0, b1: island.b1 });
	return result;
}

/** Aligns two prepared inputs into ordered raw hunks (token index intervals), within the cell budget. */
function align(a: Token[], b: Token[], budget: { cells: number }): RawHunk[] {
	let start = 0;
	while (start < a.length && start < b.length && a[start]!.text === b[start]!.text) start++;
	let endA = a.length, endB = b.length;
	while (endA > start && endB > start && a[endA - 1]!.text === b[endB - 1]!.text) { endA--; endB--; }
	const hunks: RawHunk[] = [];
	for (const island of islands(a, b, { a0: start, a1: endA, b0: start, b1: endB })) {
		let { a0, a1, b0, b1 } = island;
		while (a0 < a1 && b0 < b1 && a[a0]!.text === b[b0]!.text) { a0++; b0++; }
		while (a1 > a0 && b1 > b0 && a[a1 - 1]!.text === b[b1 - 1]!.text) { a1--; b1--; }
		if (a0 === a1 && b0 === b1) continue;
		if (a0 === a1 || b0 === b1) { hunks.push({ a0, a1, b0, b1, coarse: false }); continue; }
		const cells = (a1 - a0 + 1) * (b1 - b0 + 1);
		if (cells > budget.cells) { hunks.push({ a0, a1, b0, b1, coarse: true }); continue; }
		budget.cells -= cells;
		const ops = lcs(a.slice(a0, a1), b.slice(b0, b1));
		let i = a0, j = b0, open: RawHunk | null = null;
		for (const op of ops) {
			if (op === 'equal') { if (open) { hunks.push(open); open = null; } i++; j++; continue; }
			open ??= { a0: i, a1: i, b0: j, b1: j, coarse: false };
			if (op === 'delete') open.a1 = ++i; else open.b1 = ++j;
		}
		if (open) hunks.push(open);
	}
	return hunks;
}

let segmenter: Intl.Segmenter | null | undefined;
function graphemes(text: string): string[] {
	segmenter ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
	return segmenter ? Array.from(segmenter.segment(text), part => part.segment) : Array.from(text);
}

/** A one-word replacement sharing most graphemes narrows to the differing graphemes. */
function refine(oldText: string, newText: string): { prefix: number; suffix: number } {
	const x = graphemes(oldText), y = graphemes(newText);
	let p = 0;
	while (p < x.length && p < y.length && x[p] === y[p]) p++;
	let s = 0;
	while (s < x.length - p && s < y.length - p && x[x.length - 1 - s] === y[y.length - 1 - s]) s++;
	if (!p && !s || (p + s) * 2 < Math.min(x.length, y.length)) return { prefix: 0, suffix: 0 };
	return { prefix: x.slice(0, p).join('').length, suffix: x.slice(x.length - s).join('').length };
}

const excerpt = (text: string, from: number, to: number, coarse: boolean) => {
	const value = text.slice(from, to);
	return coarse && value.length > COARSE_EXCERPT ? { value: value.slice(0, COARSE_EXCERPT), truncated: true } : { value, truncated: false };
};

/**
 * A removal or insertion that could slide along an identical repeat has competing placements. Sliding across
 * whitespace only is canonicalized (word-start placement); crossing any other character marks the shown location
 * as approximate. Every placement yields the same text (owner decision RD-5).
 */
function slides(text: string, from: number, to: number): boolean {
	if (from === to) return false;
	for (let a = from, b = to; a > 0 && text[a - 1] === text[b - 1]; a--, b--) if (!/\s/u.test(text[a - 1]!)) return true;
	for (let a = from, b = to; b < text.length && text[a] === text[b]; a++, b++) if (!/\s/u.test(text[a]!)) return true;
	return false;
}

/** True at a grapheme cluster boundary; a range edge inside a cluster is widened to the cluster. */
function graphemeBoundary(text: string, at: number): boolean {
	if (at <= 0 || at >= text.length) return true;
	segmenter ??= typeof Intl.Segmenter === 'function' ? new Intl.Segmenter(undefined, { granularity: 'grapheme' }) : null;
	if (!segmenter) return (text.charCodeAt(at - 1) & 0xfc00) !== 0xd800 || (text.charCodeAt(at) & 0xfc00) !== 0xdc00;
	return segmenter.segment(text).containing(at)?.index === at;
}

function hunk(old: PreparedComparisonInput, current: PreparedComparisonInput, oldRange: TextRange, newRange: TextRange, coarse: boolean): ComparisonHunk {
	const kind = oldRange.from === oldRange.to ? 'insert' : newRange.from === newRange.to ? 'delete' : 'replace';
	const oldText = excerpt(old.text, oldRange.from, oldRange.to, coarse), newText = excerpt(current.text, newRange.from, newRange.to, coarse);
	const ambiguous = kind === 'insert' ? slides(current.text, newRange.from, newRange.to) : kind === 'delete' ? slides(old.text, oldRange.from, oldRange.to) : false;
	const oldSource = proposal(old, oldRange), newSource = proposal(current, newRange);
	return {
		kind, old: oldRange, new: newRange, oldText: oldText.value, newText: newText.value,
		confidence: coarse ? 'coarse' : 'exact', ambiguous, truncated: oldText.truncated || newText.truncated,
		before: current.text.slice(Math.max(0, newRange.from - CONTEXT), newRange.from),
		after: current.text.slice(newRange.to, newRange.to + CONTEXT),
		oldSource, newSource,
		writable: !coarse && oldSource.kind !== 'unmapped' && newSource.kind !== 'unmapped',
	};
}

/**
 * Compares one corresponding scene. `null` means the side is absent or unreadable (unavailable), which is
 * different from a verified empty body. Deterministic: equal inputs give equal ordered hunks.
 */
export function compareScene(old: PreparedComparisonInput | null, current: PreparedComparisonInput | null): SceneComparison {
	if (!old || !current) return { status: 'unavailable', reason: !old ? 'The historical text is unavailable.' : 'The current text is unavailable.' };
	if (old.basis !== current.basis) throw new Error('Both sides must use the same comparison basis.');
	const endings = old.basis === 'markdown' && old.lineEndings !== current.lineEndings && old.lineEndings !== 'none' && current.lineEndings !== 'none'
		? { lineEndings: { old: old.lineEndings, new: current.lineEndings } } : {};
	const base = { basis: old.basis, oldWords: old.words, newWords: current.words, ...endings };
	if (old.text === current.text) return { status: 'identical', ...base, hunks: [], addedWords: 0, removedWords: 0 };
	const coarseResult = (limit: string): SceneComparison => {
		let p = 0;
		while (p < old.text.length && p < current.text.length && old.text[p] === current.text[p]) p++;
		let s = 0;
		while (s < old.text.length - p && s < current.text.length - p && old.text[old.text.length - 1 - s] === current.text[current.text.length - 1 - s]) s++;
		while (p > 0 && (between(old.text, p) || between(current.text, p))) p--;
		while (s > 0 && (between(old.text, old.text.length - s) || between(current.text, current.text.length - s))) s--;
		return { status: 'coarse', ...base, limit, addedWords: null, removedWords: null,
			hunks: [hunk(old, current, { from: p, to: old.text.length - s }, { from: p, to: current.text.length - s }, true)] };
	};
	if (old.text.length > DETAIL_INPUT_LIMIT || current.text.length > DETAIL_INPUT_LIMIT) return coarseResult('The scene is too long for a detailed comparison.');
	const budget = { cells: ALIGNMENT_CELL_BUDGET };
	const raw = align(old.tokens, current.tokens, budget);
	const position = (tokens: Token[], index: number, text: string) => index < tokens.length ? tokens[index]!.from : text.length;
	const words = (tokens: Token[], from: number, to: number) => tokens.slice(from, to).reduce((sum, token) => sum + visibleWords(token.text).length, 0);
	const hunks: ComparisonHunk[] = [];
	let coarse = false, added = 0, removed = 0;
	for (const item of raw) {
		let oldRange = { from: position(old.tokens, item.a0, old.text), to: position(old.tokens, item.a1, old.text) };
		let newRange = { from: position(current.tokens, item.b0, current.text), to: position(current.tokens, item.b1, current.text) };
		if (!item.coarse && item.a1 - item.a0 === 1 && item.b1 - item.b0 === 1 && old.tokens[item.a0]!.kind === 'word' && current.tokens[item.b0]!.kind === 'word') {
			const narrowed = refine(old.text.slice(oldRange.from, oldRange.to), current.text.slice(newRange.from, newRange.to));
			oldRange = { from: oldRange.from + narrowed.prefix, to: oldRange.to - narrowed.suffix };
			newRange = { from: newRange.from + narrowed.prefix, to: newRange.to - narrowed.suffix };
		}
		// Aligned context around a hunk is equal on both sides, so widening both edges together keeps them aligned.
		while ((oldRange.from > 0 && newRange.from > 0) && (!graphemeBoundary(old.text, oldRange.from) || !graphemeBoundary(current.text, newRange.from))) { oldRange.from--; newRange.from--; }
		while ((oldRange.to < old.text.length && newRange.to < current.text.length) && (!graphemeBoundary(old.text, oldRange.to) || !graphemeBoundary(current.text, newRange.to))) { oldRange.to++; newRange.to++; }
		coarse ||= item.coarse;
		// Counts describe whole words of the changed tokens, before grapheme refinement.
		added += words(current.tokens, item.b0, item.b1); removed += words(old.tokens, item.a0, item.a1);
		hunks.push(hunk(old, current, oldRange, newRange, item.coarse));
	}
	if (coarse) return { status: 'coarse', ...base, hunks, limit: 'Part of the scene differs too much for a detailed comparison.', addedWords: null, removedWords: null };
	const prose = old.basis === 'prose';
	return {
		status: 'detailed', ...base, hunks,
		addedWords: prose ? added : null,
		removedWords: prose ? removed : null,
	};
}

const sourceSpan = (proposal: SourceProposal): TextRange | null => proposal.kind === 'range' ? { from: proposal.from, to: proposal.to }
	: proposal.kind === 'anchor' ? { from: proposal.at, to: proposal.at }
		: proposal.ranges.length ? { from: proposal.ranges[0]!.from, to: proposal.ranges.at(-1)!.to } : null;
const touches = (a: TextRange, b: TextRange) => a.from <= b.to && b.from <= a.to;
function linkSpans(body: string): TextRange[] {
	const scan = existingLinkRegions(body, '');
	let step; do { step = scan.next(); } while (!step.done);
	return step.value.map(link => ({ from: link.from, to: link.to }));
}

/**
 * Formatting changes for a prose comparison (owner decision RD-16): Markdown differences that fall where the prose
 * is unchanged, such as added or removed emphasis, strong, strikethrough, highlight, code, heading or list markup.
 * Link syntax is excluded (SR-17: link targets and automatic Lore links are not changes), and so is anything
 * touching a prose change, which the prose hunk already shows. Changes on one line are merged into one hunk
 * (`**word**` is one formatting change, not two). Never writable; empty when either comparison is not detailed.
 */
export function compareFormatting(prose: SceneComparison, old: PreparedComparisonInput, current: PreparedComparisonInput): ComparisonHunk[] {
	if (prose.status !== 'detailed' && prose.status !== 'identical') return [];
	if (old.basis !== 'markdown' || current.basis !== 'markdown') throw new Error('Formatting changes compare the Markdown bodies.');
	const markdown = compareScene(old, current);
	if (markdown.status !== 'detailed') return [];
	const proseOld = prose.hunks.map(item => sourceSpan(item.oldSource)), proseNew = prose.hunks.map(item => sourceSpan(item.newSource));
	if (proseOld.includes(null) || proseNew.includes(null)) return [];
	const oldLinks = linkSpans(old.body), newLinks = linkSpans(current.body);
	const kept = markdown.hunks.filter(item => {
		const before = sourceSpan(item.oldSource), after = sourceSpan(item.newSource);
		if (!before || !after) return false;
		return !proseOld.some(span => touches(span!, before)) && !proseNew.some(span => touches(span!, after))
			&& !oldLinks.some(span => touches(span, before)) && !newLinks.some(span => touches(span, after));
	});
	const groups: ComparisonHunk[][] = [];
	for (const item of kept) {
		const last = groups.at(-1)?.at(-1);
		if (last && !current.text.slice(last.new.to, item.new.from).includes('\n') && !old.text.slice(last.old.to, item.old.from).includes('\n')) groups.at(-1)!.push(item);
		else groups.push([item]);
	}
	return groups.map(group => {
		const merged = group.length === 1 ? group[0]!
			: hunk(old, current, { from: group[0]!.old.from, to: group.at(-1)!.old.to }, { from: group[0]!.new.from, to: group.at(-1)!.new.to }, false);
		return { ...merged, writable: false, formatting: true };
	});
}

/**
 * Runs per-scene comparisons in small cancellable batches, yielding to the event loop between scenes so long
 * comparisons never block typing. A cancelled run publishes nothing further.
 */
export async function runComparisons<T, R>(items: readonly T[], compare: (item: T) => R, signal: AbortSignal,
	publish: (item: T, result: R) => void, yieldNow: () => Promise<void> = () => new Promise(resolve => window.setTimeout(resolve, 0))): Promise<boolean> {
	for (const item of items) {
		if (signal.aborted) return false;
		const result = compare(item);
		if (signal.aborted) return false;
		publish(item, result);
		await yieldNow();
	}
	return !signal.aborted;
}
