import { HISTORY_RESERVED_KEYS, historyFieldKey } from '../history/lore-history-model';
import { getFrontMatterInfo } from 'obsidian';
import { isPair, isScalar, parseDocument, visit } from 'yaml';

/**
 * Top-level properties whose links Saga owns; the lore linker never matches or rewrites inside them.
 * `saga-scene-threads` holds wikilinks to Thread notes, projected from the Planning Canvas.
 */
const SAGA_OWNED_LINK_PROPERTIES = new Set<string>([...HISTORY_RESERVED_KEYS, 'saga-scene-plotlines', 'saga-scene-threads']);

/** Obsidian Properties recognizes internal links only when they fill a string value. */
export function fullPropertyLinkRange(source: string): (from: number, to: number) => boolean {
	const info = getFrontMatterInfo(source);
	if (!info.exists) return () => true;
	const allowed = new Set<string>();
	const document = parseDocument(source.slice(info.from, info.to));
	if (!document.errors.length) visit(document, { Scalar(key, scalar, path) {
		if (key === 'key' || !scalar.range || typeof scalar.value !== 'string' || !scalar.value) return;
		// path: Document → top-level map → top-level pair → …
		const property = path[2];
		if (isPair(property) && isScalar(property.key) && typeof property.key.value === 'string'
			&& SAGA_OWNED_LINK_PROPERTIES.has(historyFieldKey(property.key.value))) return;
		const start = info.from + scalar.range[0], end = info.from + scalar.range[1];
		const raw = source.slice(start, end);
		// Retain source offsets; escaped/folded spellings without a literal contiguous
		// value cannot safely be replaced by this source-based matcher.
		let offset = 0;
		if (scalar.type === 'QUOTE_SINGLE' || scalar.type === 'QUOTE_DOUBLE') offset = 1;
		else if (scalar.type === 'BLOCK_LITERAL' || scalar.type === 'BLOCK_FOLDED') {
			offset = raw.indexOf('\n') + 1;
			while (raw[offset] === ' ' || raw[offset] === '\t') offset++;
		}
		if (raw.slice(offset, offset + scalar.value.length) === scalar.value)
			allowed.add(`${start + offset}:${start + offset + scalar.value.length}`);
	} });
	return (from, to) => from >= info.contentStart || allowed.has(`${from}:${to}`);
}
