import { inspectTypeIdentities, migrateTypeIdentities, type LoreTypeCatalog } from '../types/lore-type-identity';
import { TFile, TFolder, type App } from 'obsidian';
import { configuredPathContains, configuredPathKey, type EffectiveLoreScope, type SagaProject } from '../../core/projects';
import { formatSagaBookValue } from '../lore-book-values';
import { loreMatchKey } from '../lore-model';
import { loreTypeValue } from '../types/lore-type';
import { assembleLoreNote, type LoreTypePropertyValue, type ParsedLoreTemplate, type TemplateFieldValues } from './lore-template';
import type { EffectiveLoreIndex, LoreCandidate } from '../lore-index';
import { createFileViaTemporaryRename, validMarkdownTitle } from '../../shared/safe-file-create';
import { instantiateHistoryTemplate } from '../history/templates/lore-history-template';
import { historyConfigurationOperation, historyAutomaticMappings } from '../history/editing/lore-history-configuration';
import { historyDigest, newHistoryId, requireHistory } from '../history/lore-history-model';
import { prepareHistoryOperation } from '../history/editing/lore-history-operations';
import type { HistoryOwnerScope } from '../history/storage/lore-history-owner';
import type { LoreHistoryStorage } from '../history/storage/lore-history-storage';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import {
	manuscriptWritingSelectionTarget,
	nativeWritingSelectionTarget,
	type WritingSelectionSnapshot,
	type WritingSelectionTarget,
} from '../../manuscript/editor/writing-selection';

export type LoreSelectionSnapshot = WritingSelectionSnapshot;
export type LoreSelectionTarget = WritingSelectionTarget;
export const nativeLoreSelectionTarget = nativeWritingSelectionTarget;
export const manuscriptLoreSelectionTarget = manuscriptWritingSelectionTarget;

export interface LoreInvocation {
	sourcePath: string;
	selection: string;
	projectId: string;
	loreRoot: string;
	sourceFile: TFile;
	selectionTarget?: LoreSelectionTarget;
}
export interface LoreCreateInput {
	invocation: LoreInvocation;
	destination: TFolder;
	destinationPath: string;
	title: string;
	aliases: string[];
	bookIds: string[];
	seriesWide: boolean;
	loreType?: string | null;
	/** Saga properties of the chosen Lore type that the user set; written only with that type. */
	typeProperties?: readonly LoreTypePropertyValue[];
	parsedTemplate: ParsedLoreTemplate | null;
	fields: TemplateFieldValues;
	/** Explicit per-creation override. Never persisted to template/settings. */
	withoutHistoryDefaults?: boolean;
	templateAuthority?: { sourcePath: string; valid: () => boolean; revalidate: () => Promise<void> };
}
export interface LoreCollision { local: LoreCandidate[]; elsewhere: LoreCandidate[]; }
export interface LoreCreationResult { file: TFile; linkApplied: boolean; linkError?: Error; }

export function eligibleLoreSelection(selection: string, sourcePath: string, project: SagaProject | null,
	manuscriptRoot: string | null, scope: EffectiveLoreScope): boolean {
	return !!selection.trim() && !!project && !!manuscriptRoot && configuredPathContains(manuscriptRoot, sourcePath)
		&& scope.status === 'ready' && !!scope.root && scope.projectId === project.id;
}

export function validLoreTitle(title: string): boolean {
	return validMarkdownTitle(title);
}

export function normalizeLoreAliases(values: readonly string[], title: string): string[] {
	const seen = new Set([loreMatchKey(title)]);
	return values.map(value => value.trim()).filter(value => {
		const key = loreMatchKey(value);
		if (!key || seen.has(key)) return false;
		seen.add(key); return true;
	});
}

export function currentLoreSelection(invocation: LoreInvocation, action = 'Add lore'): LoreSelectionSnapshot {
	const snapshot = invocation.selectionTarget?.read();
	if (!snapshot || snapshot.text !== invocation.selection) {
		throw new Error(`The originating manuscript selection changed. Reopen ${action}.`);
	}
	return snapshot;
}

