/**
 * Cross-window DOM type check. A node from a pop-out window has that window's own
 * `Node`/`HTMLElement` constructors, so a plain `instanceof` against the main
 * window's globals is false there. Obsidian's `Node.instanceOf` compares across
 * windows; values without it (non-nodes, or test doubles) use plain `instanceof`.
 */
export function isDomInstance<T>(value: unknown, type: new () => T): value is T {
	if (value === null || typeof value !== 'object') return false;
	const crossWindow = (value as { instanceOf?: unknown }).instanceOf;
	return typeof crossWindow === 'function' ? (value as Node).instanceOf(type) : value instanceof type;
}
