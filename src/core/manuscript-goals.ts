/** Project and folder targets cover larger scopes than the existing scene goal. */
export const MANUSCRIPT_GOALS_CHANGED = 'saga-manuscript-goals-changed';
export const MANUSCRIPT_GOAL_MAX = 100_000_000;

export function manuscriptGoal(value: unknown): number | null {
	return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 && value <= MANUSCRIPT_GOAL_MAX ? value : null;
}

export function folderGoals(value: unknown): Record<string, number> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	return Object.fromEntries(Object.entries(value).filter(([path, goal]) => path && manuscriptGoal(goal) !== null));
}

/** Binder paths move with the physical item, including nested folders and moves to/from Saga Trash. */
export function itemPathsUnder<T>(entries: Record<string, T>, from: string): [string, T][] {
	return Object.entries(entries).filter(([path]) => path === from || path.startsWith(`${from}/`));
}

export function migrateItemPaths<T>(entries: Record<string, T>, from: string, to: string | null): Record<string, T> {
	const moved = itemPathsUnder(entries, from);
	if (!moved.length || from === to) return entries;
	const next = { ...entries };
	for (const [path] of moved) delete next[path];
	if (to === null) return next;
	return { ...next, ...Object.fromEntries(moved.map(([path, value]) => [to + path.slice(from.length), value])) };
}
