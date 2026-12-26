import { markdownLanguage } from '@codemirror/lang-markdown';
import { existingLinkRegions } from '../lore/linking/lore-link-occurrences';
import { decodeEntity, htmlTag, isBoundaryElement, scanHtml } from './html-source';
import { highlightMarkdownParser } from './markdown-highlight';

/** Spaces or tabs after the closing `---` still close the properties, as in Obsidian's own parser. */
export function splitFrontmatter(text: string): { frontmatter: string; body: string } {
	const match = /^(?:\uFEFF)?---\r?\n(?:[\s\S]*?\r?\n)?(?:---[ \t]*|\.\.\.)(?:\r?\n|$)/.exec(text);
	return { frontmatter: match?.[0] ?? '', body: text.slice(match?.[0].length ?? 0) };
}

/** `synthetic` text (a decoded character reference or a block separator) has no source characters. */
interface SourceSpan { from: number; to: number; sourceFrom: number; synthetic?: boolean }
export interface TextRange { from: number; to: number }
interface HiddenRange extends TextRange { insert?: string; separator?: boolean }
const sourceEnd = (span: SourceSpan) => span.synthetic ? span.sourceFrom : span.sourceFrom + span.to - span.from;
export interface VisibleTextOptions { bodyOnly?: boolean }

/** Immutable visible text and exact UTF-16 source spans; hidden syntax never enters a mapped range. */
export class VisibleText {
	constructor(readonly text: string, private readonly spans: readonly SourceSpan[]) {}

	sourceRanges(from: number, to: number): TextRange[] {
		const ranges: TextRange[] = [];
		let low = 0, high = this.spans.length;
		while (low < high) {
			const mid = (low + high) >>> 1;
			if (this.spans[mid]!.to <= from) low = mid + 1; else high = mid;
		}
		for (let index = low; index < this.spans.length; index++) {
			const span = this.spans[index]!;
			if (span.from >= to) break;
			if (span.synthetic) continue;
			const start = Math.max(from, span.from), end = Math.min(to, span.to);
			if (end > start) ranges.push({ from: span.sourceFrom + start - span.from, to: span.sourceFrom + end - span.from });
		}
		return ranges;
	}

	/** Visible bounds intersecting a source viewport, including viewports starting inside hidden syntax. */
	visibleRange(from: number, to: number): TextRange {
		const position = (source: number) => {
			let low = 0, high = this.spans.length;
			while (low < high) {
				const mid = (low + high) >>> 1, span = this.spans[mid]!;
				if (sourceEnd(span) <= source) low = mid + 1; else high = mid;
			}
			const span = this.spans[low];
			return span ? span.from + Math.max(0, source - span.sourceFrom) : this.text.length;
		};
		return { from: position(from), to: position(to) };
	}
}

