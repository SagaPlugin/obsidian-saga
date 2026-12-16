import { equalSyntaxSpans as equalSyntax, markdownSyntaxSpans as syntax, type BodySyntax } from '../../shared/markdown-syntax-spans';

type Split = { kind: 'middle'; prefix: string; suffix: string } | { kind: 'start' | 'end' };

export function planBodySplit(body: string, at: number, chapter: boolean): Split {
	if (!Number.isSafeInteger(at) || at < 0 || at > body.length) throw new Error('The split position is outside this scene.');
	if (at && at < body.length && ((body.charCodeAt(at - 1) & 0xfc00) === 0xd800 && (body.charCodeAt(at) & 0xfc00) === 0xdc00
		|| body[at - 1] === '\r' && body[at] === '\n')) throw new Error('Choose a position between complete characters or line endings.');
	// Line breaks and blank lines at the boundary separate paragraphs: they stay at the end of the first part, so
	// the new scene begins with its prose (owner decision 2026-12-05). No byte is dropped; the next line's
	// indentation stays with it. A caret at the end of the last paragraph therefore reaches the end of the body.
	if (at > 0) at += /^(?:[ \t]*(?:\r\n|\n|\r))+/u.exec(body.slice(at))?.[0].length ?? 0;
	if (chapter && (at === 0 || !body.trim() && at === body.length)) return { kind: 'start' };
	if (chapter && at === body.length) return { kind: 'end' };
	const prefix = body.slice(0, at), suffix = body.slice(at);
	if (!prefix.trim() || !suffix.trim()) throw new Error('Choose a boundary that leaves prose in both scenes.');
	if (!equalSyntax(syntax(body, 0), [...syntax(prefix, 0), ...syntax(suffix, at)]))
		throw new Error('The split would change Markdown structure. Choose a position outside the markup.');
	return { kind: 'middle', prefix, suffix };
}

/** Exact slices for comment/offset transfer. Empty scenes still receive an insertion position. */
export function planBodyJoin(bodies: readonly string[]): { body: string; starts: number[] } {
	const starts: number[] = [], expected: BodySyntax[] = [];
	const definitions = new Map<string, number>();
	let body = '', hasContent = false, previousEol = '', trailing = '';
	for (const [index, part] of bodies.entries()) {
		const nonempty = !!part.trim();
		if (hasContent && nonempty) {
			const leading = /^\s*/u.exec(part)![0];
			const boundary = trailing + leading;
			const breaks = boundary.match(/\r\n|\n|\r/gu)?.length ?? 0;
			const eol = trailing.match(/\r\n|\n|\r/u)?.[0] ?? leading.match(/\r\n|\n|\r/u)?.[0]
				?? (previousEol || part.match(/\r\n|\n|\r/u)?.[0] || '\n');
			body += eol.repeat(Math.max(0, 2 - breaks));
		}
		const start = body.length;
		starts.push(start);
		for (const span of syntax(part, start)) {
			let name: string | undefined;
			if (/^(?:ATXHeading|SetextHeading)/u.test(span.kind)) {
				name = 'heading ' + part.slice(span.from - start, span.to - start).replace(/^#{1,6}\s*|\s*#+$|\r?\n[-=]+$/gu, '').trim().toLowerCase();
			} else if (span.kind === 'block-id') name = 'block ' + span.value;
			else if (span.kind === 'LinkReference') name = 'definition ' + part.slice(span.from - start, span.to - start).split(']:')[0]!.trim().replace(/\s+/gu, ' ').toLowerCase();
			if (name !== undefined) {
				if (definitions.has(name) && definitions.get(name) !== index) throw new Error(`The merge would duplicate ${name}.`);
				definitions.set(name, index);
			}
			expected.push(span);
		}
		body += part;
		if (nonempty) hasContent = true;
		previousEol ||= part.match(/\r\n|\n|\r/u)?.[0] ?? '';
		trailing = nonempty ? part.slice(part.trimEnd().length) : trailing + part;
	}
	if (!equalSyntax(expected, syntax(body, 0))) throw new Error('Joining these scenes would change their Markdown structure.');
	return { body, starts };
}
