/**
 * Safe generated HTML/XHTML for the HTML, EPUB and PDF outputs. Markup is emitted from an allowlist over the compile
 * model only: text is escaped, source attributes never pass through, links are http(s)/mailto, images are local
 * assets, and no script, external style, font or remote resource is referenced. The markup is well-formed XML, so
 * EPUB uses the same serializer.
 */
import type { Block, BodyItem, CompiledBook, ImageAsset, Inline, MatterSection } from './compile-model';
import type { CompileOptions } from './compile-options';

const INVALID_XML = new RegExp('[' + String.fromCharCode(0) + '-' + String.fromCharCode(8) + String.fromCharCode(11, 12) + String.fromCharCode(14) + '-'
	+ String.fromCharCode(31) + String.fromCharCode(0xfffe, 0xffff) + ']', 'gu');

/** Escape text or an attribute value and drop characters XML cannot carry. */
export function escapeXml(text: string): string {
	return text.replace(INVALID_XML, '').replace(/&/gu, '&amp;').replace(/</gu, '&lt;').replace(/>/gu, '&gt;').replace(/"/gu, '&quot;').replace(/'/gu, '&#39;');
}

export interface HtmlContext {
	/** The `src` of an image: a data URI for standalone HTML and PDF, a package path for EPUB. */
	readonly imageSrc: (asset: ImageAsset) => string;
	readonly separatorText: string;
	readonly separatorSpace: boolean;
	/** Link a navigation id to its document (EPUB splits sections into files). */
	readonly href?: (id: string) => string;
}

const TAGS: Readonly<Record<string, string>> = { em: 'em', strong: 'strong', u: 'u', del: 'del', mark: 'mark', sup: 'sup', sub: 'sub' };

export function inlinesHtml(inlines: readonly Inline[], context: HtmlContext): string {
	return inlines.map(inline => {
		switch (inline.t) {
			case 'text': return escapeXml(inline.text);
			case 'code': return `<code>${escapeXml(inline.text)}</code>`;
			case 'break': return '<br/>';
			case 'image': return `<img src="${escapeXml(context.imageSrc(inline.asset))}" alt="${escapeXml(inline.alt)}" width="${inline.asset.width}" height="${inline.asset.height}"/>`;
			case 'link': return `<a href="${escapeXml(inline.href)}">${inlinesHtml(inline.children, context)}</a>`;
			case 'mark': { const tag = TAGS[inline.mark]!; return `<${tag}>${inlinesHtml(inline.children, context)}</${tag}>`; }
		}
		return '';
	}).join('');
}

const onlyImages = (inlines: readonly Inline[]) => inlines.length > 0 && inlines.every(inline => inline.t === 'image');

export function sceneBreakHtml(context: HtmlContext): string {
	return context.separatorText
		? `<p class="scene-break" role="separator">${escapeXml(context.separatorText)}</p>`
		: '<p class="scene-break scene-space" aria-hidden="true">&#160;</p>';
}

export function blocksHtml(blocks: readonly Block[], context: HtmlContext): string {
	return blocks.map(block => {
		switch (block.t) {
			case 'p': return onlyImages(block.inlines) ? `<p class="figure">${inlinesHtml(block.inlines, context)}</p>` : `<p>${inlinesHtml(block.inlines, context)}</p>`;
			case 'h': return `<h${block.level}>${inlinesHtml(block.inlines, context)}</h${block.level}>`;
			case 'quote': return `<blockquote>${blocksHtml(block.blocks, context)}</blockquote>`;
			case 'code': return `<pre><code>${escapeXml(block.text)}</code></pre>`;
			case 'hr': return context.separatorText ? sceneBreakHtml(context) : '<p class="scene-break" role="separator">* * *</p>';
			case 'list': {
				const tag = block.ordered ? 'ol' : 'ul';
				const start = block.ordered && block.start !== 1 ? ` start="${block.start}"` : '';
				const items = block.items.map(item => {
					const box = item.checked === null ? '' : item.checked ? '☑ ' : '☐ ';
					const [first, ...rest] = item.blocks;
					// A simple item keeps its text directly in the list item.
					if (first?.t === 'p') return `<li>${escapeXml(box)}${inlinesHtml(first.inlines, context)}${blocksHtml(rest, context)}</li>`;
					return `<li>${escapeXml(box)}${blocksHtml(item.blocks, context)}</li>`;
				}).join('');
				return `<${tag}${start}>${items}</${tag}>`;
			}
		}
		return '';
	}).join('\n');
}

export function bodyItemHtml(item: BodyItem, context: HtmlContext): string {
	switch (item.kind) {
		case 'part': return `<h1 class="part" id="${escapeXml(item.id)}">${escapeXml(item.title)}</h1>`;
		case 'chapter': {
			const classes = 'chapter' + (item.pageBreak ? ' page-break' : '');
			if (!item.visible) return `<div class="${classes} chapter-anchor" id="${escapeXml(item.id)}"></div>`;
			const label = item.label ? `<span class="label">${escapeXml(item.label)}</span>` : '';
			const title = item.title ? `<span class="title">${escapeXml(item.title)}</span>` : '';
			return `<h2 class="${classes}" id="${escapeXml(item.id)}">${label}${label && title ? ' ' : ''}${title}</h2>`;
		}
		case 'scene-title': return `<h3 class="scene-title" id="${escapeXml(item.id)}">${escapeXml(item.title)}</h3>`;
		case 'separator': return sceneBreakHtml(context);
		case 'content': return blocksHtml(item.blocks, context);
	}
	return '';
}

export function titlePageHtml(book: CompiledBook): string {
	const lines = [`<h1 class="book-title">${escapeXml(book.title)}</h1>`];
	if (book.author) lines.push(`<p class="book-author">${escapeXml(book.author)}</p>`);
	if (book.contact.length) lines.push(`<p class="book-contact">${book.contact.map(escapeXml).join('<br/>')}</p>`);
	if (book.wordCount) lines.push(`<p class="book-words">${escapeXml(book.wordCount)}</p>`);
	return `<section class="title-page">${lines.join('\n')}</section>`;
}

export function matterHtml(section: MatterSection, context: HtmlContext): string {
	return `<section class="matter" id="${escapeXml(section.id)}">${blocksHtml(section.blocks, context)}</section>`;
}

export function contentsHtml(book: CompiledBook, context: HtmlContext, heading = 'Contents'): string {
	const href = context.href ?? ((id: string) => '#' + id);
	const items = book.nav.map(entry => `<li class="depth-${entry.depth}"><a href="${escapeXml(href(entry.id))}">${escapeXml(entry.label)}</a></li>`).join('\n');
	return `<nav class="contents" aria-label="${escapeXml(heading)}"><h2 class="contents-title">${escapeXml(heading)}</h2><ol>${items}</ol></nav>`;
}

/** Reading styles shared by the standalone HTML and EPUB: reflowable, reader-controlled fonts, no remote assets. */
export function readingCss(options: Pick<CompileOptions, 'highlights'>): string {
	return `
p { margin: 0; text-indent: 1.5em; }
h1 + p, h2 + p, h3 + p, h4 + p, h5 + p, h6 + p, .scene-break + p, .chapter-anchor + p, blockquote p, li p, .matter > p:first-child,
.title-page p, p.figure { text-indent: 0; }
h1, h2, h3, h4, h5, h6 { font-weight: normal; line-height: 1.3; page-break-after: avoid; break-after: avoid; }
.part { text-align: center; font-size: 1.6em; margin: 3em 0 2em; }
.chapter { text-align: center; font-size: 1.4em; margin: 2.5em 0 1.5em; }
.chapter .label, .chapter .title { display: block; }
.chapter .label + .title { font-size: 0.85em; margin-top: 0.3em; }
.scene-title { font-size: 1.1em; font-style: italic; margin: 1.5em 0 0.75em; }
.scene-break { text-align: center; text-indent: 0; margin: 1em 0; }
.title-page { text-align: center; margin: 3em 0; }
.book-title { font-size: 2em; margin-bottom: 0.5em; }
.book-author { font-size: 1.2em; margin-bottom: 2em; }
.book-contact, .book-words { font-size: 0.9em; }
blockquote { margin: 1em 2em; }
pre { white-space: pre-wrap; font-size: 0.85em; margin: 1em 0; }
p.figure { text-align: center; margin: 1em 0; }
img { max-width: 100%; height: auto; }
.cover { margin: 0; text-align: center; }
.contents ol { list-style: none; padding: 0; }
.contents li { margin: 0.3em 0; }
.contents .depth-1 { margin-left: 1.5em; } .contents .depth-2 { margin-left: 3em; } .contents .depth-3 { margin-left: 4.5em; }
.matter { margin: 2em 0; }
${options.highlights ? 'mark { background-color: #fff3a3; color: inherit; }' : 'mark { background: none; color: inherit; }'}
`.trim();
}

export interface HtmlDocumentOptions {
	readonly context: HtmlContext;
	/** Extra CSS appended after the reading styles (the PDF print styles). */
	readonly css?: string;
	readonly contents: boolean;
	readonly screen: boolean;
}

/** One standalone UTF-8 document: no scripts, no external requests, embedded local assets. */
export function htmlDocument(book: CompiledBook, options: HtmlDocumentOptions & Pick<CompileOptions, 'highlights'>): string {
	const { context } = options;
	const sections: string[] = [];
	if (book.cover) sections.push(`<figure class="cover"><img src="${escapeXml(context.imageSrc(book.cover))}" alt="Cover"/></figure>`);
	if (book.titlePage) sections.push(titlePageHtml(book));
	if (options.contents && book.nav.length) sections.push(contentsHtml(book, context));
	for (const section of book.front) sections.push(matterHtml(section, context));
	sections.push(`<section class="book-body">\n${book.body.map(item => bodyItemHtml(item, context)).join('\n')}\n</section>`);
	for (const section of book.back) sections.push(matterHtml(section, context));
	const screen = options.screen ? `
body { margin: 0; background: #fbfaf7; color: #1f1f1f; font-family: Georgia, "Times New Roman", serif; font-size: 1.1em; line-height: 1.65; }
main { max-width: 36em; margin: 0 auto; padding: 2.5em 1.25em 4em; }
a { color: inherit; }
.cover img { max-height: 90vh; }
@media (prefers-color-scheme: dark) { body { background: #1d1d1f; color: #e4e2dc; }${options.highlights ? ' mark { color: #1d1d1f; }' : ''} }` : '';
	return `<!DOCTYPE html>
<html lang="${escapeXml(book.language)}">
<head>
<meta charset="utf-8"/>
<meta name="viewport" content="width=device-width, initial-scale=1"/>
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"/>
<title>${escapeXml(book.title)}</title>
${book.author ? `<meta name="author" content="${escapeXml(book.author)}"/>\n` : ''}<style>
${readingCss(options)}${screen}${options.css ? '\n' + options.css : ''}
</style>
</head>
<body>
<main>
${sections.join('\n')}
</main>
</body>
</html>
`;
}

export function base64(bytes: Uint8Array): string {
	let binary = '';
	for (let index = 0; index < bytes.length; index += 0x8000) binary += String.fromCharCode(...bytes.subarray(index, index + 0x8000));
	return btoa(binary);
}

export function dataUri(asset: ImageAsset): string {
	return `data:image/${asset.type};base64,${base64(asset.data)}`;
}
