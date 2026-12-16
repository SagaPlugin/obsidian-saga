import { getFrontMatterInfo, parseFrontMatterAliases, parseYaml } from 'obsidian';
import { SAGA_BOOKS_PROPERTY } from './lore-preparation';
import { parseSagaBookValue } from './lore-book-values';
import { loreTypeFromFrontmatter } from './types/lore-type';
import { readSagaScalarProperties, type LoreAssociatedReading } from './types/lore-associated-properties';
import type { EffectiveLoreScope, SagaProject } from '../core/projects';

export type LoreApplicabilityKind = 'unclassified' | 'book' | 'series-wide' | 'other-book' | 'malformed' | 'stale' | 'conflicting';

export interface LoreApplicability {
	kind: LoreApplicabilityKind;
	ids: readonly string[];
	validIds: readonly string[];
	staleIds: readonly string[];
	applicable: boolean;
	message?: string;
}

export interface LoreMetadata {
	applicability: LoreApplicability;
	aliases: readonly string[];
	loreType: string | null;
	/** Top-level `saga-*` scalars (lowercase keys) other than applicability/type, for associated properties. */
	sagaProperties: Readonly<Record<string, LoreAssociatedReading>>;
}

const malformed = (message: string): LoreApplicability => ({ kind: 'malformed', ids: [], validIds: [], staleIds: [], applicable: false, message });

/** Property presence precedes conversion; no invalid value is rewritten. */
export function classifySagaBooks(frontmatter: unknown, scope: EffectiveLoreScope, projects: readonly SagaProject[]): LoreApplicability {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return malformed('Frontmatter must be a YAML mapping.');
	const record = frontmatter as Record<string, unknown>;
	if (!Object.prototype.hasOwnProperty.call(record, SAGA_BOOKS_PROPERTY)) {
		return { kind: 'unclassified', ids: [], validIds: [], staleIds: [], applicable: false };
	}
	const value = record[SAGA_BOOKS_PROPERTY];
	if (!Array.isArray(value) || value.some(item => parseSagaBookValue(item) === null)) {
		return malformed(`${SAGA_BOOKS_PROPERTY} must be a YAML list of stable project IDs.`);
	}
	const ids = [...new Set(value.map(item => parseSagaBookValue(item) as string))];
	if (!ids.length) {
		return scope.source === 'series'
			? { kind: 'series-wide', ids, validIds: ids, staleIds: [], applicable: true }
			: { kind: 'conflicting', ids, validIds: [], staleIds: [], applicable: false, message: 'An empty list is only Series-wide in a Series lore root.' };
	}
	if (scope.source === 'standalone') {
		const applicable = ids.length === 1 && ids[0] === scope.projectId;
		return { kind: applicable ? 'book' : 'conflicting', ids, validIds: applicable ? ids : [], staleIds: [], applicable,
			...(!applicable ? { message: 'Standalone lore must identify only its owning book.' } : {}) };
	}
	const members = new Set(projects.filter(project => project.seriesId === scope.seriesId).map(project => project.id));
	const validIds = ids.filter(id => members.has(id));
	const staleIds = ids.filter(id => !members.has(id));
	const applicable = !!scope.projectId && validIds.includes(scope.projectId);
	return { kind: staleIds.length ? 'stale' : applicable ? 'book' : 'other-book', ids, validIds, staleIds, applicable,
		...(staleIds.length ? { message: `IDs outside this Series are retained and ignored: ${staleIds.join(', ')}.` } : {}) };
}

export function inspectLoreContent(content: string, scope: EffectiveLoreScope, projects: readonly SagaProject[]): LoreMetadata {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) {
		return { applicability: malformed('Frontmatter opening has no valid closing delimiter.'), aliases: [], loreType: null, sagaProperties: {} };
	}
	let frontmatter: unknown = {};
	if (info.exists) {
		try { frontmatter = parseYaml(info.frontmatter) ?? {}; }
		catch (error) { return { applicability: malformed(`Frontmatter cannot be parsed: ${error instanceof Error ? error.message : 'invalid YAML'}.`), aliases: [], loreType: null, sagaProperties: {} }; }
	}
	const applicability = classifySagaBooks(frontmatter, scope, projects);
	const aliases = frontmatter && typeof frontmatter === 'object' && !Array.isArray(frontmatter)
		? parseFrontMatterAliases(frontmatter) ?? [] : [];
	return { applicability, aliases: [...new Set(aliases.map(alias => alias.trim()).filter(Boolean))],
		loreType: loreTypeFromFrontmatter(frontmatter), sagaProperties: readSagaScalarProperties(frontmatter) };
}

export function loreMatchKey(value: string): string {
	return value.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
}
