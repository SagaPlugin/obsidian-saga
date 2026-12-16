import { getFrontMatterInfo, MarkdownView, parseYaml, TFile, TFolder } from 'obsidian';
import type { App } from 'obsidian';
import { formatSagaBookValue, parseSagaBookValue } from './lore-book-values';
import { assertOnlyPropertyChanged } from '../shared/frontmatter-property';

export const SAGA_BOOKS_PROPERTY = 'saga-books';

export type SagaBooksInspectionKind = 'missing' | 'valid' | 'malformed' | 'conflicting';

export interface SagaBooksInspection {
	kind: SagaBooksInspectionKind;
	message?: string;
}

export interface ContentEdit {
	from: number;
	to: number;
	text: string;
}

export interface PreparedLoreContent {
	inspection: SagaBooksInspection;
	content: string;
	edit?: ContentEdit;
}

export interface SafeLoreEdit { content: string; edit: ContentEdit; }

type YamlParser = (yaml: string) => unknown;

function isRecord(value: unknown): value is Record<string, unknown> {
	return !!value && typeof value === 'object' && !Array.isArray(value);
}

function validStableProjectId(value: string): boolean {
	return /^[a-z0-9][a-z0-9_-]*$/iu.test(value);
}

/** Strict Stage 9 subset of the TODO 22 applicability contract. */
export function prepareSagaBooksContent(
	content: string,
	projectId: string,
	parse: YamlParser = parseYaml,
	projectName?: string,
): PreparedLoreContent {
	if (!validStableProjectId(projectId)) throw new Error('The originating project ID is invalid.');
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) {
		return { inspection: { kind: 'malformed', message: 'Frontmatter opening has no valid closing delimiter.' }, content };
	}
	let frontmatter: unknown = {};
	if (info.exists) {
		try { frontmatter = parse(info.frontmatter); }
		catch (error) {
			return { inspection: { kind: 'malformed', message: `Frontmatter cannot be parsed: ${error instanceof Error ? error.message : 'invalid YAML'}.` }, content };
		}
		if (frontmatter === null || frontmatter === undefined) frontmatter = {};
		if (!isRecord(frontmatter)) return { inspection: { kind: 'malformed', message: 'Frontmatter must be a YAML mapping.' }, content };
	}
	const record = frontmatter as Record<string, unknown>;
	if (Object.prototype.hasOwnProperty.call(record, SAGA_BOOKS_PROPERTY)) {
		const value = record[SAGA_BOOKS_PROPERTY];
		if (!Array.isArray(value) || value.some(item => parseSagaBookValue(item) === null)) {
			return { inspection: { kind: 'malformed', message: `${SAGA_BOOKS_PROPERTY} must be a YAML list of stable project IDs.` }, content };
		}
		const ids = new Set(value.map(item => parseSagaBookValue(item)));
		if (!ids.size) return { inspection: { kind: 'conflicting', message: `${SAGA_BOOKS_PROPERTY} is an explicit empty list, which would become series-wide.` }, content };
		if (ids.size !== 1 || !ids.has(projectId)) {
			return { inspection: { kind: 'conflicting', message: `${SAGA_BOOKS_PROPERTY} does not exclusively identify the originating project.` }, content };
		}
		return { inspection: { kind: 'valid' }, content };
	}

	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const displayValue = projectName ? JSON.stringify(formatSagaBookValue({ name: projectName, id: projectId })) : projectId;
	let edit: ContentEdit;
	if (info.exists) {
		const leading = info.to > 0 && !content.slice(0, info.to).endsWith('\n') ? eol : '';
		edit = { from: info.to, to: info.to, text: `${leading}${SAGA_BOOKS_PROPERTY}:${eol}  - ${displayValue}${eol}` };
		// A property added at the margin is invalid YAML below a flow or indented mapping. Thrown, not reported as
		// malformed: conversion lists it as a blocker, and indexing marks the note with this reason.
		assertOnlyPropertyChanged(content, content.slice(0, edit.from) + edit.text + content.slice(edit.to), edit.text,
			key => key === SAGA_BOOKS_PROPERTY, SAGA_BOOKS_PROPERTY);
	} else {
		edit = { from: 0, to: 0, text: `---${eol}${SAGA_BOOKS_PROPERTY}:${eol}  - ${displayValue}${eol}---${eol}` };
	}
	return {
		inspection: { kind: 'missing' },
		content: content.slice(0, edit.from) + edit.text + content.slice(edit.to),
		edit,
	};
}

interface PreparationTask {
	file: TFile;
	source: string;
	prepared: PreparedLoreContent;
	views: MarkdownView[];
}

export interface LorePreparationResult {
	inspectedPaths: string[];
	initializedPaths: string[];
}

export class LorePreparationError extends Error {
	constructor(message: string, public readonly affectedPaths: string[], public readonly initializedPaths: string[] = []) {
		super(message);
		this.name = 'LorePreparationError';
	}
}

