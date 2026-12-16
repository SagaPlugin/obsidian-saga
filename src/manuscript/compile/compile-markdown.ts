/**
 * Scene Markdown to the compile model. The body is parsed with `highlightMarkdownParser` (the GFM tree with Saga's
 * highlights); Obsidian- and Saga-specific syntax the tree does not model is handled outside code first: `%%`
 * comments and block IDs are removed, and wikilinks and embeds become single private-use placeholder characters
 * the grammar treats as text. HTML comments, including link-exclusion markers, are comment nodes and are dropped.
 *
 * Prose follows Saga's writing surface: each line is its own paragraph and blank lines also separate paragraphs.
 * Lists, quotes and fenced code keep Markdown semantics. An indented code block is treated as prose, since a
 * manuscript line indented by a tab or four spaces is almost always an indented paragraph.
 */
import type { SyntaxNode } from '@lezer/common';
import { highlightMarkdownParser } from '../../shared/markdown-highlight';
import { decodeEntity, htmlTag, isBoundaryElement, scanHtml } from '../../shared/html-source';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import type { Block, ImageAsset, Inline, InlineMark, ListItem } from './compile-model';

/** Image types a rich export embeds after conversion; others get the textual alternative. */
export const COMPILE_IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'svg']);

/** Headings in scene prose sit below the book's part (1), chapter (2) and scene-title (3) levels. */
export const PROSE_HEADING_OFFSET = 3;

export interface ParseContext {
	/** A display name for warnings (the scene title), never a vault path. */
	readonly source: string;
	/**
	 * A resolved image for a link target as written: an asset, null when it cannot be used, or undefined when it has
	 * not been resolved yet (it is then listed in `images` of the result and the caller parses again).
	 */
	readonly image: (target: string) => ImageAsset | null | undefined;
}

export interface ParsedScene {
	readonly blocks: Block[];
	readonly warnings: string[];
	/** Local image targets the context has not resolved yet. */
	readonly images: string[];
}

type Placeholder =
	| { kind: 'link'; text: string }
	| { kind: 'embed'; target: string; alt: string }
	| { kind: 'literal'; text: string };

