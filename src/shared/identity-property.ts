import { canonicalId } from './validated-json';
import { getFrontMatterInfo } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import type { SafeLoreEdit } from '../lore/lore-preparation';
import { assertOnlyPropertyChanged } from './frontmatter-property';

function requireIdentity(ok: unknown, reason: string): asserts ok { if (!ok) throw new Error(reason); }
export function inspectIdentityProperty(content: string, key: string, prefix: string): string | null {
	const info = getFrontMatterInfo(content);
	requireIdentity(info.exists || !/^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content), 'Unclosed identity frontmatter.');
	if (!info.exists) return null;
	const document = parseDocument(content.slice(info.from, info.to), { uniqueKeys: true });
	requireIdentity(!document.errors.length && (!document.contents || isMap(document.contents)), 'Malformed identity YAML.');
	if (!isMap(document.contents)) return null;
	const matches = document.contents.items.filter(pair => isScalar(pair.key) && typeof pair.key.value === 'string' && pair.key.value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase() === key);
	requireIdentity(matches.length <= 1, 'Duplicate identity keys.');
	const pair = matches[0]; if (!pair) return null;
	requireIdentity(isScalar(pair.key) && pair.key.value === key && !pair.key.anchor && !pair.key.tag && isScalar(pair.value) && !pair.value.anchor && !pair.value.tag && canonicalId(pair.value.value, prefix), 'Malformed identity ID.');
	return pair.value.value;
}
/** `checked: false` skips the parse-back check; only recovery uses it, to reproduce a journal written before it. */
export function buildIdentityProperty(content: string, id: string, key: string, prefix: string, checked = true): SafeLoreEdit | null {
	requireIdentity(canonicalId(id, prefix), 'Invalid association ID.');
	const previous = inspectIdentityProperty(content, key, prefix); requireIdentity(previous === null || previous === id, 'Existing association cannot be silently replaced.');
	if (previous === id) return null;
	const info = getFrontMatterInfo(content), eol = content.includes('\r\n') ? '\r\n' : '\n';
	const from = info.exists ? info.to : content.startsWith('\uFEFF') ? 1 : 0;
	const text = info.exists ? `${content.slice(0, from).endsWith('\n') ? '' : eol}${key}: ${id}${eol}` : `---${eol}${key}: ${id}${eol}---${eol}`;
	const updated = content.slice(0, from) + text + content.slice(from);
	// A line added at the margin is invalid YAML below a flow or indented mapping.
	if (info.exists && checked) assertOnlyPropertyChanged(content, updated, text, name => name === key, key);
	return { content: updated, edit: { from, to: from, text } };
}
