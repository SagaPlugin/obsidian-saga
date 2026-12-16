import { renderRtf, type RtfCommentAnchor, type RtfField, type RtfPart } from './scrivener-markdown';

interface State {
	bold: boolean;
	italic: boolean;
	hidden: boolean;
	/** The `\highlight` and character-background colours apply together; either one highlights. */
	highlight: boolean;
	background: boolean;
	uc: number;
	page: number;
	font: number;
	mode: 'body' | 'skip' | 'fonts' | 'colours' | 'instruction';
	star: boolean;
	field?: RtfField;
}
const headers = new Set('expandedcolortbl stylesheet info generator listtable listoverridetable rsidtbl latentstyles xmlnstbl'.split(' '));
const omitted = new Set('pict shppict nonshppict object footnote annotation atnid atnauthor atnref header footer headerl headerr footerl footerr shp shpinst shprslt nonshppict NeXTGraphic listtext pntext'.split(' '));
const layout = new Set('rtf ansi deff deflang deflangfe pard ltrch ltrpar rtlch rtlpar loch hich dbch af fs cf fprq lang langfe langnp fi li ri lin rin tx sa sb sl slmult paperw paperh margl margr margt margb viewkind viewscale widctlpar widowctrl hyphauto ql qr qc qj nowidctlpar fet defplain deflangnp itap sectd deftab expnd expndtw kerning charscalex noproof nosupersub ulnone aenddoc fet ftnbj ftnnar aftnnar saftnnar sftnnar pgnrestart pgnstarts titlepg tqr nouicompat'.split(' '));
/** Plain names for what a writer would miss. Anything else is named generically; switching a format off loses nothing. */
const lost: Record<string, string> = { ul: 'Underline', uld: 'Underline', uldb: 'Underline', ulw: 'Underline', strike: 'Strikethrough', striked: 'Strikethrough',
	super: 'Superscript', sub: 'Subscript', up: 'Superscript', dn: 'Subscript', caps: 'Capitals formatting', scaps: 'Small capitals', outl: 'Outline text', shad: 'Shadow text' };
const destinations: Record<string, string> = { pict: 'An image', shppict: 'An image', nonshppict: 'An image', shp: 'A drawing or shape',
	shpinst: 'A drawing or shape', shprslt: 'A drawing or shape', NeXTGraphic: 'An image', object: 'An embedded object', footnote: 'A footnote',
	annotation: 'An inline annotation', atnid: 'An inline annotation', atnauthor: 'An inline annotation', atnref: 'An inline annotation',
	header: 'A page header', headerl: 'A page header', headerr: 'A page header', footer: 'A page footer', footerl: 'A page footer',
	footerr: 'A page footer', listtext: 'List numbering or bullets', pntext: 'List numbering or bullets' };
const chars = new Map(Object.entries({ tab: '\t', emdash: '—', endash: '–', bullet: '•', lquote: '‘', rquote: '’', ldblquote: '“', rdblquote: '”', emspace: '\u2003', enspace: '\u2002', qmspace: '\u2005' }));
/** Scrivener stores a style's span as text markers around it, next to the formatting it already writes inline. */
const styleMarker = /<!?\$Scr_(?:Cs|Ps)::\d{1,6}>/gu;
const fontPages = new Map([[0, 0], [1, 0], [161, 1253], [162, 1254], [163, 1258], [177, 1255], [178, 1256], [186, 1257], [204, 1251], [222, 874], [238, 1250]]);
const byteTables = new Map<number, string>();
function byteTable(page: number): string {
	const cached = byteTables.get(page);
	if (cached) return cached;
	if (!(page >= 1250 && page <= 1258) && page !== 874 && page !== 10000) throw new Error('Unsupported RTF code page ' + page);
	const decoder = new TextDecoder(page === 10000 ? 'macintosh' : 'windows-' + page);
	const table = Array.from({ length: 256 }, (_, byte) => decoder.decode(Uint8Array.of(byte))).join('');
	byteTables.set(page, table);
	return table;
}

