/**
 * The boundary for Saga's own changes to the manuscript's structure: moving, creating or trashing scenes and folders.
 * The plugin installs a tracker for its lifetime (`EventChapters.track`), which compares the Chapters before and after
 * the change. Changes made elsewhere (the File Explorer, a sync client) deliberately don't pass here. Without a
 * tracker the action simply runs.
 */
export type ManuscriptStructureTracker = <T>(action: () => Promise<T>) => Promise<T>;

let tracker: ManuscriptStructureTracker | null = null;

export function setManuscriptStructureTracker(next: ManuscriptStructureTracker | null): void { tracker = next; }

/** Runs one structure change. Nested and overlapping changes count as one; `action` starts synchronously. */
export function changeManuscriptStructure<T>(action: () => Promise<T>): Promise<T> {
	return tracker ? tracker(action) : action();
}
