import { getFrontMatterInfo } from 'obsidian';
import { parseDocument, visit } from 'yaml';
import { applyLinkEdits, type LinkEdit } from './lore-link-matcher';

/** Change only affected scalar ranges. Flow lists, comments, anchors and unrelated YAML survive. */
export function quoteLinkedYamlValues(source: string, edits: readonly LinkEdit[]): readonly LinkEdit[] {
	const info = getFrontMatterInfo(source);
	if (!info.exists || !edits.some(edit => edit.from < info.to)) return edits;
	const document = parseDocument(source.slice(info.from, info.to));
	if (document.errors.length) throw new Error('Correct this note’s YAML before linking its frontmatter.');
	const result: LinkEdit[] = [], consumed = new Set<LinkEdit>();
	const frontmatterEdits = edits.filter(edit => edit.from < info.to);
	let marker = 'SAGA_LINK_VALUE_';
	while (source.includes(marker)) marker += '_';
	visit(document, { Scalar(key, scalar) {
		if (!scalar.range) return;
		const from = info.from + scalar.range[0], to = info.from + scalar.range[1];
		const affected = frontmatterEdits.filter(edit => edit.from >= from && edit.to <= to);
		if (!affected.length) return;
		if (key === 'key' || typeof scalar.value !== 'string') throw new Error('A lore match overlaps a YAML key or a non-text value. Review this occurrence manually.');
		for (const edit of affected) consumed.add(edit);
		if (scalar.type !== 'PLAIN') {
			for (const edit of affected) result.push({ ...edit, text: scalar.type === 'QUOTE_SINGLE' ? edit.text.replace(/'/gu, "''")
				: scalar.type === 'QUOTE_DOUBLE' ? JSON.stringify(edit.text).slice(1, -1) : edit.text });
			return;
		}
		const raw = source.slice(from, to);
		const marked = applyLinkEdits(raw, affected.map((edit, index) => ({ from: edit.from - from, to: edit.to - from, text: marker + index + '_END' })));
		// Harmless placeholders preserve YAML's multiline folding semantics before quoting.
		const value: unknown = parseDocument(`value: ${marked}`).get('value');
		if (typeof value !== 'string') throw new Error('This frontmatter value cannot safely contain a lore link.');
		let linked = value;
		for (let index = 0; index < affected.length; index++) linked = linked.replace(marker + index + '_END', () => affected[index]!.text);
		result.push({ from, to, text: JSON.stringify(linked) });
	} });
	for (const edit of edits) if (!consumed.has(edit)) result.push(edit);
	return result.sort((a, b) => a.from - b.from);
}

export function validateLinkedFrontmatter(before: string, after: string): void {
	const original = getFrontMatterInfo(before), updated = getFrontMatterInfo(after);
	if (!original.exists && !updated.exists) return;
	if (original.exists !== updated.exists) throw new Error('The edit would change the frontmatter boundary.');
	if (original.frontmatter === updated.frontmatter) return;
	const previous = parseDocument(original.frontmatter), next = parseDocument(updated.frontmatter);
	if (previous.errors.length || next.errors.length) throw new Error('The edit would produce invalid frontmatter.');
	const shape = (value: unknown): unknown => Array.isArray(value) ? value.map(shape)
		: value && typeof value === 'object' ? Object.fromEntries(Object.entries(value).map(([key, entry]) => [key, shape(entry)])) : typeof value;
	if (JSON.stringify(shape(previous.toJS() as unknown)) !== JSON.stringify(shape(next.toJS() as unknown)))
		throw new Error('The edit would change a YAML type or property key.');
}
