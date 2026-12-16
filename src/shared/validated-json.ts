import { parseDocument } from 'yaml';

export function canonicalId(value: unknown, prefix: string): value is string {
	return typeof value === 'string' && new RegExp(`^${prefix}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`, 'u').test(value);
}
export function parseUniqueJson(content: string): unknown {
	const value: unknown = JSON.parse(content);
	if (parseDocument(content, { uniqueKeys: true }).errors.length) throw new Error('Duplicate or malformed JSON keys.');
	return value;
}
