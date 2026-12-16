/**
 * EPUB 3: the shared XHTML content packaged with the shared ZIP writer. `mimetype` is the first, stored entry; the
 * package has title, language, identifier and modification date, one XHTML document per Part or Chapter, a navigation
 * document covering the included sections (always, even with chapter headings hidden), the manifest, the spine and the
 * local images. Styling leaves fonts and reflow to the reader.
 */
import type { Block, BodyItem, CompiledBook, ImageAsset, Inline, NavEntry } from './compile-model';
import { bodyItemHtml, escapeXml, matterHtml, readingCss, titlePageHtml, type HtmlContext } from './compile-html';
import { zip, type ZipEntry } from './compile-zip';
import type { CompileOptions } from './compile-options';

const LANGUAGE = /^[A-Za-z]{2,8}(?:-[A-Za-z0-9]{1,8})*$/u;

/** A well-formed BCP 47 tag, or `en`. */
export function epubLanguage(language: string): string {
	return LANGUAGE.test(language) ? language : 'en';
}

function collectAssets(book: CompiledBook): ImageAsset[] {
	const assets = new Map<string, ImageAsset>();
	const inlines = (list: readonly Inline[]) => { for (const inline of list) {
		if (inline.t === 'image') assets.set(inline.asset.id, inline.asset);
		else if (inline.t === 'mark' || inline.t === 'link') inlines(inline.children);
	} };
	const blocks = (list: readonly Block[]) => { for (const block of list) {
		if (block.t === 'p' || block.t === 'h') inlines(block.inlines);
		else if (block.t === 'quote') blocks(block.blocks);
		else if (block.t === 'list') for (const item of block.items) blocks(item.blocks);
	} };
	if (book.cover) assets.set(book.cover.id, book.cover);
	for (const section of [...book.front, ...book.back]) blocks(section.blocks);
	for (const item of book.body) if (item.kind === 'content') blocks(item.blocks);
	return [...assets.values()];
}

const assetFile = (asset: ImageAsset) => `images/${asset.id}.${asset.type === 'png' ? 'png' : 'jpg'}`;