function normalizedLinkTarget(value: string): string {
	return configuredPathKey(value.trim().replace(/\.md$/iu, ''));
}

function alreadyLinksCreatedNote(snapshot: LoreSelectionSnapshot, file: TFile, pathQualified: boolean): boolean {
	const open = snapshot.document.lastIndexOf('[[', snapshot.from);
	const previousClose = snapshot.document.lastIndexOf(']]', snapshot.from);
	const close = snapshot.document.indexOf(']]', snapshot.to);
	if (open < 0 || open <= previousClose || close < snapshot.to || snapshot.document.slice(open + 2, close).includes('[[')) return false;
	const inner = snapshot.document.slice(open + 2, close);
	const separator = inner.indexOf('|');
	const target = separator < 0 ? inner : inner.slice(0, separator);
	const visible = separator < 0 ? target.slice(target.lastIndexOf('/') + 1) : inner.slice(separator + 1);
	if (visible !== snapshot.text) return false;
	const normalized = normalizedLinkTarget(target);
	const finalTarget = normalizedLinkTarget(file.path);
	if (normalized.includes('/')) return normalized === finalTarget;
	return !pathQualified && loreMatchKey(normalized) === loreMatchKey(file.basename);
}

/** Generated manuscript prose links always carry the selected wording as an explicit label, even an exact title. */
export function createdLoreLink(selection: string, file: TFile, pathQualified: boolean): string {
	const target = pathQualified ? normalizedLinkTarget(file.path) : file.basename;
	return `[[${target}|${selection}]]`;
}

export function linkCreatedLore(invocation: LoreInvocation, file: TFile, pathQualified: boolean, action = 'Add lore'): boolean {
	const snapshot = currentLoreSelection(invocation, action);
	if (alreadyLinksCreatedNote(snapshot, file, pathQualified)) return false;
	invocation.selectionTarget!.replace(snapshot.from, snapshot.to, createdLoreLink(invocation.selection, file, pathQualified));
	return true;
}

export function loreCollisions(index: Pick<EffectiveLoreIndex, 'resolve'>, destination: string, title: string, aliases: readonly string[]): LoreCollision {
	const paths = new Map<string, LoreCandidate>();
	for (const phrase of [title, ...aliases]) for (const candidate of index.resolve(phrase).candidates) paths.set(candidate.path, candidate);
	const local: LoreCandidate[] = [], elsewhere: LoreCandidate[] = [];
	for (const candidate of paths.values()) {
		const parent = candidate.path.slice(0, candidate.path.lastIndexOf('/')) || '/';
		(parent === destination ? local : elsewhere).push(candidate);
	}
	return { local, elsewhere };
}

export function invocationStillValid(invocation: LoreInvocation, currentProject: SagaProject | null,
	scope: EffectiveLoreScope, manuscriptRoot: string | null, destination: TFolder, destinationPath: string, app: App): boolean {
	return currentProject?.id === invocation.projectId && scope.status === 'ready' && scope.root === invocation.loreRoot
		&& !!manuscriptRoot && configuredPathContains(manuscriptRoot, invocation.sourcePath)
		&& app.vault.getAbstractFileByPath(invocation.sourcePath) === invocation.sourceFile
		&& (destination.path || '/') === destinationPath
		&& (destinationPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(destination.path)) === destination
		&& configuredPathContains(invocation.loreRoot, destinationPath);
}

export function scopeBookValues(input: Pick<LoreCreateInput, 'bookIds' | 'seriesWide'>, project: SagaProject,
	scope: EffectiveLoreScope, projects: readonly SagaProject[]): string[] {
	if (scope.source === 'standalone') return [formatSagaBookValue(project)];
	if (scope.source !== 'series') throw new Error('The effective lore scope is unavailable.');
	if (input.seriesWide) return [];
	const members = projects.filter(item => item.seriesId === scope.seriesId);
	const selected = [...new Set(input.bookIds)];
	if (!selected.length || selected.some(id => !members.some(member => member.id === id)))
		throw new Error('Choose at least one Series member or explicitly choose Series-wide.');
	return members.filter(member => selected.includes(member.id)).map(formatSagaBookValue);
}

