import { markdownLanguage } from '@codemirror/lang-markdown';
import type { MarkdownConfig, MarkdownParser } from '@lezer/markdown';

const EQUALS = 61;
const highlightDelimiter = { resolve: 'Highlight', mark: 'HighlightMark' };

/**
 * Obsidian's `==highlight==`, which the CommonMark/GFM grammar lacks. As in Obsidian, a highlight opens before and
 * closes after non-whitespace, may sit inside a word, and a run of three or more equals signs is text. Escapes, code
 * and raw HTML keep their precedence.
 */
export const highlightSyntax: MarkdownConfig = {
	defineNodes: ['Highlight', 'HighlightMark'],
	parseInline: [{
		name: 'Highlight',
		parse(cx, next, pos) {
			if (next !== EQUALS || cx.char(pos + 1) !== EQUALS) return -1;
			let end = pos + 2;
			while (cx.char(end) === EQUALS) end++;
			// Consume a longer run whole, or its last two signs would become a delimiter.
			if (end > pos + 2) return end;
			return cx.addDelimiter(highlightDelimiter, pos, end,
				!/^\s?$/u.test(cx.slice(end, Math.min(end + 1, cx.end))),
				pos > cx.offset && !/\s/u.test(cx.slice(pos - 1, pos)));
		},
		after: 'Emphasis',
	}],
};

/** The installed Markdown grammar plus highlights, for text projections outside an editor. */
export const highlightMarkdownParser = (markdownLanguage.parser as MarkdownParser).configure(highlightSyntax);

/** Replace the delimiters of the named nodes in one line with tags. */
function delimitersToHtml(line: string, nodes: Readonly<Record<string, readonly [tag: string, width: number]>>): string {
	const edits: { from: number; to: number; tag: string }[] = [];
	highlightMarkdownParser.parse(line).iterate({ enter(node) {
		const found = nodes[node.name];
		// Underscore emphasis stays with the export's own replacements.
		if (!found || line[node.from] === '_') return;
		const [tag, width] = found;
		edits.push({ from: node.from, to: node.from + width, tag: `<${tag}>` }, { from: node.to - width, to: node.to, tag: `</${tag}>` });
	} });
	return edits.sort((a, b) => b.from - a.from).reduce((text, edit) => text.slice(0, edit.from) + edit.tag + text.slice(edit.to), line);
}

/** One exported line with each highlight's delimiters replaced by `<mark>` tags. */
export function highlightsToHtml(line: string): string {
	return line.includes('==') ? delimitersToHtml(line, { Highlight: ['mark', 2] }) : line;
}

/** One exported line with asterisk emphasis as tags, nested as the writing surface shows it, which a regex cannot pair. */
export function emphasisToHtml(line: string): string {
	return line.includes('*') ? delimitersToHtml(line, { StrongEmphasis: ['strong', 2], Emphasis: ['em', 1] }) : line;
}
