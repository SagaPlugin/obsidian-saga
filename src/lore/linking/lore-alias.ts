import { getFrontMatterInfo, parseYaml, TFile, type App, type Menu } from 'obsidian';
import { configuredPathContains, type EffectiveLoreScope, type SagaProject } from '../../core/projects';
import { assertOnlyPropertyChanged, frontmatterPropertyEnd } from '../../shared/frontmatter-property';
import { loreMatchKey } from '../lore-model';
import { LoreApplicabilityPreparation, type SafeLoreEdit } from '../lore-preparation';
import { currentLoreSelection, linkCreatedLore, type LoreInvocation, type LoreSelectionTarget } from '../creation/lore-create';
import type { EffectiveLoreIndex, LoreCandidate } from '../lore-index';

export interface LoreAliasInvocation extends LoreInvocation {
	readonly selectionTarget: LoreSelectionTarget;
}

export interface LoreAliasResult { aliasAdded: boolean; linkApplied: boolean; linkError?: Error; }

interface AliasFrontmatter {
	info: ReturnType<typeof getFrontMatterInfo>;
	key: 'alias' | 'aliases' | null;
	values: string[];
}

function inspectAliases(content: string): AliasFrontmatter {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) {
		throw new Error('Frontmatter opening has no valid closing delimiter.');
	}
	if (!info.exists) return { info, key: null, values: [] };
	let parsed: unknown;
	try { parsed = parseYaml(info.frontmatter) ?? {}; }
	catch (error) {
		throw new Error(`Frontmatter cannot be parsed: ${error instanceof Error ? error.message : 'invalid YAML'}.`);
	}
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
		throw new Error('Frontmatter must be a YAML mapping.');
	}
	const record = parsed as Record<string, unknown>;
	const keys = Object.keys(record).filter(key => key === 'alias' || key === 'aliases');
	if (keys.length > 1) throw new Error('Use only one alias or aliases property before adding another alias.');
	const key = keys[0];
	if (!key) return { info, key: null, values: [] };
	const value = record[key];
	if (typeof value === 'string') return { info, key, values: [value] };
	if (Array.isArray(value) && value.every(item => typeof item === 'string')) {
		return { info, key, values: [...value] };
	}
	if (value === null || value === undefined) return { info, key, values: [] };
	throw new Error(`${key} must be text or a YAML list of text values.`);
}

function propertyText(key: 'alias' | 'aliases', values: readonly string[], eol: string): string {
	return `${key}:${eol}${values.map(value => `  - ${JSON.stringify(value)}${eol}`).join('')}`;
}

/** Changes only the existing alias property, or inserts the canonical aliases property. */
export function buildLoreAliasEdit(content: string, alias: string, title: string): SafeLoreEdit | null {
	if (!alias.trim()) throw new Error('Select non-whitespace manuscript text to add as an alias.');
	const inspected = inspectAliases(content);
	const key = loreMatchKey(alias);
	if (key === loreMatchKey(title) || inspected.values.some(value => loreMatchKey(value) === key)) return null;
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const replacement = propertyText(inspected.key ?? 'aliases', [...inspected.values, alias], eol);
	if (!inspected.info.exists) {
		const edit = { from: 0, to: 0, text: `---${eol}${replacement}---${eol}` };
		return { edit, content: edit.text + content };
	}
	const property = inspected.key ?? 'aliases';
	const verify = (updated: string) => assertOnlyPropertyChanged(content, updated, replacement, name => name === property, property);
	if (!inspected.key) {
		const raw = content.slice(inspected.info.from, inspected.info.to);
		const leading = raw && !raw.endsWith('\n') ? eol : '';
		const edit = { from: inspected.info.to, to: inspected.info.to, text: leading + replacement };
		const updated = content.slice(0, edit.from) + edit.text + content.slice(edit.to);
		verify(updated);
		return { edit, content: updated };
	}
	const raw = content.slice(inspected.info.from, inspected.info.to);
	const lines = raw.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
	let start = -1;
	let offset = 0;
	for (let index = 0; index < lines.length; index++) {
		if (new RegExp(`^${inspected.key}\\s*:`, 'u').test(lines[index] ?? '')) { start = index; break; }
		offset += lines[index]?.length ?? 0;
	}
	if (start < 0) throw new Error('This aliases key uses unsupported YAML syntax; edit it in Properties first.');
	const edit = { from: inspected.info.from + offset, to: inspected.info.from + frontmatterPropertyEnd(raw, offset, inspected.key), text: replacement };
	const updated = content.slice(0, edit.from) + edit.text + content.slice(edit.to);
	verify(updated);
	return { edit, content: updated };
}