export function configuredLoreType(choice: string | null | undefined, loreTypes: readonly string[]): string | null {
	if (choice == null) return null;
	const normalized = loreTypeValue(choice);
	const configured = loreTypes.find(value => value.toLocaleLowerCase() === normalized?.toLocaleLowerCase());
	if (!normalized || !configured) throw new Error('The selected lore type is no longer configured for this project.');
	return configured;
}

export interface LoreCreationContext { project: SagaProject | null; scope: EffectiveLoreScope; manuscriptRoot?: string | null;
	projects: SagaProject[]; loreTypes?: readonly string[]; catalog?: LoreTypeCatalog | null;
	history?: { owner: HistoryOwnerScope; storage: LoreHistoryStorage; registry: LorePropertyTypeRegistry }; }
export interface SourceIndependentLoreInput extends Omit<LoreCreateInput, 'invocation'> {
	projectId: string; loreRoot: string; transformContent?: (content: string, finalPath: string) => string;
}

/** Source-independent safe-create core, shared by selected-text Add Lore and Maps. */
export async function createLoreInScope(app: App, index: EffectiveLoreIndex, input: SourceIndependentLoreInput,
	current: () => LoreCreationContext, extraGuard: () => boolean = () => true): Promise<TFile> {
	const scopeStillValid = () => {
		const state = current();
		return state.project?.id === input.projectId && state.scope.status === 'ready' && state.scope.root === input.loreRoot
			&& state.scope.projectId === input.projectId && (input.destination.path || '/') === input.destinationPath
			&& (input.destinationPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(input.destinationPath)) === input.destination
			&& configuredPathContains(input.loreRoot, input.destinationPath);
	};
	const initialContext = current();
	const before = { ...initialContext, catalog: initialContext.catalog ? structuredClone(initialContext.catalog) : initialContext.catalog,
		history: initialContext.history ? { ...initialContext.history, owner: { ...initialContext.history.owner }, registry: new Map(initialContext.history.registry) } : undefined };
	const templateCurrent = () => !input.templateAuthority || input.templateAuthority.valid();
	if (!scopeStillValid() || !extraGuard())
		throw new Error('The project, lore root, source note, or destination changed. Reopen Add lore.');
	if (!validLoreTitle(input.title)) throw new Error('Choose a valid filename without path separators, reserved characters, or trailing dots.');
	const aliases = normalizeLoreAliases(input.aliases, input.title);
	const bookValues = scopeBookValues(input, before.project!, before.scope, before.projects);
	const loreType = configuredLoreType(input.loreType, before.loreTypes ?? before.project?.loreTypes ?? []);
	await index.whenIdle();
	const destination = input.destination.path || '/';
	const collision = loreCollisions(index, destination, input.title, aliases);
	if (collision.local.length) throw new Error('A title or alias is already used in this lore folder. Open the existing note or revise the name.');
	const finalPath = `${configuredPathKey(destination) ? `${configuredPathKey(destination)}/` : ''}${input.title}.md`;
	const filenameUsed = () => !!app.vault.getAbstractFileByPath(finalPath)
		|| input.destination.children.some(child => child instanceof TFile && child.extension === 'md'
			&& loreMatchKey(child.basename) === loreMatchKey(input.title));
	if (filenameUsed()) throw new Error('A note with this filename already exists.');
	if (before.catalog) inspectTypeIdentities({ ...before.catalog, loreTypeIdentities: migrateTypeIdentities(before.catalog) });
	const assembled = assembleLoreNote(input.parsedTemplate, input.fields, aliases, bookValues, loreType, loreType ? input.typeProperties : []);
	const transformed = input.transformContent ? input.transformContent(assembled, finalPath) : assembled;
	const inherited = input.parsedTemplate ? instantiateHistoryTemplate(transformed, input.parsedTemplate.content, before.catalog ?? { loreTypes: [] }, before.history?.registry ?? new Map(), input.withoutHistoryDefaults) : null;
	const complete = inherited?.content ?? transformed;
	const validate = async () => {
		if (!scopeStillValid() || !extraGuard() || !templateCurrent())
			throw new Error('The project, lore root, source note, or destination changed during creation.');
		await input.templateAuthority?.revalidate();
		const latest = current();
		if (JSON.stringify(latest.catalog) !== JSON.stringify(before.catalog) || configuredLoreType(input.loreType, latest.loreTypes ?? latest.project?.loreTypes ?? []) !== loreType) throw new Error('The Lore catalog changed during creation.');
		await index.whenIdle();
		if (loreCollisions(index, destination, input.title, aliases).local.length)
			throw new Error('A title or alias appeared in this lore folder during creation.');
		if (filenameUsed()) throw new Error('A note with this filename appeared during creation.');
		requireHistory(scopeStillValid() && extraGuard() && templateCurrent(), 'Lore creation inputs changed.');
	};
	if (inherited?.choices.size) {
		const history = before.history;
		requireHistory(history && before.catalog && input.templateAuthority && templateCurrent(), 'Historical template defaults need a ready History owner and authoritative template. Repair or explicitly create this note without history defaults.');
		const mappings = new Map(inherited.rows.filter(row => inherited.choices.has(row.key)).map(row => [row.key, historyAutomaticMappings(row, complete, null, before.catalog!, history.registry)]));
		const proposal = await prepareHistoryOperation({ owner: history.owner, path: finalPath, source: complete, document: null,
			catalog: before.catalog, registry: history.registry, chronology: { owner: history.owner, projects: [], events: [] },
			operation: historyConfigurationOperation(inherited.rows, inherited.choices, null, mappings), operationId: newHistoryId('operation'), now: new Date().toISOString() });
		requireHistory(proposal, 'Requested template defaults were not initialized.');
		proposal.document.templateOrigin = { sourcePathAtCreation: input.templateAuthority.sourcePath, sourceDigest: await historyDigest(input.parsedTemplate!.content) };
		return history.storage.create(history.owner, finalPath, proposal, () => scopeStillValid() && extraGuard() && templateCurrent(), validate);
	}
	return createFileViaTemporaryRename(app, {
		destinationPath: destination, finalPath, content: complete, pendingPrefix: 'saga_lore_pending',
		unavailableMessage: 'Obsidian did not expose the temporary lore file. Creation was cancelled.', validateBeforeRename: validate,
	});
}

/** Selected-text entry point keeps its existing manuscript/selection validation. */
export async function createLoreNote(app: App, index: EffectiveLoreIndex, input: LoreCreateInput,
	current: () => LoreCreationContext): Promise<TFile> {
	return createLoreInScope(app, index, { ...input, projectId: input.invocation.projectId, loreRoot: input.invocation.loreRoot }, current, () => {
		const state = current(); return invocationStillValid(input.invocation, state.project, state.scope, state.manuscriptRoot ?? null, input.destination, input.destinationPath, app);
	});
}

export async function createAndLinkLoreNote(app: App, index: EffectiveLoreIndex, input: LoreCreateInput,
	current: () => LoreCreationContext,
	pathQualified: boolean): Promise<LoreCreationResult> {
	currentLoreSelection(input.invocation);
	const file = await createLoreNote(app, index, input, current);
	try {
		return { file, linkApplied: linkCreatedLore(input.invocation, file, pathQualified) };
	} catch (error) {
		return { file, linkApplied: false, linkError: error instanceof Error ? error : new Error('The source selection could not be linked.') };
	}
}
