/**
 * One raw-HTML scanner (CommonMark tag forms) shared by the visible-text projection, manuscript HTML
 * rendering and automatic-link eligibility. It classifies source; it never renders, sanitizes or edits.
 */
export type HtmlTokenKind = 'tag' | 'comment' | 'raw' | 'entity';
export interface HtmlToken {
	from: number; to: number; kind: HtmlTokenKind;
	/** Lower-case element name of a tag. */
	name?: string; closing?: boolean; selfClosing?: boolean;
	/** Decoded text of a known character reference. */
	value?: string;
}

const ATTRIBUTE = `\\s+[A-Za-z_:][A-Za-z0-9_.:-]*(?:\\s*=\\s*(?:[^\\s"'=<>\`]+|'[^']*'|"[^"]*"))?`;
const OPEN_TAG = new RegExp(`<([A-Za-z][A-Za-z0-9-]*)(?:${ATTRIBUTE})*\\s*(\\/?)>`, 'y');
const CLOSE_TAG = /<\/([A-Za-z][A-Za-z0-9-]*)\s*>/y;
const OTHER = /<!--[\s\S]*?(?:-->|$)|<\?[\s\S]*?(?:\?>|$)|<!\[CDATA\[[\s\S]*?(?:\]\]>|$)|<![A-Za-z][^>]*(?:>|$)/y;
const ENTITY = /&(?:#([0-9]{1,7})|#[xX]([0-9a-fA-F]{1,6})|([A-Za-z][A-Za-z0-9]{1,31}));/y;

/** Elements whose contents never display as text. */
const RAW_TEXT = new Set(['script', 'style', 'template', 'title']);
const VOID = new Set(['area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input', 'link', 'meta', 'source', 'track', 'wbr']);
/** Tags that separate the displayed text on either side (block boxes and line breaks). */
const BOUNDARY = new Set(['address', 'article', 'aside', 'blockquote', 'br', 'caption', 'center', 'dd', 'details', 'dialog',
	'dir', 'div', 'dl', 'dt', 'fieldset', 'figcaption', 'figure', 'footer', 'form', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6',
	'header', 'hr', 'li', 'main', 'menu', 'nav', 'ol', 'p', 'pre', 'section', 'summary', 'table', 'tbody', 'td', 'tfoot',
	'th', 'thead', 'tr', 'ul']);
/** Common named references; unknown names stay literal source text, as before. */
const NAMED: Readonly<Record<string, string>> = {
	amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ensp: ' ', emsp: ' ', thinsp: ' ',
	mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', sbquo: '‚', ldquo: '“', rdquo: '”', bdquo: '„',
	laquo: '«', raquo: '»', lsaquo: '‹', rsaquo: '›', copy: '©', reg: '®', trade: '™', middot: '·', bull: '•',
	deg: '°', sect: '§', para: '¶', dagger: '†', Dagger: '‡', prime: '′', Prime: '″', times: '×', divide: '÷',
	shy: '', zwj: '', zwnj: '', iexcl: '¡', iquest: '¿',
};

export function isVoidElement(name: string): boolean { return VOID.has(name); }
export function isBoundaryElement(name: string): boolean { return BOUNDARY.has(name); }

/** Decode a complete character reference; `undefined` leaves an unknown name as literal text. */
export function decodeEntity(reference: string): string | undefined {
	ENTITY.lastIndex = 0;
	const match = ENTITY.exec(reference);
	if (!match || match[0].length !== reference.length) return undefined;
	if (match[3] !== undefined) return Object.prototype.hasOwnProperty.call(NAMED, match[3]) ? NAMED[match[3]] : undefined;
	const code = match[1] !== undefined ? Number.parseInt(match[1], 10) : Number.parseInt(match[2]!, 16);
	return code === 0 || code > 0x10ffff || (code >= 0xd800 && code <= 0xdfff) ? '�' : String.fromCodePoint(code);
}

/** Classify one complete open/close tag. */
export function htmlTag(source: string): { name: string; closing: boolean; selfClosing: boolean } | null {
	OPEN_TAG.lastIndex = 0;
	const open = OPEN_TAG.exec(source);
	if (open && open[0].length === source.length) return { name: open[1]!.toLowerCase(), closing: false, selfClosing: open[2] === '/' };
	CLOSE_TAG.lastIndex = 0;
	const close = CLOSE_TAG.exec(source);
	return close && close[0].length === source.length ? { name: close[1]!.toLowerCase(), closing: true, selfClosing: false } : null;
}

/** Non-text tokens of an HTML block's source; everything between them is displayed text. */
export function scanHtml(source: string, offset = 0): HtmlToken[] {
	const tokens: HtmlToken[] = [];
	for (let index = 0; index < source.length;) {
		const character = source[index];
		if (character === '<') {
			OTHER.lastIndex = index;
			const other = OTHER.exec(source);
			if (other) {
				tokens.push({ from: offset + index, to: offset + index + other[0].length, kind: 'comment' });
				index += other[0].length; continue;
			}
			OPEN_TAG.lastIndex = index;
			const open = OPEN_TAG.exec(source);
			if (open) {
				const name = open[1]!.toLowerCase(), end = index + open[0].length;
				tokens.push({ from: offset + index, to: offset + end, kind: 'tag', name, closing: false, selfClosing: open[2] === '/' });
				index = end;
				if (RAW_TEXT.has(name) && open[2] !== '/') {
					const closing = new RegExp(`</${name}\\s*>`, 'iug');
					closing.lastIndex = end;
					const close = closing.exec(source);
					const contentEnd = close ? close.index : source.length;
					if (contentEnd > end) tokens.push({ from: offset + end, to: offset + contentEnd, kind: 'raw' });
					if (close) tokens.push({ from: offset + close.index, to: offset + close.index + close[0].length, kind: 'tag', name, closing: true, selfClosing: false });
					index = close ? close.index + close[0].length : source.length;
				}
				continue;
			}
			CLOSE_TAG.lastIndex = index;
			const close = CLOSE_TAG.exec(source);
			if (close) {
				tokens.push({ from: offset + index, to: offset + index + close[0].length, kind: 'tag', name: close[1]!.toLowerCase(), closing: true, selfClosing: false });
				index += close[0].length; continue;
			}
		} else if (character === '&') {
			ENTITY.lastIndex = index;
			const entity = ENTITY.exec(source);
			const value = entity ? decodeEntity(entity[0]) : undefined;
			if (entity && value !== undefined) {
				tokens.push({ from: offset + index, to: offset + index + entity[0].length, kind: 'entity', value });
				index += entity[0].length; continue;
			}
		}
		index++;
	}
	return tokens;
}
