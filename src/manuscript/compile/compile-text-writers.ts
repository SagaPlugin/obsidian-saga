/**
 * The portable text outputs. Markdown is ordinary CommonMark/GFM: a blank line between paragraphs (so each prose
 * line stays its own paragraph), `*`/`**`/`~~` emphasis, headings and the chosen separators. Styles Markdown cannot
 * represent portably (highlight, underline, superscript, subscript) keep their words without the style. Plain text
 * keeps the words with readable paragraph, chapter and scene boundaries. Neither has vault links or sidecar files:
 * images are their textual alternatives.
 */
import type { Block, BodyItem, CompiledBook, Inline, MatterSection } from './compile-model';
import { inlineText } from './compile-model';

// ---- Markdown ----

/**
 * Escape literal text so it cannot form Markdown or HTML syntax. Brackets only become links next to a destination,
 * label or definition, so a closing bracket is escaped only there and bracketed prose stays readable.
 */
export function escapeMarkdown(text: string): string {
	return text.replace(/[\\`*_<~]|\](?=[([:])/gu, character => '\\' + character)
		.replace(/==/gu, '=\\=')
		.replace(/&(?=#?[A-Za-z0-9]+;)/gu, '&amp;');
}

/** Escape what would start block syntax at the start of a line. */
function escapeLineStart(line: string): string {
	return line.replace(/^(\s*)([#>+-]|\d+[.)])(?=\s|$)/u, (_match, space: string, marker: string) =>
		space + (/^\d/u.test(marker) ? marker.replace(/([.)])$/u, '\\$1') : '\\' + marker));
}

const MD_MARKS: Readonly<Record<string, string>> = { em: '*', strong: '**', del: '~~' };

export function inlinesMarkdown(inlines: readonly Inline[]): string {
	return inlines.map(inline => {
		switch (inline.t) {
			case 'text': return escapeMarkdown(inline.text);
			case 'break': return '\\\n';
			case 'image': return escapeMarkdown(`[Image: ${inline.alt || 'image'}]`);
			case 'code': {
				const longest = Math.max(0, ...(inline.text.match(/`+/gu) ?? []).map(run => run.length));
				const fence = '`'.repeat(longest + 1), pad = inline.text.startsWith('`') || inline.text.endsWith('`') ? ' ' : '';
				return fence + pad + inline.text + pad + fence;
			}
			case 'link': {
				const href = inline.href.replace(/[<>\s]/gu, encodeURIComponent);
				return `[${inlinesMarkdown(inline.children)}](${/[()]/u.test(href) ? `<${href}>` : href})`;
			}
			case 'mark': {
				const content = inlinesMarkdown(inline.children);
				const delimiter = MD_MARKS[inline.mark];
				if (!delimiter) return content;
				// Delimiters must touch non-space text to be emphasis, so edge spaces move outside.
				const lead = /^\s*/u.exec(content)![0], trail = /\s*$/u.exec(content)![0];
				const core = content.slice(lead.length, content.length - trail.length);
				return core ? lead + delimiter + core + delimiter + trail : content;
			}
		}
		return '';
	}).join('');
}

function indent(text: string, prefix: string, first = prefix): string {
	return text.split('\n').map((line, index) => (index === 0 ? first : line ? prefix : prefix.trimEnd()) + line).join('\n');
}

