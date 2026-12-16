import type { EffectiveLoreScope, SagaProject } from '../../core/projects';
import { inspectLoreContent } from '../lore-model';
import { buildLoreAssignmentEdit } from '../details/lore-assignment';
import { prepareSagaBooksContent, type SafeLoreEdit } from '../lore-preparation';
import { getFrontMatterInfo, parseYaml } from 'obsidian';
import { formatSagaBookValue } from '../lore-book-values';
import { assertOnlyPropertyChanged } from '../../shared/frontmatter-property';

/** Only a resolved target reaches this function. Invalid/stale scope is never broadened. */
export function buildLinkedApplicability(source: string, scope: EffectiveLoreScope, projects: readonly SagaProject[]): SafeLoreEdit | null {
	const project = projects.find(item => item.id === scope.projectId);
	if (!project || scope.status !== 'ready') throw new Error('The active lore scope changed.');
	const applicability = inspectLoreContent(source, scope, projects).applicability;
	if (['malformed', 'stale', 'conflicting'].includes(applicability.kind)) throw new Error(applicability.message ?? 'Correct this lore note’s applicability.');
	if (applicability.kind === 'series-wide' || applicability.ids.includes(project.id)) return null;
	if (scope.source === 'standalone') {
		const prepared = prepareSagaBooksContent(source, project.id, undefined, project.name);
		return prepared.edit ? { content: prepared.content, edit: prepared.edit } : null;
	}
	const prepared = buildLoreAssignmentEdit(source, { kind: 'books', projectIds: [...applicability.ids, project.id] }, scope, projects);
	if (!prepared || !applicability.ids.length) return prepared;
	// Preserve existing legacy/named values and their order; only the appended value is newly formatted.
	const metadata = parseYaml(getFrontMatterInfo(source).frontmatter) as Record<string, unknown>;
	const values = metadata['saga-books'] as string[];
	const eol = source.includes('\r\n') ? '\r\n' : '\n';
	const text = `saga-books:${eol}${[...values, formatSagaBookValue(project)].map(value => `  - ${JSON.stringify(value)}${eol}`).join('')}`;
	const edit = { ...prepared.edit, text };
	const updated = source.slice(0, edit.from) + text + source.slice(edit.to);
	assertOnlyPropertyChanged(source, updated, text, key => key === 'saga-books', 'saga-books');
	return { edit, content: updated };
}