/**
 * Preflights an entire standalone lore tree, then initializes only missing
 * applicability. Open native buffers remain authoritative and are saved through
 * their MarkdownView; closed notes use Vault.process with a concurrency check.
 */
export class LoreApplicabilityPreparation {
	private mutating = new Set<string>();
	private changes = new WeakMap<TFile, number>();
	private structureEpoch = 0;
	constructor(private app: App) {}
	isMutating(path: string): boolean { return this.mutating.has(path); }
	changed(file: TFile): void { this.changes.set(file, (this.changes.get(file) ?? 0) + 1); }
	structuralChange(): void { this.structureEpoch++; }

	/** Stage 10 standalone maintenance uses the same authoritative editor/file route. */
	async initializeMissing(file: TFile, projectId: string, canProceed: () => boolean = () => true, projectName?: string): Promise<boolean> {
		const views = this.nativeViews(file);
		const source = await this.authoritativeContent(file, views);
		if (!canProceed()) return false;
		const prepared = prepareSagaBooksContent(source, projectId, parseYaml, projectName);
		if (prepared.inspection.kind !== 'missing') return false;
		await this.apply({ file, source, prepared, views }, projectId);
		return true;
	}

	async readAuthoritative(file: TFile): Promise<string> {
		return this.authoritativeContent(file, this.nativeViews(file));
	}
	/** Narrow capture/flush boundary for explicit History operations. Never forces an unchanged setViewData. */
	async captureForHistory(file: TFile, canProceed: () => boolean, watchStructure = true): Promise<{ content: string; stored: string; valid: () => boolean }> {
		const views = this.nativeViews(file), content = await this.authoritativeContent(file, views), path = file.path;
		const validViews = () => canProceed() && file.path === path && this.app.vault.getAbstractFileByPath(path) === file
			&& this.nativeViews(file).length === views.length && views.every(view => this.nativeViews(file).includes(view) && view.getViewData() === content);
		if (!validViews()) throw new Error('History capture changed before saving.');
		for (const view of views) { await view.save(); if (!validViews()) throw new Error('Native buffers changed while saving History capture.'); }
		const stored = await this.app.vault.read(file);
		if (!validViews() || stored !== content) throw new Error('History capture is not complete: disk and every native buffer must agree.');
		const guard = this.guardAuthoritative(file, content, watchStructure);
		return { content, stored, valid: () => validViews() && guard() };
	}
	/** Synchronous final guard for a previously read authoritative note, including unsaved native splits. */
	guardAuthoritative(file: TFile, content: string, watchStructure = true): () => boolean {
		const views = this.nativeViews(file), path = file.path, mtime = file.stat?.mtime, size = file.stat?.size, version = this.changes.get(file), structureEpoch = this.structureEpoch;
		return () => {
			if (watchStructure && this.structureEpoch !== structureEpoch || this.changes.get(file) !== version || file.path !== path || this.app.vault.getAbstractFileByPath(path) !== file) return false;
			const now = this.nativeViews(file);
			if (now.length !== views.length || now.some(view => !views.includes(view))) return false;
			return views.length ? views.every(view => view.getViewData() === content) : this.changes.get(file) === version && file.stat?.mtime === mtime && file.stat?.size === size;
		};
	}

	/** Exact guarded reversal for a cross-file action; never overwrites a later author edit. */
	async restoreExact(file: TFile, before: string, after: string, storedBefore: string): Promise<void> {
		const views = this.nativeViews(file);
		const path = file.path, stored = await this.app.vault.read(file);
		const valid = () => file.path === path && this.app.vault.getAbstractFileByPath(path) === file
			&& this.nativeViews(file).length === views.length && views.every(view => this.nativeViews(file).includes(view) && [before, after].includes(view.getViewData()));
		if (!valid() || ![before, after, storedBefore].includes(stored)) throw new Error(`${file.path} changed during rollback; review both versions.`);
		for (const view of views) {
			if (!valid()) throw new Error('Native rollback views changed.');
			if (view.getViewData() !== before) view.setViewData(before, false);
			if (view.getViewData() !== before) throw new Error('Native view rejected exact rollback.');
		}
		for (const view of views) { if (!valid()) throw new Error('Native rollback changed.'); await view.save(); }
		await this.app.vault.process(file, observed => {
			if (!valid() || observed !== before && observed !== after && observed !== storedBefore) throw new Error(`${file.path} has a conflicting stored version during rollback.`);
			return storedBefore;
		});
		if (!valid() || views.some(view => view.getViewData() !== before) || await this.app.vault.read(file) !== storedBefore) throw new Error('Exact rollback did not verify.');
	}

	/** One safe native-editor/closed-file route for explicit lore metadata edits. */
	async editFile(file: TFile, build: (source: string) => SafeLoreEdit | null,
		canProceed: () => boolean = () => true): Promise<boolean> {
		const path = file.path;
		const current = () => canProceed() && file.path === path;
		const views = this.nativeViews(file);
		const source = await this.authoritativeContent(file, views);
		if (!current()) return false;
		const change = build(source);
		if (!change) return false;
		await this.applyContentEdit(file, views, source, change, current);
		return true;
	}