/** Group-scoped RTF1 reader for manuscript prose. Read byte offsets literally, including binary payload lengths. */
function parseRtf(bytes: Uint8Array): { parts: RtfPart[]; warnings: Set<string> } {
	if (bytes.length > 8 * 1024 * 1024) throw new Error('RTF exceeds 8 MiB.');
	const source = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.length).toString('latin1');
	if (!/^\{\\rtf1(?=[\\{\s}])/u.test(source)) throw new Error('Expected an RTF1 document.');
	const stack: State[] = [], parts: RtfPart[] = [], warnings = new Set<string>(), fonts = new Map<number, number>();
	let state: State = { bold: false, italic: false, hidden: false, highlight: false, background: false, uc: 1, page: 1252, font: 0, mode: 'body', star: false };
	let fallback = 0, defaultFont = 0, closed = false;
	// One entry per colour index: whether it shows as a highlight. The automatic colour and white paper do not.
	const colours: boolean[] = [];
	let colour: { red?: number; green?: number; blue?: number } = {};
	const warn = (message: string) => { if (warnings.size >= 128 && !warnings.has(message)) throw new Error('Too many unsupported RTF features.'); warnings.add(message); };
	function append(text: string) {
		if (!text || state.mode === 'skip' || state.mode === 'fonts' || state.mode === 'colours' || state.hidden) return;
		if (state.mode === 'instruction') {
			if (!state.field || state.field.instruction.length + text.length > 8192) throw new Error('Invalid RTF field instruction.');
			state.field.instruction += text;
			return;
		}
		if (state.field) state.field.hasLabel = true;
		const last = parts[parts.length - 1];
		const highlighted = state.highlight || state.background;
		if (typeof last === 'object' && last.bold === state.bold && last.italic === state.italic && last.highlighted === highlighted && last.field === state.field) last.text += text;
		else parts.push({ text, bold: state.bold, italic: state.italic, highlighted, field: state.field });
	}
	function endColours(text: string) {
		for (const character of text) if (character === ';') {
			if (colours.length >= 4096) throw new Error('Too many RTF colours.');
			const { red, green, blue } = colour, automatic = red === undefined && green === undefined && blue === undefined;
			colours.push(!automatic && !(red === 255 && green === 255 && blue === 255));
			colour = {};
		}
	}
	function highlights(index: number | undefined): boolean {
		if (!index) return false;
		const shown = colours[index];
		if (shown === undefined) warn('Highlighting was not kept.');
		return shown === true;
	}
	function encoded(text: string) {
		const skip = Math.min(text.length, fallback);
		fallback -= skip;
		if (state.mode === 'colours') { endColours(text); return; }
		if (state.mode !== 'body' && state.mode !== 'instruction') return;
		const literal = text.slice(skip), page = fonts.get(state.font) || state.page;
		if (page === -2 && literal.trim()) throw new Error('Unsupported RTF symbol font.');
		append(literal.replace(/[\x80-\xff]/gu, ch => byteTable(page)[ch.charCodeAt(0)]!));
	}
	const token = /([a-zA-Z]+)(-?\d+)? ?|'([a-fA-F0-9]{2})|([^\r\n])|\r?\n/yu;
	const plain = /[^{}\\\r\n]+/yu;
	for (let i = 0; i < source.length;) {
		if (parts.length > 200_000) throw new Error('Too many RTF text runs.');
		const char = source[i++]!;
		if (closed) {
			if (/\S/u.test(char)) throw new Error('Unexpected data after the RTF document.');
			continue;
		}
		if (char === '{') {
			if (stack.length >= 128) throw new Error('RTF group nesting limit exceeded.');
			stack.push(state); state = { ...state, star: false }; fallback = 0;
		} else if (char === '}') {
			if (!stack.length) throw new Error('Unmatched RTF closing brace.');
			if (state.field && state.field !== stack[stack.length - 1]!.field && !state.field.hasLabel) warn('A field with no visible text was not imported.');
			state = stack.pop()!; closed = !stack.length; fallback = 0;
		} else if (char === '\r' || char === '\n') continue;
		else if (char !== '\\') {
			plain.lastIndex = i - 1;
			const raw = plain.exec(source)![0];
			encoded(raw); i = plain.lastIndex;
		} else {
			token.lastIndex = i;
			const control = token.exec(source);
			if (!control) throw new Error('Incomplete RTF control.');
			i = token.lastIndex;
			const [, word, parameter, hex, symbol] = control;
			const n = parameter === undefined ? undefined : Number(parameter);
			if (word === 'bin') {
				if (n === undefined || n < 0 || !Number.isSafeInteger(n) || n > source.length - i) throw new Error('Invalid RTF binary length.');
				i += n; warn('Embedded binary data (such as an image) was not imported.'); continue;
			}
			if (state.mode === 'skip') continue;
			if (hex) { encoded(String.fromCharCode(parseInt(hex, 16))); continue; }
			if (fallback) { fallback--; continue; }
			if (!word) {
				if (symbol === "'") throw new Error('Malformed RTF hexadecimal escape.');
				if (symbol === '*') state.star = true;
				else if (symbol && '{}\\'.includes(symbol)) append(symbol);
				else if (symbol === '~') append('\u00a0');
				else if (symbol === '-') append('\u00ad');
				else if (symbol === '_') append('\u2011');
				else if (!symbol && state.mode === 'body') parts.push('paragraph');
				else warn('Some formatting was not kept.');
				continue;
			}
			if (word === 'fonttbl') state.mode = 'fonts';
			else if (state.mode === 'fonts') {
				if (word === 'f' && n !== undefined) state.font = n;
				if (word === 'fcharset' && n !== undefined) fonts.set(state.font, fontPages.get(n) ?? -n);
				if (word === 'cpg' && n !== undefined) fonts.set(state.font, n);
			} else if (word === 'colortbl') state.mode = 'colours';
			else if (state.mode === 'colours') {
				if (word === 'red' || word === 'green' || word === 'blue') colour[word] = n;
			} else if (word === 'fldinst' && state.field) state.mode = 'instruction';
			else if (headers.has(word) || omitted.has(word) || state.star) {
				state.mode = 'skip';
				if (!headers.has(word)) warn((destinations[word] ?? 'Some embedded content') + ' was not imported.');
			} else if (word === 'field') state.field = { instruction: '', hasLabel: false };
			else if (word === 'fldrslt') state.mode = 'body';
			else if (word === 'b') state.bold = n !== 0;
			else if (word === 'i') state.italic = n !== 0;
			else if (word === 'v') { state.hidden = n !== 0; if (state.hidden) warn('Hidden text was not imported.'); }
			else if (word === 'highlight') state.highlight = highlights(n);
			else if (word === 'cb' || word === 'chcbpat') state.background = highlights(n);
			else if (word === 'plain') { state.bold = state.italic = state.hidden = state.highlight = state.background = false; state.font = defaultFont; }
			else if (word === 'f' && n !== undefined) state.font = n;
			else if (word === 'deff' && n !== undefined) defaultFont = state.font = n;
			else if (word === 'ansicpg' && n !== undefined) state.page = n;
			else if (word === 'mac') state.page = 10000;
			else if (word === 'pc' || word === 'pca') throw new Error('Unsupported DOS RTF encoding.');
			else if (word === 'uc') {
				if (n === undefined || n < 0 || n > 255) throw new Error('Invalid RTF Unicode fallback length.');
				state.uc = n;
			} else if (word === 'u') {
				if (n === undefined || n < -32768 || n > 65535) throw new Error('Invalid RTF Unicode escape.');
				append(String.fromCharCode(n & 0xffff)); fallback = state.uc;
			} else if (word === 'par' || word === 'line') {
				if (!state.hidden && state.mode === 'body') parts.push(word === 'par' ? 'paragraph' : 'line');
			} else if (chars.has(word)) append(chars.get(word)!);
			else if (!layout.has(word) && n !== 0) warn(lost[word] ? lost[word] + ' was not kept.' : 'Some formatting was not kept.');
			state.star = false;
		}
	}
	if (!closed) throw new Error('Unclosed RTF document.');
	return { parts: withoutStyleMarkers(parts), warnings };
}
/** Only the exact markers are removed. Placeholders such as `<$year>` are the writer's text and stay. */
function withoutStyleMarkers(parts: readonly RtfPart[]): RtfPart[] {
	const clean: RtfPart[] = [];
	for (const part of parts) {
		if (typeof part === 'string') { clean.push(part); continue; }
		const text = part.text.replace(styleMarker, '');
		if (!text) continue;
		const last = clean[clean.length - 1];
		// Runs a marker separated join again, or their emphasis would need tags.
		if (typeof last === 'object' && last.bold === part.bold && last.italic === part.italic && last.highlighted === part.highlighted && last.field === part.field) last.text += text;
		else clean.push({ ...part, text });
	}
	return clean;
}
function validText(text: string): string {
	for (const character of text) {
		const code = character.codePointAt(0)!;
		if ((code < 32 && code !== 9 && code !== 10) || code === 127 || (code >= 0xd800 && code <= 0xdfff)) {
			throw new Error('Invalid control character or unpaired Unicode surrogate in RTF text.');
		}
	}
	return text;
}

/** Scene Markdown, plain-language omissions, the body ranges of linked Scrivener comments and the highlighted passages. */
export function convertScrivenerRtf(bytes: Uint8Array): { markdown: string; warnings: string[]; anchors: RtfCommentAnchor[]; highlights: number } {
	if (!bytes.length) return { markdown: '', warnings: [], anchors: [], highlights: 0 };
	const { parts, warnings } = parseRtf(bytes);
	const { markdown, anchors, highlights } = renderRtf(parts, warnings);
	return { markdown: validText(markdown), warnings: [...warnings], anchors, highlights };
}
/** A comment body as plain text: each paragraph or line break becomes one newline. */
export function rtfPlainText(bytes: Uint8Array): string {
	const { parts } = parseRtf(bytes);
	return validText(parts.map(part => typeof part === 'string' ? '\n' : part.text).join('').replace(/[ \t]+$/gmu, '').trim());
}
