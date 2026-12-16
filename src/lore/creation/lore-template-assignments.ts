import { configuredPathContains, configuredPathKey, normalizeConfiguredRoot, resolveEffectiveLoreScope, type SagaProject, type SagaSeries } from '../../core/projects';

export interface LoreTemplateAssignment { folder: string; templates: string[]; }
export interface TemplateSettings { projects: SagaProject[]; series: SagaSeries[]; loreTemplateAssignments: LoreTemplateAssignment[]; }

export function validLoreFolder(folder: string, settings: Pick<TemplateSettings, 'projects' | 'series'>,
	pathKind: (path: string) => 'folder' | 'file' | 'missing'): boolean {
	if (pathKind(folder) !== 'folder') return false;
	return settings.projects.some(project => {
		const scope = resolveEffectiveLoreScope(settings, project.id, pathKind);
		return scope.status === 'ready' && !!scope.root && configuredPathContains(scope.root, folder);
	});
}

export function exactTemplates(assignments: readonly LoreTemplateAssignment[], folder: string): string[] {
	return assignments.find(item => configuredPathKey(item.folder) === configuredPathKey(folder))?.templates ?? [];
}

export function normalizeTemplateAssignments(value: unknown): LoreTemplateAssignment[] {
	if (!Array.isArray(value)) return [];
	const result: LoreTemplateAssignment[] = [];
	for (const item of value) {
		if (!item || typeof item !== 'object') continue;
		const raw = item as Partial<LoreTemplateAssignment>;
		const folder = normalizeConfiguredRoot(raw.folder);
		if (!folder || !Array.isArray(raw.templates)) continue;
		const templates = [...new Set(raw.templates.filter((path): path is string => typeof path === 'string')
			.map(path => normalizeConfiguredRoot(path)).filter((path): path is string => !!path && path !== '/'))];
		if (templates.length && !result.some(other => other.folder === folder)) result.push({ folder, templates });
	}
	return result;
}

export function migrateTemplateAssignments(assignments: readonly LoreTemplateAssignment[], oldPath: string, newPath: string): LoreTemplateAssignment[] {
	const oldKey = configuredPathKey(oldPath);
	const newKey = configuredPathKey(newPath);
	if (!oldKey || !newKey) return [...assignments];
	const migrate = (path: string) => configuredPathContains(oldPath, path)
		? `${newKey}${configuredPathKey(path).slice(oldKey.length)}` : path;
	return normalizeTemplateAssignments(assignments.map(item => ({ folder: migrate(item.folder), templates: item.templates.map(migrate) })));
}

export function removeDeletedTemplatePaths(assignments: readonly LoreTemplateAssignment[], path: string): LoreTemplateAssignment[] {
	return normalizeTemplateAssignments(assignments.filter(item => !configuredPathContains(path, item.folder))
		.map(item => ({ ...item, templates: item.templates.filter(template => !configuredPathContains(path, template)) })));
}
