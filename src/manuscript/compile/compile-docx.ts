/**
 * DOCX: a constrained WordprocessingML subset written directly over the shared ZIP writer. Paragraph and character
 * styles, runs (bold, italic, underline, strike, highlight, superscript, subscript), navigable headings (Heading 1–6),
 * chapter page breaks, inline images, simple lists (marker text with a hanging indent), block quotes, a running
 * header or page-number footer with a PAGE field, and genuine text. Element order follows the schema sequences
 * (CT_PPr, CT_RPr, CT_SectPr), which the Open XML SDK validator checks.
 */
import type { Block, BodyItem, CompiledBook, ImageAsset, Inline, InlineMark } from './compile-model';
import { escapeXml } from './compile-html';
import { runningHeaderText, type CompileOptions, type PageLayout } from './compile-options';
import { zip } from './compile-zip';
import { epubLanguage } from './compile-epub';

const TWIPS_PER_INCH = 1440, EMU_PER_INCH = 914400;
const NS = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"';
const DRAWING_NS = 'xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture"';

interface Run { readonly marks: ReadonlySet<InlineMark>; readonly text?: string; readonly code?: boolean; readonly br?: boolean; readonly image?: { asset: ImageAsset; alt: string } }

const PAGE: Readonly<Record<PageLayout['size'], [number, number]>> = { letter: [12240, 15840], a4: [11906, 16838] };

