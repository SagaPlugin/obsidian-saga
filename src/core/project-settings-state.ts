/** A Series is shown as Active while it contains the active project (membership lives on projects). */
export function seriesContainsActiveProject(
	settings: { activeProjectId: string | null; projects: readonly { id: string; seriesId?: string | null }[] },
	seriesId: string,
): boolean {
	const activeId = settings.activeProjectId;
	return !!activeId && settings.projects.some(project => project.id === activeId && project.seriesId === seriesId);
}

/** Return a replacement expansion set only when project activation actually changed. */
export function projectCardExpansionAfterActivation(
	previousActiveProjectId: string | null,
	activeProjectId: string | null,
): Set<string> | null {
	if (previousActiveProjectId === activeProjectId) return null;
	return new Set(activeProjectId ? [activeProjectId] : []);
}
