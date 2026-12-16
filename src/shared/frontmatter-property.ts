import { getFrontMatterInfo, parseYaml } from 'obsidian';
import { isMap, isNode, isScalar, parseDocument, visit } from 'yaml';

/*
 * What every line-based writer of one top-level frontmatter property shares: where the stored value ends, and the
 * proof that an edit changed nothing else. See docs/architecture.md#sharedfrontmatter-propertyts.
 */

const escapeRegExp = (value: string): string => value.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');

/**
 * The offset just past the value of the property whose key line begins at `start`. A value continues over indented
 * lines, over `- item` lines at column 0 below a bare key, and over blank lines inside one scalar, which is how
 * Obsidian writes a multi-paragraph text. Any other layout stops here and fails `assertOnlyPropertyChanged`.
 */
export function frontmatterPropertyEnd(raw: string, start: number, key: string): number {
	const lineEnd = (from: number): number => { const next = raw.indexOf('\n', from); return next < 0 ? raw.length : next + 1; };
	let end = lineEnd(start);
	const bareKey = new RegExp(`^${escapeRegExp(key)}\\s*:\\s*(?:#.*)?\\r?\\n?$`, 'iu').test(raw.slice(start, end));
	let value: { scalars: [number, number][]; contentEnd: number } | null = null;
	// A blank line continues the value only inside a scalar, and only while some of the value is still to come:
	// blank lines after it stay, as do the next property's comments.
	const blankContinues = (at: number): boolean => {
		if (!value) {
			const scalars: [number, number][] = [], root = parseDocument(raw).contents;
			const stored = isMap(root) ? root.items.find(pair => isScalar(pair.key) && pair.key.range?.[0] === start)?.value : null;
			let contentEnd = start;
			if (isNode(stored)) visit(stored, { Scalar(_key, node) {
				if (!node.range) return;
				const [from, to] = node.range, text = raw.slice(from, to).trimEnd();
				scalars.push([from, to]);
				if (text) contentEnd = Math.max(contentEnd, from + text.length);
			} });
			value = { scalars, contentEnd };
		}
		return at < value.contentEnd && value.scalars.some(([from, to]) => from < at && at < to);
	};
	while (end < raw.length) {
		const next = lineEnd(end), line = raw.slice(end, next);
		const continues = /^[ \t]+/u.test(line) || bareKey && /^-(?:[ \t]|\r?\n?$)/u.test(line);
		if (!continues && (line.trim() || !blankContinues(end))) break;
		end = next;
	}
	return end;
}

function properties(yaml: string): Record<string, unknown> {
	if (!yaml.trim()) return {};
	const value: unknown = parseYaml(yaml) ?? {};
	if (typeof value !== 'object' || Array.isArray(value)) throw new Error('Not a mapping.');
	return value as Record<string, unknown>;
}

/** One property replaced by `replacement`, its YAML (empty to remove it); `isProperty` names every key it replaces. */
export interface PropertyChange { replacement: string; isProperty: (key: string) => boolean; }

/** Whether `after()` is `before()` with only these changes, in order; anything unreadable is not. */
function onlyPropertiesChanged(before: () => Record<string, unknown>, after: () => Record<string, unknown>,
	changes: readonly PropertyChange[]): boolean {
	try {
		const expected = new Map(Object.entries(before()));
		for (const { replacement, isProperty } of changes) {
			for (const key of [...expected.keys()]) if (isProperty(key)) expected.delete(key);
			for (const [key, value] of Object.entries(properties(replacement))) expected.set(key, value);
		}
		const actual = Object.entries(after());
		return actual.length === expected.size
			&& actual.every(([key, value]) => expected.has(key) && JSON.stringify(value) === JSON.stringify(expected.get(key)));
	} catch { return false; }
}

/**
 * Refuses an edit unless `after` parses as `before` with only that property replaced by `replacement` (its YAML,
 * empty to remove it). Call it before reporting "no change" as well: an edit of part of a value can leave the
 * bytes as they were while the value should have changed.
 */
export function assertOnlyPropertyChanged(before: string, after: string, replacement: string,
	isProperty: (key: string) => boolean, label: string): void {
	const read = (content: string): Record<string, unknown> => {
		const info = getFrontMatterInfo(content);
		// Not `info.frontmatter`: the slice always keeps the last line ending, which a final block scalar's value includes.
		return info.exists ? properties(content.slice(info.from, info.to)) : {};
	};
	if (!onlyPropertiesChanged(() => read(before), () => read(after), [{ replacement, isProperty }]))
		throw new Error(`${label} uses YAML that can't be edited safely. Edit it in the note; nothing was changed.`);
}

/**
 * The same check for bare frontmatter YAML between its delimiters, keeping its last line ending, such as a Lore
 * template's, with several changes in order. The caller refuses.
 */
export function onlyYamlPropertiesChanged(before: string, after: string, changes: readonly PropertyChange[]): boolean {
	return onlyPropertiesChanged(() => properties(before), () => properties(after), changes);
}