	async prepare(rootPath: string, projectId: string, projectName?: string): Promise<LorePreparationResult> {
		const root = rootPath === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(rootPath);
		if (!(root instanceof TFolder)) throw new LorePreparationError(`${rootPath} is missing or is not a folder.`, [rootPath]);
		const files = this.markdownDescendants(root);
		const tasks: PreparationTask[] = [];
		const blockers: string[] = [];
		for (const file of files) {
			try {
				const views = this.nativeViews(file);
				const source = await this.authoritativeContent(file, views);
				const prepared = prepareSagaBooksContent(source, projectId, parseYaml, projectName);
				if (prepared.inspection.kind === 'malformed' || prepared.inspection.kind === 'conflicting') {
					blockers.push(`${file.path}: ${prepared.inspection.message ?? 'invalid applicability metadata'}`);
				} else tasks.push({ file, source, prepared, views });
			} catch (error) {
				blockers.push(`${file.path}: ${error instanceof Error ? error.message : 'could not read the note'}`);
			}
		}
		if (blockers.length) {
			throw new LorePreparationError(`Series conversion was not started. Fix these lore notes:\n${blockers.join('\n')}`, blockers.map(item => item.slice(0, item.indexOf(':'))));
		}

		const initializedPaths: string[] = [];
		for (const task of tasks.filter(candidate => candidate.prepared.inspection.kind === 'missing')) {
			try {
				await this.apply(task, projectId);
				initializedPaths.push(task.file.path);
			} catch (error) {
				const completed = initializedPaths.length ? ` Metadata was already initialized in: ${initializedPaths.join(', ')}.` : '';
				throw new LorePreparationError(
					`Could not prepare ${task.file.path}: ${error instanceof Error ? error.message : 'write failed'}. Project ownership was not changed.${completed}`,
					[task.file.path],
					initializedPaths,
				);
			}
		}
		return { inspectedPaths: files.map(file => file.path), initializedPaths };
	}

	private markdownDescendants(root: TFolder): TFile[] {
		const files: TFile[] = [];
		const visit = (folder: TFolder): void => {
			for (const child of folder.children) {
				if (child instanceof TFolder) visit(child);
				else if (child instanceof TFile && child.extension.toLocaleLowerCase() === 'md') files.push(child);
			}
		};
		visit(root);
		return files.sort((left, right) => left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' }));
	}

	private nativeViews(file: TFile): MarkdownView[] {
		return this.app.workspace.getLeavesOfType('markdown').flatMap(leaf => {
			const view = leaf.view;
			return view instanceof MarkdownView && view.file?.path === file.path ? [view] : [];
		});
	}

	private async authoritativeContent(file: TFile, views: MarkdownView[]): Promise<string> {
		if (!views.length) return this.app.vault.read(file);
		const contents = views.map(view => view.getViewData());
		const source = contents[0];
		if (source === undefined || contents.some(content => content !== source)) {
			throw new Error('open editor views contain different unsaved content; reconcile them before conversion');
		}
		return source;
	}

	private async apply(task: PreparationTask, projectId: string): Promise<void> {
		const edit = task.prepared.edit;
		if (!edit) return;
		await this.applyContentEdit(task.file, task.views, task.source,
			{ content: task.prepared.content, edit });
		const saved = await this.app.vault.read(task.file);
		const verified = prepareSagaBooksContent(saved, projectId);
		if (verified.inspection.kind !== 'valid') throw new Error('the saved applicability metadata could not be verified');
	}

	private async applyContentEdit(file: TFile, views: MarkdownView[], source: string, change: SafeLoreEdit, canProceed: () => boolean = () => true): Promise<void> {
		const { content } = change;
		const stillCurrent = (): boolean => {
			const currentViews = this.nativeViews(file);
			return canProceed() && currentViews.length === views.length && currentViews.every(view => views.includes(view));
		};
		if (!stillCurrent()) throw new Error('The lore edit was cancelled or its open views changed.');
		if (views.length) {
			for (const view of views) {
				if (view.file?.path !== file.path || view.getViewData() !== source) throw new Error('the open editor changed after preflight');
			}
			for (const view of views) {
				// The same public route used by native Properties: updates the active
				// reading/source mode and Properties together. In source mode clear=false
				// applies a diff with Obsidian's "set" transaction, retaining editor history
				// and avoiding Live Preview's cursor-dependent hidden-YAML input guard.
				this.mutating.add(file.path);
				try { view.setViewData(content, false); }
				finally { this.mutating.delete(file.path); }
				if (view.getViewData().replace(/\r\n/gu, '\n') !== content.replace(/\r\n/gu, '\n')) {
					throw new Error('the native view did not apply the requested metadata change; review the note before retrying');
				}
			}
			for (const view of views) await view.save();
		} else {
			await this.app.vault.process(file, current => {
				if (!stillCurrent() || current !== source) throw new Error('the file changed after preflight');
				return content;
			});
		}
	}
}