const PLACEHOLDER_BASE = 0xe000, PLACEHOLDER_LIMIT = 0xf8ff;
const SAFE_HREF = /^(?:https?:\/\/|mailto:)/iu;
const FORMATTING: Readonly<Record<string, InlineMark>> = {
	em: 'em', i: 'em', cite: 'em', strong: 'strong', b: 'strong', u: 'u', ins: 'u', del: 'del', s: 'del', strike: 'del',
	mark: 'mark', sup: 'sup', sub: 'sub',
};
/** Tags dropped without comment: their text stays and nothing meaningful is lost. */
const TRANSPARENT = new Set(['span', 'font', 'small', 'big', 'abbr', 'q', 'kbd', 'samp', 'var', 'time', 'bdi', 'bdo', 'wbr',
	'p', 'div', 'center', 'section', 'article', 'header', 'footer', 'main', 'aside', 'br', 'hr', 'blockquote', 'pre', 'code',
	'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'li', 'ul', 'ol', 'dl', 'dt', 'dd', 'figure', 'figcaption', 'address', 'details', 'summary']);
/** Elements whose content never displays and is discarded with a warning. */
const ACTIVE = new Set(['script', 'style', 'template', 'iframe', 'object', 'embed', 'video', 'audio', 'canvas', 'svg', 'math', 'noscript', 'title']);

function lineDisplayName(target: string): string {
	const alias = target.indexOf('|');
	return alias < 0 ? target.trim() : target.slice(alias + 1).trim() || target.slice(0, alias).trim();
}

function extensionOf(target: string): string {
	const path = target.split('#')[0]!.split('|')[0]!.trim();
	const dot = path.lastIndexOf('.');
	return dot < 0 ? '' : path.slice(dot + 1).toLowerCase();
}

function overlaps(ranges: readonly { from: number; to: number }[], from: number, to: number): boolean {
	return ranges.some(range => from < range.to && to > range.from);
}

/**
 * Remove comments and block IDs outside code and turn wikilinks into placeholders. Only fenced and inline code
 * protect literal examples (an indented block is exported as prose). Locating them needs a parse, which a scene
 * without a backtick or tilde fence skips: most prose has neither.
 */
function prepare(body: string): { text: string; placeholders: Map<string, Placeholder> } {
	const code: { from: number; to: number }[] = [];
	if (body.includes('`') || body.includes('~~~')) highlightMarkdownParser.parse(body).iterate({ enter(node) {
		if (node.name === 'FencedCode' || node.name === 'InlineCode') { code.push({ from: node.from, to: node.to }); return false; }
		return undefined;
	} });
	// Search a copy with code blanked out, so literal examples inside code are never matched or consumed.
	let masked = body;
	for (const range of code) masked = masked.slice(0, range.from) + body.slice(range.from, range.to).replace(/[^\n]/gu, ' ') + masked.slice(range.to);
	const edits: { from: number; to: number; insert: string | Placeholder }[] = [];
	const add = (from: number, to: number, insert: string | Placeholder) => {
		if (!overlaps(code, from, to) && !overlaps(edits, from, to)) edits.push({ from, to, insert });
	};
	for (const match of masked.matchAll(/%%[\s\S]*?(?:%%|$)/gu)) {
		// Keep the comment's line structure, so a comment spanning paragraphs never joins them.
		const newlines = match[0].replace(/[^\n]/gu, '');
		const before = masked[match.index - 1], after = masked[match.index + match[0].length];
		const spaced = !newlines && (before === ' ' || before === '\t') && (after === ' ' || after === '\t');
		add(match.index - (spaced ? 1 : 0), match.index + match[0].length, newlines);
	}
	for (const match of masked.matchAll(/(!?)\[\[([^[\]\n]+?)\]\]/gu)) {
		const target = match[2]!;
		add(match.index, match.index + match[0].length, match[1]
			? { kind: 'embed', target: target.split('|')[0]!.trim(), alt: embedAlt(target) }
			: { kind: 'link', text: lineDisplayName(target) });
	}
	for (const match of masked.matchAll(/(^|[ \t])\^[A-Za-z\d-]+[ \t]*$/gmu)) add(match.index, match.index + match[0].length, '');
	for (const match of masked.matchAll(/[\u{e000}-\u{f8ff}]/gu)) add(match.index, match.index + 1, { kind: 'literal', text: match[0] });
	edits.sort((a, b) => a.from - b.from);
	const placeholders = new Map<string, Placeholder>();
	let text = '', position = 0;
	for (const edit of edits) {
		text += body.slice(position, edit.from);
		if (typeof edit.insert === 'string') text += edit.insert;
		else {
			if (PLACEHOLDER_BASE + placeholders.size > PLACEHOLDER_LIMIT) text += edit.insert.kind === 'link' ? edit.insert.text : edit.insert.kind === 'literal' ? edit.insert.text : '';
			else {
				const key = String.fromCharCode(PLACEHOLDER_BASE + placeholders.size);
				placeholders.set(key, edit.insert);
				text += key;
			}
		}
		position = edit.to;
	}
	return { text: text + body.slice(position), placeholders };
}

function embedAlt(target: string): string {
	const [path = '', ...rest] = target.split('|');
	const alias = rest.join('|').trim();
	if (alias && !/^\d+(?:x\d+)?$/u.test(alias)) return alias;
	const name = path.split('#')[0]!.trim().split('/').pop() ?? '';
	const dot = name.lastIndexOf('.');
	return dot > 0 ? name.slice(0, dot) : name;
}

type Frame = { kind: 'root'; children: Inline[] } | { kind: 'mark'; mark: InlineMark; children: Inline[] } | { kind: 'link'; href: string; children: Inline[] };

/** Builds nested inlines from open/close events, closing and reopening around misnested HTML and line splits. */
class InlineBuilder {
	readonly lines: Inline[][] = [];
	private stack: Frame[] = [{ kind: 'root', children: [] }];
	private suppressed = 0;
	constructor(private readonly splitLines: boolean) {}
	private get top(): Frame { return this.stack[this.stack.length - 1]!; }
	text(value: string): void {
		if (this.suppressed || !value) return;
		const last = this.top.children[this.top.children.length - 1];
		if (last?.t === 'text') this.top.children[this.top.children.length - 1] = { t: 'text', text: last.text + value };
		else this.top.children.push({ t: 'text', text: value });
	}
	atom(inline: Inline): void { if (!this.suppressed) this.top.children.push(inline); }
	suppress(delta: number): void { this.suppressed = Math.max(0, this.suppressed + delta); }
	open(mark: InlineMark): void { this.push({ kind: 'mark', mark, children: [] }); }
	openLink(href: string): void { this.push({ kind: 'link', href, children: [] }); }
	private push(frame: Frame): void {
		if (frame.kind === 'mark') this.top.children.push({ t: 'mark', mark: frame.mark, children: frame.children });
		else if (frame.kind === 'link') this.top.children.push({ t: 'link', href: frame.href, children: frame.children });
		this.stack.push(frame);
	}
	close(match: (frame: Frame) => boolean): void {
		let index = this.stack.length - 1;
		while (index > 0 && !match(this.stack[index]!)) index--;
		if (index <= 0) return;
		const reopened = this.stack.splice(index).slice(1);
		for (const frame of reopened) this.push({ ...frame, children: [] });
	}
	closeMark(mark: InlineMark): void { this.close(frame => frame.kind === 'mark' && frame.mark === mark); }
	closeLink(): void { this.close(frame => frame.kind === 'link'); }
	/** A line end: a new paragraph in prose, a line break elsewhere. */
	lineBreak(): void {
		if (this.suppressed) return;
		if (!this.splitLines) { this.atom({ t: 'break' }); return; }
		const open = this.stack.slice(1);
		this.lines.push(this.stack[0]!.children);
		this.stack = [{ kind: 'root', children: [] }];
		for (const frame of open) this.push({ ...frame, children: [] });
	}
	finish(): Inline[][] {
		this.lines.push(this.stack[0]!.children);
		this.stack = [{ kind: 'root', children: [] }];
		return this.lines.map(line => tidy(line)).filter(line => line.length > 0);
	}
}

function hasContent(inlines: readonly Inline[]): boolean {
	return inlines.some(inline => inline.t === 'image' || inline.t === 'code' && inline.text.length > 0
		|| inline.t === 'text' && inline.text.trim().length > 0 || (inline.t === 'mark' || inline.t === 'link') && hasContent(inline.children));
}

/** Merge adjacent text, drop empty formatting, trim the line ends and collapse breaks at either end. */
export function tidy(inlines: readonly Inline[]): Inline[] {
	const clean = (list: readonly Inline[]): Inline[] => {
		const out: Inline[] = [];
		for (const inline of list) {
			let next: Inline | null = inline;
			if (inline.t === 'mark' || inline.t === 'link') {
				const children = clean(inline.children);
				next = children.length ? { ...inline, children } : null;
			} else if (inline.t === 'text' && !inline.text) next = null;
			if (!next) continue;
			const last = out[out.length - 1];
			if (next.t === 'text' && last?.t === 'text') out[out.length - 1] = { t: 'text', text: last.text + next.text };
			else out.push(next);
		}
		// A line break inside a block owns the whitespace around it (continuation indentation, trailing spaces).
		for (let index = 0; index < out.length; index++) {
			const before = out[index - 1], after = out[index + 1];
			if (out[index]!.t !== 'break') continue;
			if (before?.t === 'text') out[index - 1] = { t: 'text', text: before.text.replace(/\s+$/u, '') };
			if (after?.t === 'text') out[index + 1] = { t: 'text', text: after.text.replace(/^\s+/u, '') };
		}
		return out.filter(inline => inline.t !== 'text' || inline.text);
	};
	const trimEdge = (list: readonly Inline[], start: boolean): Inline[] => {
		const copy = [...list];
		while (copy.length) {
			const index = start ? 0 : copy.length - 1, edge = copy[index]!;
			if (edge.t === 'text') {
				const text = start ? edge.text.replace(/^\s+/u, '') : edge.text.replace(/\s+$/u, '');
				if (text) { copy[index] = text === edge.text ? edge : { t: 'text', text }; break; }
			} else if (edge.t === 'mark' || edge.t === 'link') {
				const children = trimEdge(edge.children, start);
				if (children.length) { copy[index] = { ...edge, children }; break; }
			} else if (edge.t !== 'break') break;
			copy.splice(index, 1);
		}
		return copy;
	};
	const result = trimEdge(trimEdge(clean(inlines), true), false);
	return hasContent(result) ? result : [];
}

export class SceneParser {
	private warnings = new Set<string>();
	private images = new Set<string>();
	private text = '';
	private placeholders = new Map<string, Placeholder>();
	constructor(private readonly context: ParseContext) {}

	parse(content: string): ParsedScene {
		const body = splitFrontmatter(content).body.replace(/^\u{feff}/u, '').replace(/\r\n?/gu, '\n');
		const prepared = prepare(body);
		this.text = prepared.text;
		this.placeholders = prepared.placeholders;
		const tree = highlightMarkdownParser.parse(this.text);
		const blocks = this.blocks(tree.topNode, true);
		return { blocks, warnings: [...this.warnings], images: [...this.images] };
	}

	private warn(message: string): void { this.warnings.add(message); }
	private slice(from: number, to: number): string { return this.text.slice(from, to); }

	private blocks(parent: SyntaxNode, prose: boolean): Block[] {
		const out: Block[] = [];
		// Block syntax delimiters (QuoteMark, ListMark…) are never content.
		for (let node = parent.firstChild; node; node = node.nextSibling) if (!/Mark$/u.test(node.name)) this.block(node, prose, out);
		return out;
	}

	private block(node: SyntaxNode, prose: boolean, out: Block[]): void {
		const name = node.name;
		if (name === 'Paragraph') {
			for (const line of this.inline(node, node.from, node.to, prose)) out.push({ t: 'p', inlines: line });
		} else if (/^(?:ATX|Setext)Heading[1-6]$/u.test(name)) {
			const level = Number(name.slice(-1));
			const [inlines = []] = this.inline(node, node.from, node.to, false);
			if (inlines.length) out.push({ t: 'h', level: Math.min(6, level + PROSE_HEADING_OFFSET), inlines });
		} else if (name === 'Blockquote') {
			const blocks = this.blocks(node, true);
			if (blocks.length) out.push({ t: 'quote', blocks });
		} else if (name === 'BulletList' || name === 'OrderedList') {
			const items: ListItem[] = [];
			let start = 1;
			for (let item = node.firstChild; item; item = item.nextSibling) {
				if (item.name !== 'ListItem') continue;
				const mark = item.getChild('ListMark');
				if (name === 'OrderedList' && !items.length && mark) start = Number.parseInt(this.slice(mark.from, mark.to), 10) || 1;
				items.push(this.listItem(item));
			}
			if (items.length) out.push({ t: 'list', ordered: name === 'OrderedList', start, items });
		} else if (name === 'FencedCode') {
			const texts = node.getChildren('CodeText');
			out.push({ t: 'code', text: texts.map(text => this.slice(text.from, text.to)).join('') });
		} else if (name === 'CodeBlock') {
			for (const line of this.slice(node.from, node.to).split('\n')) {
				const inlines = this.plainLine(line.trim());
				if (inlines.length) out.push({ t: 'p', inlines });
			}
		} else if (name === 'HorizontalRule') {
			out.push({ t: 'hr' });
		} else if (name === 'HTMLBlock') {
			for (const line of this.html(this.slice(node.from, node.to), prose)) out.push({ t: 'p', inlines: line });
		} else if (name === 'Table') {
			this.warn('A table is exported as one line per row.');
			for (let row = node.firstChild; row; row = row.nextSibling) {
				if (row.name !== 'TableHeader' && row.name !== 'TableRow') continue;
				const cells = row.getChildren('TableCell').map(cell => this.inline(cell, cell.from, cell.to, false)[0] ?? []);
				const inlines: Inline[] = [];
				cells.forEach((cell, index) => { if (index) inlines.push({ t: 'text', text: ' | ' }); inlines.push(...cell); });
				const line = tidy(row.name === 'TableHeader' ? [{ t: 'mark', mark: 'strong', children: inlines }] : inlines);
				if (line.length) out.push({ t: 'p', inlines: line });
			}
		} else if (name === 'CommentBlock' || name === 'ProcessingInstructionBlock' || name === 'LinkReference') {
			// Hidden source: never exported.
		} else {
			// An unknown block keeps its visible words as prose.
			for (const line of this.inline(node, node.from, node.to, prose)) out.push({ t: 'p', inlines: line });
		}
	}

	private listItem(item: SyntaxNode): ListItem {
		let checked: boolean | null = null;
		const blocks: Block[] = [];
		for (let child = item.firstChild; child; child = child.nextSibling) {
			if (child.name === 'ListMark') continue;
			if (child.name === 'Task') {
				const marker = child.getChild('TaskMarker');
				if (marker) checked = /x/iu.test(this.slice(marker.from, marker.to));
				const [inlines = []] = this.inline(child, marker?.to ?? child.from, child.to, false);
				if (inlines.length) blocks.push({ t: 'p', inlines });
			} else if (child.name === 'Paragraph') {
				const [inlines = []] = this.inline(child, child.from, child.to, false);
				if (inlines.length) blocks.push({ t: 'p', inlines });
			} else this.block(child, false, blocks);
		}
		return { checked, blocks };
	}

	private plainLine(text: string): Inline[] {
		const builder = new InlineBuilder(false);
		this.textEvents(text, builder);
		return builder.finish()[0] ?? [];
	}

	/** Inline content of a node range; one entry per line when `splitLines`, otherwise one entry. */
	private inline(node: SyntaxNode, from: number, to: number, splitLines: boolean): Inline[][] {
		const builder = new InlineBuilder(splitLines);
		this.inlineChildren(node, from, to, builder);
		return builder.finish();
	}

	private inlineChildren(node: SyntaxNode, from: number, to: number, out: InlineBuilder): void {
		let position = from;
		for (let child = node.firstChild; child; child = child.nextSibling) {
			if (child.to <= from || child.from >= to) continue;
			if (child.from > position) this.textEvents(this.slice(position, child.from), out);
			this.inlineNode(child, out);
			position = Math.max(position, child.to);
		}
		if (position < to) this.textEvents(this.slice(position, to), out);
	}

	private inlineNode(node: SyntaxNode, out: InlineBuilder): void {
		const name = node.name;
		const marks: Readonly<Record<string, InlineMark>> = { Emphasis: 'em', StrongEmphasis: 'strong', Strikethrough: 'del', Highlight: 'mark' };
		const mark = marks[name];
		if (mark) {
			out.open(mark);
			this.inlineChildren(node, node.from, node.to, out);
			out.closeMark(mark);
		} else if (/Mark$/u.test(name) || name === 'TableDelimiter') {
			// Syntax delimiters (EmphasisMark, HeaderMark, QuoteMark, CodeMark, LinkMark…) are never text.
		} else if (name === 'InlineCode') {
			const marks = node.getChildren('CodeMark');
			const start = marks[0]?.to ?? node.from, end = marks.length > 1 ? marks[marks.length - 1]!.from : node.to;
			const code = this.slice(start, end).replace(/\n/gu, ' ');
			if (code) out.atom({ t: 'code', text: /^ .* $/u.test(code) && code.trim() ? code.slice(1, -1) : code });
		} else if (name === 'Link' || name === 'Image') {
			const linkMarks = node.getChildren('LinkMark');
			const labelFrom = linkMarks[0]?.to ?? node.from, labelTo = linkMarks[1]?.from ?? node.to;
			const url = node.getChild('URL');
			const destination = url ? this.slice(url.from, url.to).replace(/^<|>$/gu, '') : '';
			if (name === 'Image') {
				const alt = this.plainText(node, labelFrom, labelTo);
				this.image(destination, alt, out);
				return;
			}
			const safe = SAFE_HREF.test(destination);
			if (safe) out.openLink(destination);
			this.inlineChildren(node, labelFrom, labelTo, out);
			if (safe) out.closeLink();
		} else if (name === 'Autolink' || name === 'URL') {
			const url = node.name === 'URL' ? node : node.getChild('URL');
			const destination = url ? this.slice(url.from, url.to) : this.slice(node.from, node.to).replace(/^<|>$/gu, '');
			const href = /^www\./iu.test(destination) ? 'https://' + destination : destination;
			if (SAFE_HREF.test(href)) { out.openLink(href); out.text(destination); out.closeLink(); }
			else out.text(destination);
		} else if (name === 'HTMLTag') {
			this.htmlTag(this.slice(node.from, node.to), out);
		} else if (name === 'Comment' || name === 'ProcessingInstruction') {
			// HTML comments, including link-exclusion markers, are never exported; the protected wording stays.
		} else if (name === 'Escape') {
			out.text(this.slice(node.from + 1, node.to));
		} else if (name === 'Entity') {
			const source = this.slice(node.from, node.to);
			out.text(decodeEntity(source) ?? source);
		} else if (name === 'HardBreak') {
			out.lineBreak();
		} else if (node.firstChild) {
			this.inlineChildren(node, node.from, node.to, out);
		} else this.textEvents(this.slice(node.from, node.to), out);
	}

	private plainText(node: SyntaxNode, from: number, to: number): string {
		const builder = new InlineBuilder(false);
		this.inlineChildren(node, from, to, builder);
		const flatten = (list: readonly Inline[]): string => list.map(inline => inline.t === 'text' || inline.t === 'code' ? inline.text
			: inline.t === 'image' ? inline.alt : inline.t === 'break' ? ' ' : flatten(inline.children)).join('');
		return flatten(builder.finish()[0] ?? []).trim();
	}

	/** Text with its placeholders expanded; a newline ends a line. */
	private textEvents(text: string, out: InlineBuilder): void {
		let start = 0;
		for (let index = 0; index < text.length; index++) {
			const character = text[index]!;
			const placeholder = this.placeholders.get(character);
			if (character !== '\n' && !placeholder) continue;
			if (index > start) out.text(text.slice(start, index));
			start = index + 1;
			if (character === '\n') out.lineBreak();
			else if (placeholder!.kind === 'embed') {
				if (COMPILE_IMAGE_EXTENSIONS.has(extensionOf(placeholder!.target))) this.image(placeholder!.target, placeholder!.alt, out);
				else {
					this.warn(`The embedded note "${placeholder!.alt}" is not included; its name is shown instead.`);
					out.text(`[${placeholder!.alt}]`);
				}
			} else out.text(placeholder!.text);
		}
		if (start < text.length) out.text(text.slice(start));
	}

	private image(target: string, alt: string, out: InlineBuilder): void {
		const label = alt || target.split('/').pop() || 'image';
		const local = target && !/^[a-z][a-z\d+.-]*:/iu.test(target);
		if (local) {
			const asset = this.context.image(target);
			if (asset === undefined) this.images.add(target);
			if (asset) { out.atom({ t: 'image', asset, alt }); return; }
			if (asset === null) this.warn(`The image "${label}" could not be included; its description is shown instead.`);
		} else this.warn(`The remote image "${label}" is not downloaded; its description is shown instead.`);
		out.text(`[Image: ${label}]`);
	}

	private htmlTag(source: string, out: InlineBuilder): void {
		const tag = htmlTag(source);
		if (!tag) { out.text(source); return; }
		const mark = FORMATTING[tag.name];
		if (tag.name === 'br') out.lineBreak();
		else if (mark) { if (tag.closing) out.closeMark(mark); else if (!tag.selfClosing) out.open(mark); }
		else if (ACTIVE.has(tag.name)) {
			if (!tag.selfClosing) out.suppress(tag.closing ? -1 : 1);
			if (!tag.closing) this.warn(`Raw HTML <${tag.name}> content is not exported.`);
		} else if (tag.name === 'img') {
			const alt = /\salt\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/iu.exec(source);
			const text = alt?.[1] ?? alt?.[2] ?? alt?.[3] ?? '';
			this.warn('A raw HTML image is shown as its description.');
			out.text(`[Image${text ? ': ' + (decodeEntity(text) ?? text) : ''}]`);
		} else if (tag.name === 'a') {
			// Raw anchors keep their label only; their attributes never reach the output.
		} else if (!TRANSPARENT.has(tag.name) && !tag.closing) this.warn(`Raw HTML <${tag.name}> is exported as its text.`);
	}

	/** An HTML block's displayed text: block elements separate lines, whitespace collapses, active content is dropped. */
	private html(source: string, prose: boolean): Inline[][] {
		const out = new InlineBuilder(prose);
		let position = 0;
		const text = (value: string) => this.textEvents(value.replace(/\s+/gu, ' '), out);
		for (const token of scanHtml(source)) {
			if (token.from > position) text(source.slice(position, token.from));
			position = token.to;
			if (token.kind === 'entity') out.text(token.value ?? source.slice(token.from, token.to));
			else if (token.kind === 'tag' && token.name) {
				if (isBoundaryElement(token.name) && !ACTIVE.has(token.name)) {
					out.lineBreak();
					if (!TRANSPARENT.has(token.name) && !token.closing) this.warn(`Raw HTML <${token.name}> is exported as its text.`);
				} else this.htmlTag(source.slice(token.from, token.to), out);
			} else if (token.kind === 'raw') {
				// Script/style text.
			}
		}
		if (position < source.length) text(source.slice(position));
		return out.finish();
	}
}

export function parseScene(content: string, context: ParseContext): ParsedScene {
	return new SceneParser(context).parse(content);
}
