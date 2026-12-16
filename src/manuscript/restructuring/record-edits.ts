import { isDeepStrictEqual as equal } from 'node:util';

type JsonObject = Record<string, unknown>;
const object = (v: unknown): v is JsonObject => !!v && typeof v === 'object' && !Array.isArray(v);
const absent = Symbol('missing');
const property = (v: JsonObject, key: string) => Object.prototype.hasOwnProperty.call(v, key) ? v[key] : absent;
const keyedBy = (values: unknown[], key: string) => values.every(value => object(value) && typeof value[key] === 'string')
	&& new Set(values.map(value => (value as JsonObject)[key])).size === values.length;

/** Rebase a reviewed change onto current records. Unchanged keys and independently
 * edited Canvas objects survive undo. Removal guards the complete removed object.
 */
export function applyRecordChanges(current: unknown, before: unknown, after: unknown, path = 'record'): unknown {
	if (equal(before, after)) return current;
	if (equal(current, before)) return after;
	if (object(before) && object(after) && object(current)) {
		const result: JsonObject = { ...current };
		for (const key of new Set([...Object.keys(before), ...Object.keys(after)])) {
			const next = applyRecordChanges(property(current, key), property(before, key), property(after, key), path + '.' + key);
			if (next === absent) delete result[key]; else Object.defineProperty(result, key, { value: next, enumerable: true, configurable: true, writable: true });
		}
		return result;
	}
	if (Array.isArray(before) && Array.isArray(after) && Array.isArray(current)) {
		const key = ['id', 'projectId'].find(k => [before, after, current].every(list => keyedBy(list, k)));
		if (key) {
			const index = (list: JsonObject[]) => new Map(list.map(row => [String(row[key]), row]));
			const a = index(before as JsonObject[]), b = index(after as JsonObject[]), live = index(current as JsonObject[]);
			const oldOrder = [...a.keys()].filter(id => b.has(id)), newOrder = [...b.keys()].filter(id => a.has(id));
			if (!equal(oldOrder, newOrder)) throw new Error(`The order of ${path} changed and cannot be safely combined.`);
			for (const id of new Set([...a.keys(), ...b.keys()])) {
				const value = applyRecordChanges(live.get(id) ?? absent, a.get(id) ?? absent, b.get(id) ?? absent, path + '/' + id);
				if (value === absent) live.delete(id); else live.set(id, value as JsonObject);
			}
			const order = (current as JsonObject[]).map(row => String(row[key])).filter(id => live.has(id));
			// Restore inserted rows next to the nearest retained successor, preserving unrelated row order.
			let successor: string | undefined;
			for (const id of [...b.keys()].reverse()) {
				if (!a.has(id)) order.splice(successor === undefined ? order.length : order.indexOf(successor), 0, id);
				if (live.has(id)) successor = id;
			}
			return order.map(id => live.get(id));
		}
	}
	throw new Error(`The reviewed value at ${path} changed.`);
}

export function rebaseRecordBytes(current: string, before: string, after: string) {
	if (current === before) return after;
	return JSON.stringify(applyRecordChanges(JSON.parse(current), JSON.parse(before), JSON.parse(after)), null, 2) + '\n';
}