export function blocksMarkdown(blocks: readonly Block[], separator: string): string {
	return blocks.map(block => {
		switch (block.t) {
			case 'p': return escapeLineStart(inlinesMarkdown(block.inlines));
			case 'h': return '#'.repeat(block.level) + ' ' + inlinesMarkdown(block.inlines);
			case 'quote': return indent(blocksMarkdown(block.blocks, separator), '> ');
			case 'hr': return separator;
			case 'code': {
				const longest = Math.max(2, ...(block.text.match(/^`+/gmu) ?? []).map(run => run.length));
				const fence = '`'.repeat(longest + 1);
				return `${fence}\n${block.text}\n${fence}`;
			}
			case 'list': return block.items.map((item, index) => {
				const marker = block.ordered ? `${block.start + index}. ` : '- ';
				const box = item.checked === null ? '' : item.checked ? '[x] ' : '[ ] ';
				const content = blocksMarkdown(item.blocks, separator) || '';
				return indent(box + content, ' '.repeat(marker.length), marker);
			}).join('\n');
		}
		return '';
	}).join('\n\n');
}

/** A visible scene break: the chosen text escaped as a paragraph, or a non-breaking space paragraph for spacing. */
function markdownSeparator(book: CompiledBook): string {
	if (!book.separatorText) return '&nbsp;';
	return book.separatorText === '* * *' ? '* * *' : escapeLineStart(escapeMarkdown(book.separatorText));
}

function matterMarkdown(sections: readonly MatterSection[], separator: string): string[] {
	return sections.map(section => blocksMarkdown(section.blocks, separator));
}

export function markdownDocument(book: CompiledBook): string {
	const separator = markdownSeparator(book);
	const parts: string[] = [];
	if (book.titlePage) {
		parts.push('# ' + escapeMarkdown(book.title));
		const lines = [book.author, ...book.contact, book.wordCount ?? ''].filter(Boolean).map(line => escapeLineStart(escapeMarkdown(line)));
		if (lines.length) parts.push(lines.join('\\\n'));
	}
	const matter = (sections: readonly MatterSection[]) => { for (const text of matterMarkdown(sections, separator)) parts.push(text, '---'); };
	matter(book.front);
	for (const item of book.body) {
		const text = bodyItemMarkdown(item, separator);
		if (text) parts.push(text);
	}
	if (book.back.length) for (const text of matterMarkdown(book.back, separator)) parts.push('---', text);
	return parts.join('\n\n') + '\n';
}

function bodyItemMarkdown(item: BodyItem, separator: string): string {
	switch (item.kind) {
		case 'part': return '# ' + escapeMarkdown(item.title);
		case 'chapter': return item.visible ? '## ' + escapeMarkdown([item.label, item.title].filter(Boolean).join(': ')) : '';
		case 'scene-title': return '### ' + escapeMarkdown(item.title);
		case 'separator': return separator;
		case 'content': return blocksMarkdown(item.blocks, separator);
	}
	return '';
}

// ---- Plain text ----

function inlinesText(inlines: readonly Inline[]): string {
	return inlines.map(inline => {
		if (inline.t === 'link') {
			const label = inlinesText(inline.children);
			const target = inline.href.replace(/^mailto:/iu, '');
			return label === target || label === inline.href ? label : `${label} <${target}>`;
		}
		if (inline.t === 'image') return `[Image: ${inline.alt || 'image'}]`;
		return inline.t === 'mark' ? inlinesText(inline.children) : inlineText([inline]);
	}).join('');
}

function blocksText(blocks: readonly Block[], separator: string): string {
	return blocks.map(block => {
		switch (block.t) {
			case 'p': case 'h': return inlinesText(block.inlines);
			case 'quote': return indent(blocksText(block.blocks, separator), '    ');
			case 'hr': return separator;
			case 'code': return indent(block.text, '    ');
			case 'list': return block.items.map((item, index) => {
				const marker = block.ordered ? `${block.start + index}. ` : '- ';
				const box = item.checked === null ? '' : item.checked ? '[x] ' : '[ ] ';
				return indent(box + blocksText(item.blocks, separator), ' '.repeat(marker.length), marker);
			}).join('\n');
		}
		return '';
	}).join('\n\n');
}

export function textDocument(book: CompiledBook): string {
	const separator = book.separatorText;
	const parts: string[] = [];
	if (book.titlePage) parts.push([book.title, book.author, ...book.contact, book.wordCount ?? ''].filter(Boolean).join('\n'));
	for (const section of book.front) parts.push(blocksText(section.blocks, separator || '* * *'));
	for (const item of book.body) {
		let text = '';
		if (item.kind === 'part') text = item.title.toLocaleUpperCase();
		else if (item.kind === 'chapter') text = item.visible ? [item.label, item.title].filter(Boolean).join(': ') : '';
		else if (item.kind === 'scene-title') text = item.title;
		// Spacing is one extra empty line; an explicit "no marker" adds nothing beyond the paragraph break.
		else if (item.kind === 'separator') text = separator || ' ';
		else text = blocksText(item.blocks, separator || '* * *');
		if (text) parts.push(text);
	}
	for (const section of book.back) parts.push(blocksText(section.blocks, separator || '* * *'));
	return parts.join('\n\n').replace(/\n \n/gu, '\n\n') + '\n';
}
