export interface RtfField { instruction: string; hasLabel: boolean; target?: string | null; comment?: string | null }
export interface RtfRun { text: string; bold: boolean; italic: boolean; highlighted: boolean; field?: RtfField }
export type RtfPart = RtfRun | 'paragraph' | 'line';
/** The Markdown range a Scrivener comment is anchored to, as offsets into the rendered body. */
export interface RtfCommentAnchor { id: string; from: number; to: number }
interface Passage { first: number; last: number; open: string; close: string }
/** One pair of emphasis delimiters or tags around the runs `first` to `last`; their outer whitespace stays outside. */
interface Span { first: number; last: number; open: string; close: string }
/** Obsidian reads one of these directly after `==` as the highlight's colour and hides it. */
const colourMarker = /^(?:🔴|🟥|🟠|🟧|🟡|🟨|🟢|🟩|🔵|🟦|🟣|🟪)/u;

/**
 * Escape only what Obsidian would read as syntax, since the writing surface shows every backslash. A lone `&`, `%`,
 * `=` or `~` is ordinary prose; an entity, `%%` comment, `==` highlight or `~~` strikethrough is not. List, rule and
 * heading markers are syntax only where a line starts.
 */
function literal(value: string, atLineStart: boolean): string {
	const text = value.replace(/[\\`*_[\]<>#^$|]/gu, '\\$&')
		.replace(/&(?=#?[\p{L}\p{N}]+;)/gu, '\\&')
		.replace(/%(?=%)|(?<=%)%|=(?==)|(?<==)=|~(?=~)|(?<=~)~/gu, '\\$&');
	if (!atLineStart) return text;
	return text.replace(/^([-+])(?=\s|\1|$)/u, '\\$1')
		.replace(/^(\d{1,9})([.)])(?=\s|$)/u, '$1\\$2')
		.replace(/^=$/u, '\\=');
}

function safeLink(instruction: string): string | null {
	const match = /^\s*HYPERLINK\s+(?:"([^"]+)"|([^\s"]+))\s*$/iu.exec(instruction);
	const target = match?.[1] ?? match?.[2];
	if (!target || !/^(?:https?:\/\/|mailto:)/iu.test(target) || /[\s<>"\\]/u.test(target)) return null;
	try { new URL(target); } catch { return null; }
	return target;
}
/** Scrivener 3 anchors a linked comment to the visible result of a `scrivcmt://<ID>` hyperlink field. */
function commentId(field: RtfField): string | null {
	if (field.comment === undefined) {
		field.comment = /^\s*HYPERLINK\s+"scrivcmt:\/\/([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})"\s*$/iu.exec(field.instruction)?.[1]?.toUpperCase() ?? null;
	}
	return field.comment;
}
function linkTarget(field: RtfField | undefined): string | null {
	if (!field || commentId(field)) return null;
	if (field.target === undefined) field.target = safeLink(field.instruction);
	return field.target;
}

/**
 * A highlighted passage is what one pair of delimiters can hold: one line, inside or outside one link, starting and
 * ending on visible text. Surrounding highlighted whitespace leaves the passage, as Obsidian cannot highlight it.
 */
function findPassages(source: readonly RtfPart[]): { parts: RtfPart[]; passages: Passage[] } {
	const parts: RtfPart[] = [], passages: Passage[] = [];
	for (let index = 0; index < source.length;) {
		const part = source[index]!;
		if (typeof part === 'string' || !part.highlighted) { parts.push(part); index++; continue; }
		const link = linkTarget(part.field) ? part.field : undefined, runs: RtfRun[] = [];
		while (index < source.length) {
			const run = source[index]!;
			if (typeof run === 'string' || !run.highlighted || (linkTarget(run.field) ? run.field : undefined) !== link) break;
			runs.push(run); index++;
		}
		let first = 0, last = runs.length - 1;
		while (first <= last && !runs[first]!.text.trim()) first++;
		while (last >= first && !runs[last]!.text.trim()) last--;
		if (first > last) { parts.push(...runs.map(run => ({ ...run, highlighted: false }))); continue; }
		for (const run of runs.slice(0, first)) parts.push({ ...run, highlighted: false });
		const passage: Passage = { first: 0, last: 0, open: '==', close: '==' };
		for (let at = first; at <= last; at++) {
			const run = runs[at]!;
			let text = run.text, after = '';
			if (at === first) {
				const inner = text.trimStart();
				if (inner !== text) parts.push({ ...run, highlighted: false, text: text.slice(0, text.length - inner.length) });
				text = inner;
				passage.first = parts.length;
			}
			if (at === last) {
				const inner = text.trimEnd();
				after = text.slice(inner.length); text = inner;
				passage.last = parts.length;
			}
			parts.push({ ...run, text });
			if (after) parts.push({ ...run, highlighted: false, text: after });
		}
		for (const run of runs.slice(last + 1)) parts.push({ ...run, highlighted: false });
		passages.push(passage);
	}
	return { parts, passages };
}

/*
 * Where asterisks work. Obsidian's reading view, Live Preview and Saga's stack use three parsers. The latter two follow
 * CommonMark's flanking rule, one UTF-16 unit at a time, but disagree on whether a symbol such as € is punctuation, so
 * a symbol counts only against a delimiter, never for it.
 */
const certainPunctuation = /^(?:[!-/:-@[-`{-~]|\p{P})$/u;
const punctuationOrSymbol = /^[\p{P}\p{S}]$/u;
/** `inner` is the character just inside a delimiter and `outer` the one just outside, empty at a line's end. */
function flanks(inner: string, outer: string): boolean {
	return !punctuationOrSymbol.test(inner) || !outer || /\s/u.test(outer) || certainPunctuation.test(outer);
}

/**
 * The emphasis of each maximal stretch of touching bold or italic runs on one line, inside or outside one link and
 * highlight. Asterisks are used wherever all three parsers read them alike; tags only where none would work, as for
 * `<strong>Hi!</strong>there`.
 */
function findEmphasis(parts: readonly RtfPart[], passageAt: ReadonlyMap<number, Passage>): Span[] {
	const run = (index: number) => parts[index] as RtfRun;
	const styled = (index: number) => {
		const part = parts[index];
		return typeof part === 'object' && (part.bold || part.italic);
	};
	// Link brackets and highlight delimiters separate runs, and are punctuation to the emphasis beside them.
	const together = (left: number, right: number) => {
		const a = parts[left], b = parts[right];
		if (typeof a !== 'object' || typeof b !== 'object' || passageAt.get(left) !== passageAt.get(right)) return false;
		return (linkTarget(a.field) ? a.field : undefined) === (linkTarget(b.field) ? b.field : undefined);
	};
	const before = (index: number) => {
		const text = run(index).text, previous = parts[index - 1];
		if (text.trimStart() !== text) return ' ';
		return typeof previous !== 'object' ? '' : together(index - 1, index) ? previous.text.slice(-1) : '=';
	};
	const after = (index: number) => {
		const text = run(index).text, next = parts[index + 1];
		if (text.trimEnd() !== text) return ' ';
		return typeof next !== 'object' ? '' : together(index, index + 1) ? next.text.slice(0, 1) : '=';
	};
	const works = ({ first, last, open }: Span) => {
		const start = run(first).text.trimStart().slice(0, 1), end = run(last).text.trimEnd().slice(-1);
		// The reading view refuses a closing single asterisk after an escaped one.
		return flanks(start, before(first)) && flanks(end, after(last)) && !(open !== '**' && end === '*');
	};
	/** Asterisks for a stretch that shares bold or italic, with the other style nested, or null where none work. */
	function markdown(words: readonly number[]): Span[] | null {
		const bold = words.every(index => run(index).bold), italic = words.every(index => run(index).italic);
		if (!bold && !italic) return null;
		const first = words[0]!, last = words[words.length - 1]!, mark = bold && italic ? '***' : bold ? '**' : '*';
		const spans: Span[] = [{ first, last, open: mark, close: mark }];
		if (bold !== italic) {
			const inner = bold ? '*' : '**';
			let from: number | null = null, to = first;
			for (const index of words) {
				if (bold ? run(index).italic : run(index).bold) { from ??= index; to = index; continue; }
				if (from !== null) spans.push({ first: from, last: to, open: inner, close: inner });
				from = null;
			}
			if (from !== null) spans.push({ first: from, last: to, open: inner, close: inner });
			// `***word** more*` is read differently by the three parsers; only bold may share an edge with what it holds.
			if (!bold && spans.slice(1).some(span => span.first === first || span.last === last)) return null;
		}
		return spans.every(works) ? spans : null;
	}
	function tags(words: readonly number[]): Span[] {
		const spans: Span[] = [];
		let previous: RtfRun | undefined;
		for (const index of words) {
			const { bold, italic } = run(index);
			if (previous?.bold === bold && previous.italic === italic) spans[spans.length - 1]!.last = index;
			else spans.push({ first: index, last: index, open: (bold ? '<strong>' : '') + (italic ? '<em>' : ''), close: (italic ? '</em>' : '') + (bold ? '</strong>' : '') });
			previous = run(index);
		}
		return spans;
	}

	const stretches: number[][] = [];
	for (let index = 0; index < parts.length; index++) {
		if (!styled(index)) continue;
		const words: number[] = [];
		let end = index;
		for (; end < parts.length && styled(end) && (end === index || together(end - 1, end)); end++) {
			if (run(end).text.trim()) words.push(end);
		}
		if (words.length) stretches.push(words);
		index = end - 1;
	}
	const spans: Span[] = [];
	for (const words of stretches) {
		// Live Preview shows Markdown inside an inline tag as source, so a `<mark>` passage holds only tags.
		if (passageAt.get(words[0]!)?.open === '<mark>') { spans.push(...tags(words)); continue; }
		let planned = markdown(words);
		if (!planned) {
			const mixed = words.some(index => run(index).bold !== run(words[0]!).bold || run(index).italic !== run(words[0]!).italic);
			const pieces: number[][] = [[words[0]!]];
			for (const [at, index] of words.slice(1).entries()) {
				const previous = words[at]!;
				// Only a change of style that has whitespace can be separated into its own pair.
				if (mixed && (index > previous + 1 || /\s$/u.test(run(previous).text) || /^\s/u.test(run(index).text))) pieces.push([index]);
				else pieces[pieces.length - 1]!.push(index);
			}
			planned = pieces.flatMap(piece => markdown(piece) ?? tags(piece));
		}
		const passage = passageAt.get(words[0]!);
		if (passage && planned.some(span => span.open.startsWith('<'))) {
			passage.open = '<mark>'; passage.close = '</mark>';
		}
		spans.push(...planned);
	}
	return spans;
}

/**
 * Each Scrivener paragraph is one line, as Saga's writing surface treats every line as an indented paragraph; only an
 * empty source paragraph leaves an empty row. End markers cannot cross a paragraph, hard break or link boundary.
 * Highlights use Saga's `==` syntax, or `<mark>` where that syntax would misread the passage.
 */
export function renderRtf(source: readonly RtfPart[], warnings: Set<string>): { markdown: string; anchors: RtfCommentAnchor[]; highlights: number } {
	const { parts, passages } = findPassages(source), passageAt = new Map<number, Passage>();
	for (const passage of passages) for (let at = passage.first; at <= passage.last; at++) passageAt.set(at, passage);
	for (const passage of passages) {
		const { first, last } = passage, before = parts[first - 1], after = parts[last + 1];
		const text = (parts.slice(first, last + 1) as RtfRun[]).map(run => run.text).join('');
		// Equals signs at an edge and a leading colour marker are misread.
		if (/^=|=$|==/u.test(text) || colourMarker.test(text)
			|| (typeof before === 'object' && before.text.endsWith('=')) || (typeof after === 'object' && after.text.startsWith('='))) {
			passage.open = '<mark>'; passage.close = '</mark>';
		}
	}
	let emphasis = findEmphasis(parts, passageAt);
	// Live Preview drops a highlight around raw tags, so tags turn their passage into `<mark>`, and that into all tags.
	if (passages.some(passage => passage.open === '<mark>')) emphasis = findEmphasis(parts, passageAt);
	const opening = new Map<number, Span[]>(), closing = new Map<number, Span[]>();
	for (const span of emphasis) {
		opening.set(span.first, [...opening.get(span.first) ?? [], span]);
		closing.set(span.last, [span, ...closing.get(span.last) ?? []]);
	}
	/** Whether a comment holds the whole of an emphasis span, whose delimiters then belong to its quote. */
	const commented = (span: Span, id: string) => {
		for (let at = span.first; at <= span.last; at++) {
			const field = (parts[at] as RtfRun).field;
			if (!field || commentId(field) !== id) return false;
		}
		return true;
	};

	const output: string[] = [], anchors = new Map<string, RtfCommentAnchor>();
	let length = 0, lineStart = true, paragraphStart = true, pendingIndent = '', link: RtfField | undefined;
	const write = (text: string) => { if (text) { output.push(text); length += text.length; } };
	function flushIndent() {
		if (!pendingIndent) return;
		// Typed spaces and tabs opening a paragraph are a visual first-line indent, which Saga supplies itself; kept, they
		// would also make a Markdown code block. After a deliberate line break they cannot, so they stay as written.
		write(paragraphStart ? pendingIndent.replace(/^[ \t]+/u, '') : pendingIndent);
		pendingIndent = '';
	}
	function closeLink() {
		const target = linkTarget(link);
		if (target) write('](<' + target.replace(/&/gu, '&amp;') + '>)');
		link = undefined;
	}
	for (const [index, part] of parts.entries()) {
		if (typeof part === 'string') {
			flushIndent();
			closeLink();
			// The final paragraph terminator closes the existing paragraph. Further terminators preserve empty paragraphs.
			if (part === 'line' || index < parts.length - 1) write(part === 'line' ? '\\\n' : '\n');
			lineStart = true; paragraphStart = part === 'paragraph';
			continue;
		}
		if (part.field !== link) {
			flushIndent();
			closeLink();
			link = part.field;
			if (link && !commentId(link)) {
				if (linkTarget(link)) write('[');
				else warnings.add(/scrivlnk:/iu.test(link.instruction) ? 'Link to another Scrivener document kept as plain text.' : 'Link kept as plain text.');
			}
		}
		const leading = /^\s*/u.exec(part.text)![0];
		if (lineStart) pendingIndent += leading;
		else write(leading);
		if (leading.length === part.text.length) continue;
		flushIndent();
		const passage = passageAt.get(index), opens = passage?.first === index;
		const starts = opening.get(index) ?? [], ends = closing.get(index) ?? [];
		let text = literal(part.text.slice(leading.length).trimEnd(), lineStart && !opens && !starts.length);
		lineStart = false;
		const tail = part.text.slice(leading.length), core = tail.trimEnd();
		const next = parts[index + 1];
		// A literal exclamation directly before a generated link must not create an image embed.
		if (core === tail && text.endsWith('!') && passage?.last !== index && !ends.length && typeof next === 'object' && next.field !== part.field && linkTarget(next.field)) {
			text = text.slice(0, -1) + '\\!';
		}
		if (opens) write(passage.open);
		const id = part.field && commentId(part.field);
		let from: number | null = null;
		for (const span of starts) {
			if (id && from === null && commented(span, id)) from = length;
			write(span.open);
		}
		from ??= length;
		write(text);
		let to = length;
		for (const span of ends) {
			write(span.close);
			if (id && commented(span, id)) to = length;
		}
		if (id) {
			const anchor = anchors.get(id);
			if (anchor) anchor.to = to;
			else anchors.set(id, { id, from, to });
		}
		if (passage?.last === index) write(passage.close);
		write(tail.slice(core.length));
	}
	flushIndent();
	closeLink();
	return { markdown: output.join(''), anchors: [...anchors.values()], highlights: passages.length };
}
