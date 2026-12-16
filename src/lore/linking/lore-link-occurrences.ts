import type { LinkOccurrence } from './lore-link-matcher';

export interface LinkRegion {
	from: number;
	to: number;
	occurrence?: LinkOccurrence;
	/** Source-relative visible label, independent of resolution (also present for external links). */
	display?: { from: number; to: number };
}

/** Link markup is atomic even inside permitted code/frontmatter regions. No Markdown region scanner. */
export function* existingLinkRegions(source: string, path: string): Generator<void, LinkRegion[]> {
	const regions: LinkRegion[] = [];
	const references = new Map<string, string>();
	const referenceKey = (value: string) => value.trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
	const definitions = /^ {0,3}\[([^\]\n]+)\]:\s*(<[^>\n]+>|\S+).*$/gmu;
	let definition: RegExpExecArray | null;
	while ((definition = definitions.exec(source))) {
		references.set(referenceKey(definition[1]!), definition[2]!);
		regions.push({ from: definition.index, to: definition.index + definition[0].length }); yield;
	}
	let operations = 0;
	for (let cursor = 0; cursor < source.length; cursor++) {
		if (++operations % 1024 === 0) yield;
		if (source[cursor] === '\\') { cursor++; continue; }
		const from = cursor, embed = source[cursor] === '!' && source[cursor + 1] === '[';
		const start = embed ? cursor + 1 : cursor;
		if (source[start] !== '[') continue;
		if (source[start + 1] === '[') {
			let end = start + 2;
			for (; end < source.length && source[end] !== '\n' && source.slice(end, end + 2) !== ']]'; end++) if (++operations % 1024 === 0) yield;
			if (source.slice(end, end + 2) !== ']]') { cursor = Math.max(cursor, end - 1); continue; }
			const inner = source.slice(start + 2, end), pipe = inner.indexOf('|');
			const rawTarget = pipe < 0 ? inner : inner.slice(0, pipe);
			const phrase = rawTarget.split('#')[0] ?? '';
			const displayText = pipe < 0 ? (rawTarget.slice(rawTarget.lastIndexOf('/') + 1)) : inner.slice(pipe + 1);
			const to = end + 2;
			const targetEnd = rawTarget.search(/[#^]/u);
			const nameEnd = targetEnd < 0 ? rawTarget.length : targetEnd;
			const nameStart = rawTarget.lastIndexOf('/', nameEnd - 1) + 1;
			const display = embed ? undefined : {
				from: start + 2 + (pipe < 0 ? nameStart : pipe + 1),
				to: pipe < 0 ? start + 2 + nameEnd : end,
			};
			regions.push({ from, to, display, occurrence: { path, from, to, text: source.slice(from, to), phrase,
				candidates: [], kind: embed ? 'embed' : 'link', format: 'wiki', displayText } });
			cursor = to - 1; continue;
		}
		let end = start + 1, depth = 1;
		for (; end < source.length && source[end] !== '\n'; end++) {
			if (++operations % 1024 === 0) yield;
			if (source[end] === '\\') { end++; continue; }
			if (source[end] === '[') depth++;
			if (source[end] === ']' && --depth === 0) break;
		}
		if (source[end] !== ']') { cursor = Math.max(cursor, end - 1); continue; }
		const label = source.slice(start + 1, end);
		let target: string | undefined, to = end + 1;
		if (source[to] === '(') {
			let close = to + 1; depth = 1;
			for (; close < source.length && source[close] !== '\n'; close++) {
				if (++operations % 1024 === 0) yield;
				if (source[close] === '\\') { close++; continue; }
				if (source[close] === '(') depth++;
				if (source[close] === ')' && --depth === 0) break;
			}
			if (source[close] !== ')') { cursor = Math.max(cursor, close - 1); continue; }
			target = source.slice(to + 1, close).trim().replace(/\s+["'][\s\S]*$/u, ''); to = close + 1;
		} else if (source[to] === '[') {
			const close = source.indexOf(']', to + 1);
			if (close < 0 || source.slice(to, close).includes('\n')) continue;
			target = references.get(referenceKey(source.slice(to + 1, close) || label)); to = close + 1;
		} else target = references.get(referenceKey(label));
		if (target === undefined) { cursor = end; continue; }
		target = target.replace(/^<|>$/gu, '').split('#')[0] ?? '';
		try { target = decodeURIComponent(target); } catch { /* The resolver will report malformed targets. */ }
		const occurrence: LinkOccurrence | undefined = /^[a-z][a-z\d+.-]*:/iu.test(target) ? undefined : {
			path, from, to, text: source.slice(from, to), phrase: target, candidates: [],
			kind: embed ? 'embed' : 'link', format: 'markdown', displayText: label,
		};
		regions.push({ from, to, occurrence, display: embed ? undefined : { from: start + 1, to: end } }); cursor = to - 1;
	}
	return regions.sort((left, right) => left.from - right.from || right.to - left.to);
}
