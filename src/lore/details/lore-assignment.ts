import { getFrontMatterInfo, TFile } from 'obsidian';
import { configuredPathContains, type EffectiveLoreScope, type SagaProject } from '../../core/projects';
import { assertOnlyPropertyChanged, frontmatterPropertyEnd } from '../../shared/frontmatter-property';
import { formatSagaBookValue } from '../lore-book-values';
import { inspectLoreContent } from '../lore-model';
import { LoreApplicabilityPreparation, SAGA_BOOKS_PROPERTY, type SafeLoreEdit } from '../lore-preparation';

export type LoreAssignmentChoice = { kind: 'unclassified' } | { kind: 'series-wide' } | { kind: 'books'; projectIds: readonly string[] };
export interface ExpectedLoreScope { kind: string; ids: readonly string[]; }

function propertyText(choice: LoreAssignmentChoice, members: readonly SagaProject[], eol: string): string {
	if (choice.kind === 'unclassified') return '';
	if (choice.kind === 'series-wide') return `${SAGA_BOOKS_PROPERTY}: []${eol}`;
	const ids = new Set(choice.projectIds);
	if (!ids.size || [...ids].some(id => !members.some(member => member.id === id))) throw new Error('Choose one or more books in the active Series.');
	return `${SAGA_BOOKS_PROPERTY}:${eol}${members.filter(member => ids.has(member.id))
		.map(member => `  - ${JSON.stringify(formatSagaBookValue(member))}${eol}`).join('')}`;
}

/** Preserves other YAML fields and the body; refuses unsupported property syntax. */
export function buildLoreAssignmentEdit(content: string, choice: LoreAssignmentChoice,
	scope: EffectiveLoreScope, projects: readonly SagaProject[]): SafeLoreEdit | null {
	if (scope.status !== 'ready' || scope.source !== 'series' || !scope.seriesId) throw new Error('Choose an active Series lore root.');
	const metadata = inspectLoreContent(content, scope, projects);
	if (['malformed', 'stale', 'conflicting'].includes(metadata.applicability.kind)) {
		throw new Error(metadata.applicability.message ?? 'Fix the existing saga-books property before assigning scope.');
	}
	const members = projects.filter(project => project.seriesId === scope.seriesId);
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const replacement = propertyText(choice, members, eol);
	const info = getFrontMatterInfo(content);
	if (!info.exists) {
		if (!replacement) return null;
		const edit = { from: 0, to: 0, text: `---${eol}${replacement}---${eol}` };
		return { edit, content: edit.text + content };
	}
	const raw = content.slice(info.from, info.to);
	const lines = raw.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
	const verify = (updated: string) => assertOnlyPropertyChanged(content, updated, replacement, key => key === SAGA_BOOKS_PROPERTY, SAGA_BOOKS_PROPERTY);
	let offset = 0;
	const starts: number[] = [];
	for (let index = 0; index < lines.length; index++) {
		if (/^saga-books\s*:/u.test(lines[index] ?? '')) starts.push(index);
	}
	if (starts.length > 1) throw new Error('Multiple saga-books keys must be corrected in Properties first.');
	if (metadata.applicability.kind !== 'unclassified' && !starts.length) {
		throw new Error('This saga-books key uses unsupported YAML syntax; edit it in Properties first.');
	}
	if (starts.length) {
		const start = starts[0] ?? 0;
		for (let index = 0; index < start; index++) offset += lines[index]?.length ?? 0;
		const edit = { from: info.from + offset, to: info.from + frontmatterPropertyEnd(raw, offset, SAGA_BOOKS_PROPERTY), text: replacement };
		const updated = content.slice(0, edit.from) + replacement + content.slice(edit.to);
		verify(updated);
		return updated === content ? null : { edit, content: updated };
	}
	if (!replacement) return null;
	const leading = raw && !raw.endsWith('\n') ? eol : '';
	const edit = { from: info.to, to: info.to, text: leading + replacement };
	const updated = content.slice(0, edit.from) + edit.text + content.slice(edit.to);
	verify(updated);
	return { edit, content: updated };
}

export class LoreManualAssignment {
	constructor(private preparation: LoreApplicabilityPreparation) {}
	async assign(file: TFile, choice: LoreAssignmentChoice, scope: EffectiveLoreScope, projects: readonly SagaProject[],
		canProceed: () => boolean = () => true, expected?: ExpectedLoreScope): Promise<boolean> {
		if (!scope.root || !configuredPathContains(scope.root, file.path) || file.extension.toLocaleLowerCase() !== 'md') {
			throw new Error('This note is outside the active Series lore root.');
		}
		return this.preparation.editFile(file, source => {
			if (expected) {
				const current = inspectLoreContent(source, scope, projects).applicability;
				if (current.kind !== expected.kind || [...current.ids].sort().join('\u0000') !== [...expected.ids].sort().join('\u0000')) {
					throw new Error('Lore scope changed in the editor; review the current assignments and try again.');
				}
			}
			return buildLoreAssignmentEdit(source, choice, scope, projects);
		},
			canProceed);
	}
}