export function loreAliasConflicts(index: Pick<EffectiveLoreIndex, 'resolve'>, alias: string, targetPath: string): LoreCandidate[] {
	return index.resolve(alias).candidates.filter(candidate => candidate.path !== targetPath);
}

export function loreAliasCandidateLabel(candidate: LoreCandidate): string {
	return `${candidate.title} — ${candidate.path}`;
}

export function loreAliasInvocationStillValid(invocation: LoreAliasInvocation, project: SagaProject | null,
	scope: EffectiveLoreScope, manuscriptRoot: string | null, app: App): boolean {
	return !!invocation.selection.trim() && project?.id === invocation.projectId
		&& scope.status === 'ready' && scope.root === invocation.loreRoot && scope.projectId === invocation.projectId
		&& !!manuscriptRoot && configuredPathContains(manuscriptRoot, invocation.sourcePath)
		&& app.vault.getAbstractFileByPath(invocation.sourcePath) === invocation.sourceFile;
}

/** Keeps the required Add lore / Add alias adjacency testable in one place. */
export function addLoreContextMenuItems(menu: Menu, openLore: () => void, openAlias: () => void): void {
	menu.addItem(item => item.setTitle('Add lore').setIcon('book-plus').onClick(openLore));
	menu.addItem(item => item.setTitle('Add alias').setIcon('tag').onClick(openAlias));
}

export class LoreAliasAssignment {
	constructor(private preparation: LoreApplicabilityPreparation) {}

	async assign(file: TFile, alias: string, scope: EffectiveLoreScope, index: EffectiveLoreIndex,
		canProceed: () => boolean = () => true): Promise<boolean> {
		await index.whenIdle();
		if (scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path)
			|| file.extension.toLocaleLowerCase() !== 'md' || index.get(file.path)?.path !== file.path) {
			throw new Error('This note is no longer available in the active lore root.');
		}
		const guard = (): boolean => {
			if (!canProceed()) throw new Error('The active manuscript project, lore root, or chosen note changed. Reopen Add alias.');
			return true;
		};
		guard();
		const conflicts = loreAliasConflicts(index, alias, file.path);
		if (conflicts.length) {
			throw new Error(`That title or alias is already used by: ${conflicts.map(candidate => candidate.path).join(', ')}.`);
		}
		return this.preparation.editFile(file, source => {
			const currentConflicts = loreAliasConflicts(index, alias, file.path);
			if (currentConflicts.length) {
				throw new Error(`That title or alias is already used by: ${currentConflicts.map(candidate => candidate.path).join(', ')}.`);
			}
			return buildLoreAliasEdit(source, alias, file.basename);
		}, guard);
	}
}

/** Mirrors Add Lore's preflight, metadata-first write, and guarded manuscript link transaction. */
export async function assignAndLinkLoreAlias(assignment: LoreAliasAssignment, file: TFile,
	invocation: LoreAliasInvocation, scope: EffectiveLoreScope, index: EffectiveLoreIndex,
	canProceed: () => boolean = () => true): Promise<LoreAliasResult> {
	currentLoreSelection(invocation, 'Add alias');
	const aliasAdded = await assignment.assign(file, invocation.selection, scope, index, canProceed);
	const pathQualified = index.resolve(file.basename).candidates.some(candidate => candidate.path !== file.path);
	try {
		return { aliasAdded, linkApplied: linkCreatedLore(invocation, file, pathQualified, 'Add alias') };
	} catch (error) {
		return { aliasAdded, linkApplied: false,
			linkError: error instanceof Error ? error : new Error('The source selection could not be linked.') };
	}
}