function xhtml(title: string, language: string, body: string, bodyClass = ''): string {
	return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE html>
<html xmlns="http://www.w3.org/1999/xhtml" xmlns:epub="http://www.idpf.org/2007/ops" xml:lang="${escapeXml(language)}" lang="${escapeXml(language)}">
<head>
<meta charset="utf-8"/>
<title>${escapeXml(title)}</title>
<link rel="stylesheet" type="text/css" href="style.css"/>
</head>
<body${bodyClass ? ` class="${bodyClass}"` : ''}>
${body}
</body>
</html>
`;
}

/** Body items in reading documents: a new document at each Part, and at each Chapter not directly after its Part. */
function splitBody(body: readonly BodyItem[]): BodyItem[][] {
	const files: BodyItem[][] = [];
	let current: BodyItem[] = [];
	let previous: BodyItem | null = null;
	for (const item of body) {
		const starts = item.kind === 'part' || item.kind === 'chapter' && previous?.kind !== 'part';
		if (starts && current.length) { files.push(current); current = []; }
		current.push(item);
		previous = item;
	}
	if (current.length) files.push(current);
	return files;
}

function navList(entries: readonly NavEntry[], href: (id: string) => string): string {
	// Nest by depth; a jump of more than one level is clamped so the list stays well-formed.
	let html = '<ol>', depth = 0, open = false;
	for (const entry of entries) {
		const target = Math.min(entry.depth, depth + (open ? 1 : 0));
		if (target > depth) { html += '<ol>'; depth = target; }
		else {
			if (open) html += '</li>';
			while (depth > target) { html += '</ol></li>'; depth--; }
		}
		html += `<li><a href="${escapeXml(href(entry.id))}">${escapeXml(entry.label)}</a>`;
		open = true;
	}
	if (open) html += '</li>';
	while (depth > 0) { html += '</ol></li>'; depth--; }
	return html + '</ol>';
}

export function epubPackage(book: CompiledBook, options: Pick<CompileOptions, 'contents' | 'highlights'>, modified = new Date(), identifier = crypto.randomUUID()): Uint8Array {
	const language = epubLanguage(book.language);
	const assets = collectAssets(book);
	const location = new Map<string, string>();
	const documents: { id: string; file: string; title: string; html: string; linear?: boolean }[] = [];
	const context: HtmlContext = { imageSrc: assetFile, separatorText: book.separatorText, separatorSpace: book.separatorSpace };

	if (book.cover) documents.push({ id: 'cover', file: 'cover.xhtml', title: 'Cover',
		html: xhtml('Cover', language, `<section epub:type="cover" class="cover"><img src="${assetFile(book.cover)}" alt="Cover"/></section>`, 'cover-page') });
	if (book.titlePage) documents.push({ id: 'title-page', file: 'title.xhtml', title: book.title, html: xhtml(book.title, language, titlePageHtml(book)) });
	const navIndex = documents.length;
	book.front.forEach((section, index) => {
		const file = `front-${index + 1}.xhtml`;
		location.set(section.id, file);
		documents.push({ id: `front-${index + 1}`, file, title: section.title, html: xhtml(section.title, language, matterHtml(section, context)) });
	});
	splitBody(book.body).forEach((items, index) => {
		const file = `text-${String(index + 1).padStart(3, '0')}.xhtml`;
		for (const item of items) if ('id' in item) location.set(item.id, file);
		const heading = items.find(item => item.kind === 'chapter' || item.kind === 'part');
		const title = heading?.kind === 'chapter' ? heading.navLabel : heading?.kind === 'part' ? heading.title : book.title;
		documents.push({ id: `text-${index + 1}`, file, title, html: xhtml(title, language, items.map(item => bodyItemHtml(item, context)).join('\n')) });
	});
	book.back.forEach((section, index) => {
		const file = `back-${index + 1}.xhtml`;
		location.set(section.id, file);
		documents.push({ id: `back-${index + 1}`, file, title: section.title, html: xhtml(section.title, language, matterHtml(section, context)) });
	});

	const href = (id: string) => `${location.get(id) ?? documents[0]!.file}#${id}`;
	// Navigation always reaches the reading content, even when no chapter or part produced an entry.
	const firstText = documents.find(document => document.id.startsWith('text-'))!;
	const nav = book.nav.length ? navList(book.nav, href) : `<ol><li><a href="${firstText.file}">${escapeXml(book.title)}</a></li></ol>`;
	const navHtml = xhtml('Contents', language, `<nav epub:type="toc" id="toc" class="contents"><h2 class="contents-title">Contents</h2>${nav}</nav>`);
	const css = `${readingCss(options)}
.cover-page { margin: 0; padding: 0; text-align: center; }
.cover-page img { max-height: 100vh; }
.title-page { margin-top: 20%; }
`;
	const stamp = modified.toISOString().replace(/\.\d{3}Z$/u, 'Z');
	const spine = documents.map(document => `<itemref idref="${document.id}"/>`);
	if (options.contents) spine.splice(navIndex, 0, '<itemref idref="nav"/>');
	const opf = `<?xml version="1.0" encoding="UTF-8"?>
<package xmlns="http://www.idpf.org/2007/opf" version="3.0" unique-identifier="book-id" xml:lang="${escapeXml(language)}">
<metadata xmlns:dc="http://purl.org/dc/elements/1.1/">
<dc:identifier id="book-id">urn:uuid:${identifier}</dc:identifier>
<dc:title>${escapeXml(book.title)}</dc:title>
<dc:language>${escapeXml(language)}</dc:language>
${book.author ? `<dc:creator>${escapeXml(book.author)}</dc:creator>\n` : ''}<meta property="dcterms:modified">${stamp}</meta>
</metadata>
<manifest>
<item id="nav" href="nav.xhtml" media-type="application/xhtml+xml" properties="nav"/>
<item id="style" href="style.css" media-type="text/css"/>
${documents.map(document => `<item id="${document.id}" href="${document.file}" media-type="application/xhtml+xml"/>`).join('\n')}
${assets.map(asset => `<item id="${asset.id}" href="${assetFile(asset)}" media-type="image/${asset.type}"${asset === book.cover ? ' properties="cover-image"' : ''}/>`).join('\n')}
</manifest>
<spine>
${spine.join('\n')}
</spine>
</package>
`;
	const entries: ZipEntry[] = [
		{ name: 'mimetype', data: 'application/epub+zip', store: true },
		{ name: 'META-INF/container.xml', data: `<?xml version="1.0" encoding="UTF-8"?>
<container version="1.0" xmlns="urn:oasis:names:tc:opendocument:xmlns:container">
<rootfiles><rootfile full-path="OEBPS/content.opf" media-type="application/oebps-package+xml"/></rootfiles>
</container>
` },
		{ name: 'OEBPS/content.opf', data: opf },
		{ name: 'OEBPS/nav.xhtml', data: navHtml },
		{ name: 'OEBPS/style.css', data: css },
		...documents.map(document => ({ name: `OEBPS/${document.file}`, data: document.html })),
		...assets.map(asset => ({ name: `OEBPS/${assetFile(asset)}`, data: asset.data, store: true })),
	];
	return zip(entries);
}
