/**
 * The parsed-span inventory of a Markdown body: structural Markdown, HTML elements, links, link-exclusion markers,
 * `%%` comments, math and block IDs, with exact source offsets (CRLF included). Manuscript restructuring proves a
 * split or join keeps every span; snapshot recovery proves an edit leaves unrelated spans unchanged and crosses none.
 */
import { linkExclusions } from '../lore/linking/lore-link-exclusions';
import { existingLinkRegions } from '../lore/linking/lore-link-occurrences';
import { highlightMarkdownParser } from './markdown-highlight';
import { isVoidElement, scanHtml } from './html-source';

export interface BodySyntax { kind: string; from: number; to: number; value?: string }

/** Source offsets, including CRLF. Paragraphs can be divided, structural Markdown must retain its parse. */
export function markdownSyntaxSpans(body: string, offset = 0): BodySyntax[] {
	const spans: BodySyntax[] = [];
	const add = (kind: string, from: number, to: number, value?: string) => {
		spans.push({ kind, from: offset + from, to: offset + to, value });
	};
	const tree = highlightMarkdownParser.parse(body);
	tree.iterate({ enter(node) {
		if (node.name !== 'Document' && node.name !== 'Paragraph') add(node.name, node.from, node.to);
	} });
	const open = new Map<string, number[]>();
	for (const tag of scanHtml(body)) {
		if (!tag.name || isVoidElement(tag.name) || tag.selfClosing) continue;
		if (tag.closing) {
			const start = open.get(tag.name)?.pop();
			if (start !== undefined) add('html-element', start, tag.to);
		} else {
			const positions = open.get(tag.name) ?? [];
			positions.push(tag.from);
			open.set(tag.name, positions);
		}
	}
	for (const positions of open.values()) for (const pos of positions) add('open-html-element', pos, body.length);
	const scan = existingLinkRegions(body, '');
	let next; do { next = scan.next(); } while (!next.done);
	for (const link of next.value) add('link', link.from, link.to, link.occurrence?.phrase);
	for (const marker of linkExclusions(body)) add('exclusion', marker.from, marker.to, String(marker.valid));
	for (const match of body.matchAll(/%%[\s\S]*?(?:%%|$)/gu)) add('comment', match.index, match.index + match[0].length);
	for (const match of body.matchAll(/(?<!\\)(\$\$|\$(?!\s))([\s\S]*?)(?<!\\)\1/gu))
		add('math', match.index, match.index + match[0].length);
	// A block reference names its prose, not just the trailing identifier.
	for (const match of body.matchAll(/(?:^|[ \t])\^([a-z\d-]+)[ \t]*(?=\r?$)/gimu)) {
		let block = tree.resolve(match.index + match[0].indexOf('^'), 1);
		while (block.parent && block.parent.name !== 'Document') block = block.parent;
		if (body.slice(block.from, match.index).trim() === '' && block.prevSibling) block = block.prevSibling;
		add('block-id', block.from, match.index + match[0].length, match[1]!.toLowerCase());
	}
	return spans.sort((a, b) => a.from - b.from || a.to - b.to || a.kind.localeCompare(b.kind));
}

export function equalSyntaxSpans(a: readonly BodySyntax[], b: readonly BodySyntax[]): boolean {
	return a.length === b.length && a.every((span, i) => span.kind === b[i]!.kind && span.from === b[i]!.from
		&& span.to === b[i]!.to && span.value === b[i]!.value);
}