/** One resolver-free projection for metrics, statistics and editor analysis. Never edits stored Markdown. */
export function normalizeVisibleText(source: string, options: VisibleTextOptions = {}): VisibleText {
	const { frontmatter, body } = options.bodyOnly ? { frontmatter: '', body: source } : splitFrontmatter(source);
	const offset = frontmatter.length;
	// Ordinary prose needs no grammar/link scan. This is only an absence-of-syntax check;
	// anything that could be markup (including block indentation/list/setext syntax) takes the shared parser path.
	if (!/[\\`*_[\]<>~#%|^=&]|^(?: {4}|\t| {0,3}(?:[-+]|\d+[.)]))/mu.test(body)) {
		return new VisibleText(body, body.length ? [{ from: 0, to: body.length, sourceFrom: offset }] : []);
	}
	const hidden: HiddenRange[] = offset ? [{ from: 0, to: offset }] : [];
	const scan = existingLinkRegions(body, '');
	let step; do { step = scan.next(); } while (!step.done);
	const links = step.value;
	for (const link of links) {
		if (link.display) {
			hidden.push({ from: offset + link.from, to: offset + link.display.from },
				{ from: offset + link.display.to, to: offset + link.to });
		} else hidden.push({ from: offset + link.from, to: offset + link.to });
	}
	// Use the installed Markdown grammar for formatting/code, rather than stripping punctuation from prose.
	// Wikilink interiors are literal labels/targets, not nested CommonMark syntax.
	let linkIndex = 0;
	highlightMarkdownParser.parse(body).iterate({ enter(node) {
		while (links[linkIndex] && links[linkIndex]!.to <= node.from) linkIndex++;
		const link = links[linkIndex];
		if (link?.occurrence?.format === 'wiki' && node.from >= link.from && node.to <= link.to) return false;
		// Raw HTML contributes only the text it displays: tags, comments and script/style contents stay hidden.
		if (node.name === 'HTMLBlock') {
			for (const token of scanHtml(body.slice(node.from, node.to), offset + node.from)) hidden.push({ from: token.from, to: token.to,
				...(token.kind === 'entity' ? { insert: token.value } : {}),
				...(token.kind === 'tag' && isBoundaryElement(token.name!) ? { separator: true } : {}) });
			return false;
		}
		if (node.name === 'HTMLTag') {
			const tag = htmlTag(body.slice(node.from, node.to));
			hidden.push({ from: offset + node.from, to: offset + node.to, ...(tag && isBoundaryElement(tag.name) ? { separator: true } : {}) });
			return false;
		}
		if (node.name === 'Entity') {
			const value = decodeEntity(body.slice(node.from, node.to));
			if (value !== undefined) hidden.push({ from: offset + node.from, to: offset + node.to, insert: value });
			return false;
		}
		if (/^(?:FencedCode|CodeBlock|CommentBlock|ProcessingInstructionBlock|Comment|Image|LinkReference|HorizontalRule)$/u.test(node.name)) {
			const lineStart = body.lastIndexOf('\n', node.from - 1) + 1;
			const from = /^(?:FencedCode|CodeBlock)$/u.test(node.name) && /^[ \t]*$/u.test(body.slice(lineStart, node.from)) ? lineStart : node.from;
			hidden.push({ from: offset + from, to: offset + node.to }); return false;
		}
		if (/^(?:EmphasisMark|StrikethroughMark|HighlightMark|CodeMark|LinkMark|HeaderMark|QuoteMark|ListMark|TaskMarker)$/u.test(node.name)) {
			let end = node.to;
			if (/^(?:HeaderMark|QuoteMark|ListMark|TaskMarker)$/u.test(node.name) && body[end] === ' ') end++;
			hidden.push({ from: offset + node.from, to: offset + end });
		}
		if (node.name === 'Escape') hidden.push({ from: offset + node.from, to: offset + node.from + 1 });
		return true;
	} });
	for (const match of body.matchAll(/%%[\s\S]*?(?:%%|$)/gu)) hidden.push({ from: offset + match.index, to: offset + match.index + match[0].length });
	hidden.sort((a, b) => a.from - b.from || b.to - a.to);
	const chunks: string[] = [], spans: SourceSpan[] = [];
	let cursor = 0, length = 0, last = '', separate = false;
	const emit = (text: string, sourceFrom: number, synthetic: boolean) => {
		if (!text) return;
		// A hidden block/line-break tag between displayed words separates them, as rendering does.
		if (separate && last && !/\s/u.test(last) && !/\s/u.test(text[0]!)) {
			separate = false;
			emit('\n', sourceFrom, true);
		}
		separate = false;
		chunks.push(text);
		spans.push({ from: length, to: length + text.length, sourceFrom, ...(synthetic ? { synthetic } : {}) });
		length += text.length;
		last = text[text.length - 1]!;
	};
	const retain = (from: number, to: number) => { if (to > from) emit(source.slice(from, to), from, false); };
	for (const range of hidden) {
		retain(cursor, range.from);
		if (range.from >= cursor) {
			if (range.separator) separate = true;
			if (range.insert) emit(range.insert, range.from, true);
		}
		cursor = Math.max(cursor, range.to);
	}
	retain(cursor, source.length);
	return new VisibleText(chunks.join(''), spans);
}

/**
 * Raw HTML where an automatic link must not be inserted: inside markup it would corrupt a tag, and Obsidian does
 * not render Markdown links inside an HTML block. Sorted, disjoint full-source ranges; empty without `<`.
 */
export function htmlLinkBarriers(source: string): TextRange[] {
	if (!source.includes('<')) return [];
	const { frontmatter, body } = splitFrontmatter(source);
	const offset = frontmatter.length, ranges: TextRange[] = [];
	markdownLanguage.parser.parse(body).iterate({ enter(node) {
		if (/^(?:HTMLBlock|HTMLTag|Comment|CommentBlock|ProcessingInstructionBlock)$/u.test(node.name)) {
			ranges.push({ from: offset + node.from, to: offset + node.to });
			return false;
		}
		return !/^(?:FencedCode|CodeBlock|InlineCode)$/u.test(node.name);
	} });
	return ranges;
}

/** Shared lexical definition: Unicode words/numbers, with internal apostrophes and hyphens retained. */
const VISIBLE_WORD = /[\p{L}\p{N}][\p{L}\p{N}\p{M}]*(?:['’-][\p{L}\p{N}][\p{L}\p{N}\p{M}]*)*/gu;
export function visibleWords(text: string): string[] {
	return text.match(VISIBLE_WORD) ?? [];
}

/** The same words with their UTF-16 offsets in `text`, for consumers that navigate to an occurrence. */
export function visibleWordTokens(text: string): { word: string; from: number; to: number }[] {
	return [...text.matchAll(VISIBLE_WORD)].map(match => ({ word: match[0], from: match.index, to: match.index + match[0].length }));
}