/** Text for `w:t`: escaped, with characters Word cannot carry dropped. */
const text = (value: string) => escapeXml(value).replace(/&#39;/gu, '\'');

class DocxBuilder {
	readonly relationships: string[] = [];
	readonly media = new Map<string, { asset: ImageAsset; rid: string; file: string }>();
	private drawingId = 0;
	constructor(private readonly options: CompileOptions) {}

	rel(type: string, target: string, external = false): string {
		const id = `rId${this.relationships.length + 10}`;
		this.relationships.push(`<Relationship Id="${id}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/${type}" Target="${escapeXml(target)}"${external ? ' TargetMode="External"' : ''}/>`);
		return id;
	}

	private flatten(inlines: readonly Inline[], marks: ReadonlySet<InlineMark>, out: { runs: Run[]; link: string | null }[], link: string | null): void {
		for (const inline of inlines) {
			if (inline.t === 'mark') this.flatten(inline.children, new Set([...marks, inline.mark]), out, link);
			else if (inline.t === 'link') this.flatten(inline.children, marks, out, inline.href);
			else {
				const run: Run = inline.t === 'text' ? { marks, text: inline.text } : inline.t === 'code' ? { marks, text: inline.text, code: true }
					: inline.t === 'break' ? { marks, br: true } : { marks, image: { asset: inline.asset, alt: inline.alt } };
				const last = out[out.length - 1];
				if (last && last.link === link) last.runs.push(run); else out.push({ runs: [run], link });
			}
		}
	}

	private runXml(run: Run, hyperlink: boolean): string {
		const props: string[] = [];
		if (hyperlink) props.push('<w:rStyle w:val="Hyperlink"/>');
		else if (run.code) props.push('<w:rStyle w:val="VerbatimChar"/>');
		if (run.marks.has('strong')) props.push('<w:b/>');
		if (run.marks.has('em')) props.push('<w:i/>');
		if (run.marks.has('del')) props.push('<w:strike/>');
		if (run.marks.has('mark') && this.options.highlights) props.push('<w:highlight w:val="yellow"/>');
		if (run.marks.has('u')) props.push('<w:u w:val="single"/>');
		if (run.marks.has('sup') || run.marks.has('sub')) props.push(`<w:vertAlign w:val="${run.marks.has('sup') ? 'superscript' : 'subscript'}"/>`);
		const rPr = props.length ? `<w:rPr>${props.join('')}</w:rPr>` : '';
		if (run.br) return `<w:r>${rPr}<w:br/></w:r>`;
		if (run.image) return `<w:r>${rPr}${this.drawing(run.image.asset, run.image.alt)}</w:r>`;
		return `<w:r>${rPr}<w:t xml:space="preserve">${text(run.text ?? '')}</w:t></w:r>`;
	}

	runs(inlines: readonly Inline[]): string {
		const groups: { runs: Run[]; link: string | null }[] = [];
		this.flatten(inlines, new Set(), groups, null);
		return groups.map(group => {
			const xml = group.runs.map(run => this.runXml(run, group.link !== null)).join('');
			return group.link ? `<w:hyperlink r:id="${this.rel('hyperlink', group.link, true)}">${xml}</w:hyperlink>` : xml;
		}).join('');
	}

	private drawing(asset: ImageAsset, alt: string): string {
		let media = this.media.get(asset.id);
		if (!media) {
			const file = `media/${asset.id}.${asset.type === 'png' ? 'png' : 'jpeg'}`;
			media = { asset, file, rid: this.rel('image', file) };
			this.media.set(asset.id, media);
		}
		const layout = this.options.layout, [width] = PAGE[layout.size];
		const maxWidth = (width / TWIPS_PER_INCH - 2 * layout.margin) * EMU_PER_INCH;
		// 96 px per inch at natural size, scaled down to the text width with the aspect ratio kept.
		let cx = asset.width / 96 * EMU_PER_INCH, cy = asset.height / 96 * EMU_PER_INCH;
		if (cx > maxWidth) { cy = cy * maxWidth / cx; cx = maxWidth; }
		cx = Math.max(1, Math.round(cx)); cy = Math.max(1, Math.round(cy));
		const id = ++this.drawingId, name = escapeXml(alt || `Image ${id}`);
		return `<w:drawing><wp:inline distT="0" distB="0" distL="0" distR="0"><wp:extent cx="${cx}" cy="${cy}"/><wp:docPr id="${id}" name="Image ${id}" descr="${name}"/>`
			+ `<a:graphic><a:graphicData uri="http://schemas.openxmlformats.org/drawingml/2006/picture"><pic:pic><pic:nvPicPr><pic:cNvPr id="${id}" name="Image ${id}" descr="${name}"/><pic:cNvPicPr/></pic:nvPicPr>`
			+ `<pic:blipFill><a:blip r:embed="${media.rid}"/><a:stretch><a:fillRect/></a:stretch></pic:blipFill>`
			+ `<pic:spPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="${cx}" cy="${cy}"/></a:xfrm><a:prstGeom prst="rect"><a:avLst/></a:prstGeom></pic:spPr></pic:pic></a:graphicData></a:graphic></wp:inline></w:drawing>`;
	}
}

interface ParagraphProps { style?: string; pageBreak?: boolean; indent?: { left: number; hanging?: number } }

/** One paragraph; `pPr` children in schema order (pStyle, pageBreakBefore, ind). */
function paragraph(content: string, props: ParagraphProps = {}): string {
	const pPr: string[] = [];
	if (props.style) pPr.push(`<w:pStyle w:val="${props.style}"/>`);
	if (props.pageBreak) pPr.push('<w:pageBreakBefore/>');
	if (props.indent) pPr.push(`<w:ind w:left="${props.indent.left}"${props.indent.hanging ? ` w:hanging="${props.indent.hanging}"` : ''}/>`);
	return `<w:p>${pPr.length ? `<w:pPr>${pPr.join('')}</w:pPr>` : ''}${content}</w:p>`;
}

const textRun = (value: string) => `<w:r><w:t xml:space="preserve">${text(value)}</w:t></w:r>`;

/** Running state: whether the next paragraph opens a run of prose (no indent), and a pending page break. */
interface FlowState { first: boolean; pageBreak: boolean; started: boolean }

function blocksXml(builder: DocxBuilder, blocks: readonly Block[], separator: string, state: FlowState, depth = 0, quoted = false): string[] {
	const out: string[] = [];
	const take = () => { const pageBreak = state.pageBreak; state.pageBreak = false; state.started = true; return pageBreak; };
	for (const block of blocks) {
		if (block.t === 'p') {
			const figure = block.inlines.every(inline => inline.t === 'image');
			out.push(paragraph(builder.runs(block.inlines), { style: quoted ? 'BlockText' : figure ? 'Figure' : state.first ? 'FirstParagraph' : undefined, pageBreak: take() }));
			state.first = false;
		} else if (block.t === 'h') {
			out.push(paragraph(builder.runs(block.inlines), { style: `Heading${block.level}`, pageBreak: take() }));
			state.first = true;
		} else if (block.t === 'quote') {
			out.push(...blocksXml(builder, block.blocks, separator, state, depth, true));
			state.first = false;
		} else if (block.t === 'code') {
			out.push(paragraph(block.text.split('\n').map(textRun).join('<w:r><w:br/></w:r>'), { style: 'SourceCode', pageBreak: take() }));
			state.first = false;
		} else if (block.t === 'hr') {
			out.push(paragraph(textRun(separator || '* * *'), { style: 'SceneBreak', pageBreak: take() }));
			state.first = true;
		} else if (block.t === 'list') {
			block.items.forEach((item, index) => {
				const marker = (block.ordered ? `${block.start + index}.` : '•') + (item.checked === null ? '' : item.checked ? ' ☒' : ' ☐');
				const [head, ...rest] = item.blocks;
				const runs = head?.t === 'p' ? builder.runs(head.inlines) : '';
				out.push(paragraph(`${textRun(marker)}<w:r><w:tab/></w:r>${runs}`, { style: 'ListParagraph', indent: { left: 720 * (depth + 1), hanging: 360 }, pageBreak: take() }));
				out.push(...blocksXml(builder, head?.t === 'p' ? rest : item.blocks, separator, { first: false, pageBreak: false, started: true }, depth + 1, quoted));
			});
			state.first = false;
		}
	}
	return out;
}

function bodyItemXml(builder: DocxBuilder, item: BodyItem, book: CompiledBook, layout: PageLayout, state: FlowState): string[] {
	if (item.kind === 'content') return blocksXml(builder, item.blocks, book.separatorText, state);
	if (item.kind === 'chapter' && !item.visible) {
		// A hidden heading still starts its page; the break moves to the chapter's first paragraph.
		state.pageBreak ||= item.pageBreak;
		return [];
	}
	if (item.kind === 'separator' && !book.separatorText && !book.separatorSpace) return [];
	const pageBreak = state.pageBreak || (item.kind === 'chapter' && item.pageBreak) || (item.kind === 'part' && layout.chapterBreaks && state.started);
	state.pageBreak = false;
	state.started = true;
	state.first = true;
	switch (item.kind) {
		case 'part': return [paragraph(textRun(item.title), { style: 'Heading1', pageBreak })];
		case 'chapter': return [paragraph([item.label, item.title].filter(Boolean).map(textRun).join('<w:r><w:br/></w:r>'), { style: 'Heading2', pageBreak })];
		case 'scene-title': return [paragraph(textRun(item.title), { style: 'Heading3', pageBreak })];
		case 'separator': return [paragraph(book.separatorText ? textRun(book.separatorText) : '', { style: 'SceneBreak', pageBreak })];
	}
	return [];
}

/** Submission layout: contact lines at the top left, the approximate length at the top right, then title and author. */
function titlePageXml(book: CompiledBook, layout: PageLayout, pageBreak: boolean): string[] {
	const out: string[] = [];
	const width = Math.round(PAGE[layout.size][0] - 2 * layout.margin * TWIPS_PER_INCH);
	const contact = book.contact.length ? book.contact : [book.author].filter(Boolean);
	const lines = Math.max(contact.length, book.wordCount ? 1 : 0);
	for (let index = 0; index < lines; index++) {
		const right = index === 0 && book.wordCount ? `<w:r><w:tab/></w:r>${textRun(book.wordCount)}` : '';
		// CT_PPr order: pStyle, pageBreakBefore, tabs.
		out.push(`<w:p><w:pPr><w:pStyle w:val="TitleContact"/>${index === 0 && pageBreak ? '<w:pageBreakBefore/>' : ''}<w:tabs><w:tab w:val="right" w:pos="${width}"/></w:tabs></w:pPr>`
			+ `${contact[index] ? textRun(contact[index]!) : ''}${right}</w:p>`);
	}
	out.push(paragraph(textRun(book.title), { style: 'Title', pageBreak: pageBreak && lines === 0 }));
	if (book.author) out.push(paragraph(textRun(book.author), { style: 'Subtitle' }));
	return out;
}

function stylesXml(options: CompileOptions, language: string): string {
	const layout = options.layout, size = Math.round(layout.fontSize * 2), font = escapeXml(layout.font);
	const line = Math.round(240 * layout.lineSpacing), after = Math.round(layout.paragraphSpacing * 20), indent = Math.round(layout.indent * TWIPS_PER_INCH);
	const jc = layout.align === 'justify' ? 'both' : 'left';
	const style = (id: string, name: string, body: string, type = 'paragraph', extra = '') =>
		`<w:style w:type="${type}" w:styleId="${id}"${extra}><w:name w:val="${name}"/>${body}</w:style>`;
	const heading = (level: number, sizeFactor: number, center: boolean) => style(`Heading${level}`, `heading ${level}`,
		`<w:basedOn w:val="Normal"/><w:next w:val="FirstParagraph"/><w:uiPriority w:val="9"/><w:qFormat/><w:pPr><w:keepNext/><w:keepLines/><w:spacing w:before="${level <= 2 ? 480 : 240}" w:after="240"/><w:ind w:firstLine="0"/>${center ? '<w:jc w:val="center"/>' : '<w:jc w:val="left"/>'}<w:outlineLvl w:val="${level - 1}"/></w:pPr><w:rPr>${level >= 3 ? '<w:b/>' : ''}<w:sz w:val="${Math.round(size * sizeFactor)}"/><w:szCs w:val="${Math.round(size * sizeFactor)}"/></w:rPr>`);
	return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles ${NS}>
<w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="${font}" w:hAnsi="${font}" w:eastAsia="${font}" w:cs="${font}"/><w:sz w:val="${size}"/><w:szCs w:val="${size}"/><w:lang w:val="${escapeXml(language)}"/></w:rPr></w:rPrDefault>`
	+ `<w:pPrDefault><w:pPr><w:widowControl/><w:spacing w:after="${after}" w:line="${line}" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults>
${style('Normal', 'Normal', `<w:qFormat/><w:pPr><w:ind w:firstLine="${indent}"/><w:jc w:val="${jc}"/></w:pPr>`, 'paragraph', ' w:default="1"')}
${style('FirstParagraph', 'First Paragraph', '<w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:firstLine="0"/></w:pPr>')}
${heading(1, 1.6, true)}
${heading(2, 1.4, true)}
${heading(3, 1, false)}
${heading(4, 1, false)}
${heading(5, 1, false)}
${heading(6, 1, false)}
${style('Title', 'Title', `<w:basedOn w:val="Normal"/><w:next w:val="Subtitle"/><w:qFormat/><w:pPr><w:spacing w:before="3600" w:after="240"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr><w:rPr><w:sz w:val="${size * 2}"/><w:szCs w:val="${size * 2}"/></w:rPr>`)}
${style('Subtitle', 'Subtitle', '<w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>')}
${style('TitleContact', 'Title Contact', '<w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="left"/></w:pPr>')}
${style('SceneBreak', 'Scene Break', '<w:basedOn w:val="Normal"/><w:next w:val="FirstParagraph"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="240" w:after="240"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>')}
${style('BlockText', 'Block Text', '<w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:left="720" w:right="720" w:firstLine="0"/></w:pPr>')}
${style('ListParagraph', 'List Paragraph', '<w:basedOn w:val="Normal"/><w:qFormat/><w:pPr><w:ind w:firstLine="0"/><w:jc w:val="left"/></w:pPr>')}
${style('SourceCode', 'Source Code', '<w:basedOn w:val="Normal"/><w:pPr><w:spacing w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="left"/></w:pPr><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/><w:sz w:val="' + Math.round(size * 0.85) + '"/></w:rPr>')}
${style('Figure', 'Figure', '<w:basedOn w:val="Normal"/><w:pPr><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>')}
${style('Header', 'header', '<w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/></w:pPr>')}
${style('Footer', 'footer', '<w:basedOn w:val="Normal"/><w:pPr><w:spacing w:after="0" w:line="240" w:lineRule="auto"/><w:ind w:firstLine="0"/><w:jc w:val="center"/></w:pPr>')}
${style('Hyperlink', 'Hyperlink', '<w:rPr><w:color w:val="0563C1"/><w:u w:val="single"/></w:rPr>', 'character')}
${style('VerbatimChar', 'Verbatim Char', '<w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas" w:cs="Consolas"/></w:rPr>', 'character')}
</w:styles>
`;
}

const PAGE_FIELD = '<w:r><w:fldChar w:fldCharType="begin"/></w:r><w:r><w:instrText xml:space="preserve"> PAGE </w:instrText></w:r><w:r><w:fldChar w:fldCharType="separate"/></w:r><w:r><w:t>1</w:t></w:r><w:r><w:fldChar w:fldCharType="end"/></w:r>';

export function docxPackage(book: CompiledBook, options: CompileOptions): Uint8Array {
	const layout = options.layout;
	const builder = new DocxBuilder(options);
	builder.rel('styles', 'styles.xml');
	builder.rel('settings', 'settings.xml');
	const body: string[] = [];
	if (book.cover) body.push(paragraph(builder.runs([{ t: 'image', asset: book.cover, alt: 'Cover' }]), { style: 'Figure' }));
	if (book.titlePage) body.push(...titlePageXml(book, layout, body.length > 0));
	const state: FlowState = { first: true, pageBreak: false, started: false };
	for (const section of book.front) {
		state.first = true; state.pageBreak = body.length > 0;
		body.push(...blocksXml(builder, section.blocks, book.separatorText, state));
	}
	// The manuscript starts on its own page after any cover, title page or front matter.
	state.first = true; state.pageBreak = body.length > 0; state.started = false;
	for (const item of book.body) body.push(...bodyItemXml(builder, item, book, layout, state));
	for (const section of book.back) {
		state.first = true; state.pageBreak = true;
		body.push(...blocksXml(builder, section.blocks, book.separatorText, state));
	}

	const [width, height] = PAGE[layout.size];
	const margin = Math.round(layout.margin * TWIPS_PER_INCH);
	const references: string[] = [];
	const parts: { name: string; data: string }[] = [];
	if (layout.runningHeader) {
		const id = builder.rel('header', 'header1.xml');
		references.push(`<w:headerReference w:type="default" r:id="${id}"/>`);
		parts.push({ name: 'word/header1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:hdr ${NS}><w:p><w:pPr><w:pStyle w:val="Header"/><w:jc w:val="right"/></w:pPr><w:r><w:t xml:space="preserve">${text(runningHeaderText(book))}</w:t></w:r>${PAGE_FIELD}</w:p></w:hdr>` });
	} else if (layout.pageNumbers) {
		const id = builder.rel('footer', 'footer1.xml');
		references.push(`<w:footerReference w:type="default" r:id="${id}"/>`);
		parts.push({ name: 'word/footer1.xml', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:ftr ${NS}><w:p><w:pPr><w:pStyle w:val="Footer"/></w:pPr>${PAGE_FIELD}</w:p></w:ftr>` });
	}
	// The title page carries no header or page number.
	const titlePg = book.titlePage && references.length ? '<w:titlePg/>' : '';
	const sectPr = `<w:sectPr>${references.join('')}<w:pgSz w:w="${width}" w:h="${height}"/><w:pgMar w:top="${margin}" w:right="${margin}" w:bottom="${margin}" w:left="${margin}" w:header="720" w:footer="720" w:gutter="0"/><w:cols w:space="720"/>${titlePg}</w:sectPr>`;
	const document = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document ${NS} ${DRAWING_NS}><w:body>
${body.join('\n')}
${sectPr}</w:body></w:document>
`;
	const settings = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<w:settings ${NS}><w:defaultTabStop w:val="720"/><w:characterSpacingControl w:val="doNotCompress"/><w:compat><w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="15"/></w:compat></w:settings>`;
	const mediaTypes = new Set([...builder.media.values()].map(media => media.asset.type));
	const contentTypes = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
<Default Extension="xml" ContentType="application/xml"/>
${mediaTypes.has('png') ? '<Default Extension="png" ContentType="image/png"/>\n' : ''}${mediaTypes.has('jpeg') ? '<Default Extension="jpeg" ContentType="image/jpeg"/>\n' : ''}<Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
<Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
<Override PartName="/word/settings.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.settings+xml"/>
${parts.some(part => part.name.includes('header')) ? '<Override PartName="/word/header1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.header+xml"/>\n' : ''}${parts.some(part => part.name.includes('footer')) ? '<Override PartName="/word/footer1.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.footer+xml"/>\n' : ''}<Override PartName="/docProps/core.xml" ContentType="application/vnd.openxmlformats-package.core-properties+xml"/>
</Types>
`;
	const core = `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:dcterms="http://purl.org/dc/terms/" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">
<dc:title>${escapeXml(book.title)}</dc:title>${book.author ? `<dc:creator>${escapeXml(book.author)}</dc:creator>` : ''}<dc:language>${escapeXml(book.language)}</dc:language>
</cp:coreProperties>
`;
	return zip([
		{ name: '[Content_Types].xml', data: contentTypes },
		{ name: '_rels/.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/package/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>` },
		{ name: 'docProps/core.xml', data: core },
		{ name: 'word/document.xml', data: document },
		{ name: 'word/styles.xml', data: stylesXml(options, epubLanguage(book.language)) },
		{ name: 'word/settings.xml', data: settings },
		...parts,
		{ name: 'word/_rels/document.xml.rels', data: `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${builder.relationships.join('')}</Relationships>` },
		...[...builder.media.values()].map(media => ({ name: `word/${media.file}`, data: media.asset.data, store: true })),
	]);
}
