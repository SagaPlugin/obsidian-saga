import { getFrontMatterInfo } from 'obsidian';
import { isAlias, isMap, isScalar, isSeq, parseDocument, type Node, type Pair } from 'yaml';
import type { SafeLoreEdit } from '../lore-preparation';
import { fieldKey, inferTemplatePropertyType, type TemplatePropertyType } from '../creation/lore-template';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import { buildFrontmatterPropertyEdit } from '../../planning/scenes/planning-scene-fields';

export interface LoreDetailProperty {
	key: string; value: unknown; token: string; editable: boolean; type: TemplatePropertyType; raw: string;
}

/** Strict, disposable readings of one authoritative note; never another metadata store. */
export function loreDetailProperties(content: string, registry: LorePropertyTypeRegistry = new Map()): LoreDetailProperty[] {
	const { info, doc } = document(content);
	if (!isMap(doc.contents)) return [];
	const mapping = doc.contents;
	return mapping.items.map(pair => {
		const key = isScalar(pair.key) && typeof pair.key.value === 'string' ? pair.key.value : String(pair.key);
		const duplicates = doc.contents && isMap(doc.contents) ? doc.contents.items.filter(item => isScalar(item.key)
			&& typeof item.key.value === 'string' && fieldKey(item.key.value) === fieldKey(key)).length : 0;
		const raw = pairText(content, info.from, pair);
		const value: unknown = pair.value?.toJSON();
		const type = registry.get(fieldKey(key)) ?? inferTemplatePropertyType(key, value);
		const editable = duplicates === 1 && isScalar(pair.key) && !!pair.key.range && !pair.key.anchor && !pair.key.tag && !mapping.flow
			&& content[info.from + pair.key.range[0] - 1] === '\n' && simpleNode(pair.value)
			&& compatiblePropertyValue(type, value);
		return { key, value, type, editable, token: raw, raw };
	});
}

function document(content: string) {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) throw new Error('Frontmatter has no closing delimiter.');
	const doc = parseDocument(info.exists ? content.slice(info.from, info.to) : '', { uniqueKeys: true });
	if (doc.errors.length || doc.contents && !isMap(doc.contents)) throw new Error('Frontmatter needs repair in native Properties/YAML.');
	return { info, doc };
}
function simpleNode(node: Node | null): boolean {
	return !!node && !isAlias(node) && !('anchor' in node && node.anchor) && !node.tag
		&& (isScalar(node) || isSeq(node) && node.items.every(item => isScalar(item) && !item.anchor && !item.tag));
}
function pairText(content: string, offset: number, pair: Pair<Node, Node | null>): string {
	return isScalar(pair.key) && pair.key.range && pair.value?.range
		? content.slice(offset + pair.key.range[0], offset + pair.value.range[2]) : String(pair);
}

export function compatiblePropertyValue(type: TemplatePropertyType, value: unknown): boolean {
	if (value === null || value === undefined) return type !== 'unsupported';
	if (type === 'number') return typeof value === 'number' && Number.isFinite(value);
	if (type === 'checkbox') return typeof value === 'boolean';
	if (type === 'list' || type === 'tags') return Array.isArray(value) && value.every(item => typeof item === 'string');
	if (type === 'text') return typeof value === 'string';
	if (type === 'date' || type === 'datetime') return typeof value === 'string' && inferTemplatePropertyType('', value) === type;
	return false;
}

/** Add an existing ordinary property only; the caller supplies the native catalog
 * choice. A fresh read rejects duplicate names and malformed/ambiguous YAML. */
export function buildAddLoreDetailProperty(content: string, key: string): SafeLoreEdit | null {
	if (!key.trim() || fieldKey(key).startsWith('saga-')) throw new Error('Choose an ordinary property.');
	if (loreDetailProperties(content).some(property => fieldKey(property.key) === fieldKey(key)))
		throw new Error(`${key} is already on this note.`);
	return buildFrontmatterPropertyEdit(content, key, [`${JSON.stringify(key)}: null`], 'Lore');
}

/** Replace just the selected value's AST range, retaining key spelling/order and all other bytes. */
export function buildLoreDetailPropertyEdit(content: string, key: string, value: unknown, expectedToken: string,
	type?: TemplatePropertyType): SafeLoreEdit | null {
	const { info, doc } = document(content);
	const reading = loreDetailProperties(content, type ? new Map([[fieldKey(key), type]]) : undefined).find(item => item.key === key);
	if (!reading || reading.token !== expectedToken) throw new Error(`${key} changed; review its current value and retry.`);
	if (!reading.editable || !compatiblePropertyValue(type ?? reading.type, value)) throw new Error(`Edit unsupported ${key} values in native Properties/YAML.`);
	const pair = isMap(doc.contents) ? doc.contents.items.find(item => isScalar(item.key) && item.key.value === key) : undefined;
	if (!pair?.value?.range) throw new Error('Unsupported YAML value.');
	const from = info.from + pair.value.range[0], to = info.from + pair.value.range[1];
	const previous = content.slice(from, to), eol = content.includes('\r\n') ? '\r\n' : '\n';
	// Collections/block scalars own their final line ending; scalar inline comments stay outside range[1].
	const indent = isSeq(pair.value) && !pair.value.flow && content[from - 1] === '\n' ? '  ' : '';
	// Empty native properties have a zero-width scalar immediately after ':',
	// sometimes before an inline comment. Inserting without separation changes the key.
	const empty = from === to;
	const separator = empty && content[from - 1] === ':' ? ' ' : '';
	const commentSeparator = empty && content[from] === '#' ? ' ' : '';
	const text = `${separator}${indent}${JSON.stringify(value)}${commentSeparator}${previous.endsWith('\n') ? eol : ''}`;
	const updated = content.slice(0, from) + text + content.slice(to);
	// Verify the targeted replacement as well as its surrounding YAML before any native/file write.
	const next = loreDetailProperties(updated, type ? new Map([[fieldKey(key), type]]) : undefined).find(item => item.key === key);
	if (!next || JSON.stringify(next.value) !== JSON.stringify(value)) throw new Error('This YAML syntax needs editing in native Properties.');
	return updated === content ? null : { content: updated, edit: { from, to, text } };
}
