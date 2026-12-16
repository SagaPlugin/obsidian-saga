import { MarkdownView, Notice, TFile, type Editor } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { get } from 'svelte/store';
import type SagaPlugin from '../../main';
import { splitFrontmatter } from '../../analysis/analysis-cache';
import { editorRangeForSnapshotOffsets, snapshotOffsetForEditorPosition } from './lore-link-documents';
import { existingLinkRegions } from './lore-link-occurrences';
import type { LoreLinkInspection, LoreLinkIssue } from './lore-linker';
import { ambiguousLinkMessage, isAmbiguousLink, type LinkOccurrence } from './lore-link-matcher';
import type { LinkExclusion } from './lore-link-exclusions';
import { activeNotePathStore, selectedFolderPathStore } from '../../core/store';

export type InternalLinksMode = 'active' | 'issues' | 'excluded';
const PANEL_CONTENT_REFRESH_MS = 1000;

export interface LinkOccurrenceLocator {
	readonly path: string;
	readonly snapshotId: number;
	readonly from: number;
	readonly to: number;
	readonly text: string;
	readonly kind: LinkOccurrence['kind'];
}

export interface InspectedLinkFile {
	readonly path: string;
	readonly inspection?: LoreLinkInspection;
	readonly error?: string;
}

export interface LinkPointerCapture {
	readonly view: EditorView;
	readonly path: string;
	readonly manuscript: boolean;
	readonly position: number;
	readonly source: string;
	readonly occurrence: LinkOccurrence;
	readonly capturedAt: number;
}

export interface ActiveLinkOccurrence {
	readonly occurrence: LinkOccurrence;
	readonly inspection: LoreLinkInspection;
	readonly locator: LinkOccurrenceLocator;
}

export interface ActiveLinkTargetGroup {
	readonly target: string;
	readonly occurrences: readonly ActiveLinkOccurrence[];
}

export interface ActiveLinkFolderGroup {
	readonly folder: string;
	readonly targets: readonly ActiveLinkTargetGroup[];
}

export interface InternalLinkIssueItem {
	readonly path: string;
	readonly message: string;
	readonly kind: LoreLinkIssue['kind'] | 'inspection';
	readonly occurrence?: LinkOccurrence;
	readonly inspection?: LoreLinkInspection;
	readonly locator?: LinkOccurrenceLocator;
	readonly target?: string;
}

function finish<T>(iterator: Generator<void, T>): T {
	let step = iterator.next();
	while (!step.done) step = iterator.next();
	return step.value;
}

/** Shared Stage 12 parser hit-test. The returned range belongs only to `source`. */
export function linkAtPosition(source: string, path: string, position: number): LinkOccurrence | null {
	if (position < 0 || position > source.length) return null;
	const lineFrom = source.lastIndexOf('\n', Math.max(0, position - 1)) + 1;
	const nextBreak = source.indexOf('\n', position), lineTo = nextBreak < 0 ? source.length : nextBreak;
	const region = finish(existingLinkRegions(source.slice(lineFrom, lineTo), path)).find(item => item.occurrence?.kind === 'link'
		&& item.from <= position - lineFrom && position - lineFrom < item.to);
	if (region?.occurrence) return { ...region.occurrence, from: region.occurrence.from + lineFrom, to: region.occurrence.to + lineFrom };
	// Reference-style Markdown links need definitions elsewhere in the document.
	if (!source.slice(lineFrom, lineTo).includes('[')) return null;
	return finish(existingLinkRegions(source, path)).find(item => item.occurrence?.kind === 'link'
		&& item.from <= position && position < item.to)?.occurrence ?? null;
}

export function occurrenceLocator(inspection: LoreLinkInspection, occurrence: LinkOccurrence): LinkOccurrenceLocator {
	return { path: inspection.snapshot.path, snapshotId: occurrence.snapshotId ?? -1,
		from: occurrence.from, to: occurrence.to, text: occurrence.text, kind: occurrence.kind };
}

export function sameOccurrence(left: LinkOccurrenceLocator | null | undefined,
	right: LinkOccurrenceLocator | null | undefined): boolean {
	return !!left && !!right && left.path === right.path && left.from === right.from && left.to === right.to
		&& left.text === right.text && left.kind === right.kind;
}

export function visibleLinkText(occurrence: LinkOccurrence): string {
	if (occurrence.kind !== 'link') return occurrence.text;
	if (occurrence.displayText !== undefined) return occurrence.displayText;
	if (occurrence.format === 'markdown') return occurrence.text;
	const inner = occurrence.text.slice(2, -2), pipe = inner.indexOf('|');
	return pipe < 0 ? inner : inner.slice(pipe + 1);
}

/** The visible prose range inside a link, or the complete range for a conflict. */
export function occurrenceDisplayRange(occurrence: LinkOccurrence): { from: number; to: number } {
	if (occurrence.kind !== 'link') return { from: occurrence.from, to: occurrence.to };
	if (occurrence.format === 'wiki') {
		const inner = occurrence.text.slice(2, -2), pipe = inner.indexOf('|');
		const relativeFrom = 2 + (pipe < 0 ? inner.slice(0, inner.indexOf('#') < 0 ? inner.length : inner.indexOf('#')).lastIndexOf('/') + 1 : pipe + 1);
		return { from: occurrence.from + relativeFrom, to: occurrence.to - 2 };
	}
	const display = occurrence.displayText ?? '';
	const relativeFrom = occurrence.text.indexOf(display, occurrence.text.startsWith('!') ? 2 : 1);
	return relativeFrom < 0
		? { from: occurrence.from, to: occurrence.to }
		: { from: occurrence.from + relativeFrom, to: occurrence.from + relativeFrom + display.length };
}

export function centeredScrollTop(scrollTop: number, viewportTop: number, viewportHeight: number,
	targetTop: number, targetBottom: number): number {
	return Math.max(0, scrollTop + (targetTop + targetBottom) / 2 - (viewportTop + viewportHeight / 2));
}

/** A context line split around its occurrence, so the panel can mark the wording; the parts join to the plain line. */
export interface ContextParts { readonly before: string; readonly current: string; readonly after: string }
const joinParts = (parts: ContextParts): string => `${parts.before}${parts.current}${parts.after}`;

export function occurrenceContextParts(source: string, occurrence: LinkOccurrence, radius = 48): ContextParts {
	const before = source.slice(Math.max(0, occurrence.from - radius), occurrence.from).replace(/\s+/gu, ' ').trimStart();
	const current = visibleLinkText(occurrence).replace(/\s+/gu, ' ');
	const after = source.slice(occurrence.to, Math.min(source.length, occurrence.to + radius)).replace(/\s+/gu, ' ').trimEnd();
	return { before: `${occurrence.from > radius ? '...' : ''}${before}${before ? ' ' : ''}`, current,
		after: `${after ? ` ${after}` : ''}${occurrence.to + radius < source.length ? '...' : ''}` };
}

export function occurrenceContext(source: string, occurrence: LinkOccurrence, radius = 48): string {
	return joinParts(occurrenceContextParts(source, occurrence, radius));
}

/** Folder headings are relative to the selected manuscript folder, never per-file headings. */
export function nestedFolderGroup(path: string, selectedFolder: string): string {
	const parent = path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
	const root = selectedFolder === '/' ? '' : selectedFolder.replace(/^\/+|\/+$/gu, '');
	if (!root) return parent;
	if (parent === root) return '';
	return parent.startsWith(`${root}/`) ? parent.slice(root.length + 1) : parent;
}

export function activeLinkGroups(files: readonly InspectedLinkFile[], manuscript: boolean,
	selectedFolder: string): ActiveLinkFolderGroup[] {
	const folders = new Map<string, Map<string, ActiveLinkOccurrence[]>>();
	for (const file of files) {
		if (!file.inspection) continue;
		const folder = manuscript ? nestedFolderGroup(file.path, selectedFolder) : '';
		const targets = folders.get(folder) ?? new Map<string, ActiveLinkOccurrence[]>();
		folders.set(folder, targets);
		for (const occurrence of file.inspection.plan.occurrences) {
			if (occurrence.kind !== 'link' || !occurrence.target) continue;
			const values = targets.get(occurrence.target) ?? [];
			values.push({ occurrence, inspection: file.inspection, locator: occurrenceLocator(file.inspection, occurrence) });
			targets.set(occurrence.target, values);
		}
	}
	return [...folders].sort(([left], [right]) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' }))
		.map(([folder, targets]) => ({ folder, targets: [...targets].sort(([left], [right]) => left.localeCompare(right, undefined,
			{ numeric: true, sensitivity: 'base' })).map(([target, occurrences]) => ({ target, occurrences })) }))
		.filter(group => group.targets.length > 0);
}

/** Snapshot-relative identity of one exclusion marker; re-inspected before any action. */
export interface ExclusionLocator {
	readonly path: string;
	readonly from: number;
	readonly markerFrom: number;
	readonly to: number;
	readonly text: string;
}

export interface ExcludedOccurrence {
	readonly exclusion: LinkExclusion;
	readonly inspection: LoreLinkInspection;
	readonly locator: ExclusionLocator;
}

/** Kept-unlinked occurrences of the active view, in file order (inert markers included for cleanup). */
export function excludedOccurrences(files: readonly InspectedLinkFile[]): ExcludedOccurrence[] {
	return files.flatMap(file => file.inspection?.plan.exclusions?.map(exclusion => ({ exclusion, inspection: file.inspection!,
		locator: { path: file.path, from: exclusion.from, markerFrom: exclusion.markerFrom, to: exclusion.to, text: exclusion.text } })) ?? []);
}

/** Context around an excluded occurrence, showing only its visible wording. */
export function exclusionContextParts(source: string, exclusion: LinkExclusion, radius = 48): ContextParts {
	const before = source.slice(Math.max(0, exclusion.from - radius), exclusion.from).replace(/\s+/gu, ' ').trimStart();
	const current = source.slice(exclusion.from, exclusion.markerFrom).replace(/\s+/gu, ' ');
	const after = source.slice(exclusion.to, Math.min(source.length, exclusion.to + radius)).replace(/\s+/gu, ' ').trimEnd();
	return { before: `${exclusion.from > radius ? '...' : ''}${before}`, current, after: `${after}${exclusion.to + radius < source.length ? '...' : ''}` };
}

export function exclusionContext(source: string, exclusion: LinkExclusion, radius = 48): string {
	return joinParts(exclusionContextParts(source, exclusion, radius));
}

/** What Clear Lore links removes from one inspected file, and how many of its Lore links it keeps. */
export interface ClearableLinks { readonly links: readonly LinkOccurrence[]; readonly kept: number }

/**
 * The body Lore links of one inspection: resolved wikilinks and Markdown links (never embeds) whose target is a note
 * of the effective Lore index, outside frontmatter. An unlabelled wikilink with a heading or block target is kept,
 * because removing its markup would not keep its visible wording exactly.
 */
export function clearableLoreLinks(inspection: LoreLinkInspection, isLore: (path: string) => boolean): ClearableLinks {
	const bodyFrom = splitFrontmatter(inspection.snapshot.content).frontmatter.length;
	const links: LinkOccurrence[] = [];
	let kept = 0;
	for (const occurrence of inspection.plan.occurrences) {
		if (occurrence.kind !== 'link' || !occurrence.target || occurrence.from < bodyFrom || !isLore(occurrence.target)) continue;
		if (occurrence.format === 'wiki' && !occurrence.text.includes('|') && /[#^]/u.test(occurrence.text)) { kept++; continue; }
		links.push(occurrence);
	}
	return { links, kept };
}

export interface ClearLinksFile { readonly path: string; readonly links: readonly LinkOccurrence[] }
/** The reviewed Clear Lore links scope: exactly what the confirmation names. */
export interface ClearLinksPlan {
	readonly paths: readonly string[];
	readonly files: readonly ClearLinksFile[];
	readonly count: number;
	/** Lore links kept because their visible wording cannot be kept exactly. */
	readonly kept: number;
	/** Notes that could not be inspected (busy, loading or in two editors). */
	readonly unavailable: number;
}
export interface ClearLinksResult { readonly removed: number; readonly files: number; readonly changed: number; readonly error?: string }

const sameLinks = (left: readonly LinkOccurrence[], right: readonly LinkOccurrence[]): boolean =>
	left.length === right.length && left.every((link, index) => link.from === right[index]!.from && link.to === right[index]!.to && link.text === right[index]!.text);

function issueIdentity(issue: InternalLinkIssueItem): string {
	const occurrence = issue.occurrence;
	return occurrence
		? JSON.stringify([issue.path, issue.kind, issue.target, occurrence.from, occurrence.to, occurrence.text, occurrence.kind])
		: JSON.stringify([issue.path, issue.kind, issue.message, issue.target]);
}

export function internalLinkIssues(files: readonly InspectedLinkFile[], recorded: readonly LoreLinkIssue[]): InternalLinkIssueItem[] {
	const issues: InternalLinkIssueItem[] = [];
	const freshlyInspected = new Set<string>();
	for (const file of files) {
		if (file.error) issues.push({ path: file.path, kind: 'inspection', message: file.error });
		if (!file.inspection) continue;
		freshlyInspected.add(file.path);
		for (const occurrence of file.inspection.plan.occurrences) {
			const ambiguous = isAmbiguousLink(occurrence);
			if (occurrence.covered || (occurrence.kind !== 'conflict' && !occurrence.failure && !ambiguous)) continue;
			issues.push({ path: file.path, kind: occurrence.failure ? 'failure' : ambiguous ? 'ambiguous-link' : 'conflict', occurrence,
				inspection: file.inspection, locator: occurrenceLocator(file.inspection, occurrence),
				message: occurrence.failure ?? (ambiguous ? ambiguousLinkMessage(occurrence) : `Choose a lore target for "${occurrence.text}".`) });
		}
	}
	// A successful live inspection supersedes snapshot-bound job occurrences.
	// Keep record-only failures (notably applicability writes) until Stage 12
	// replaces them, but never present stale offsets beside a fresh document.
	for (const issue of recorded) if (!issue.occurrence || !freshlyInspected.has(issue.path)) issues.push({ ...issue });
	const unique = new Map<string, InternalLinkIssueItem>();
	for (const issue of issues) if (!unique.has(issueIdentity(issue))) unique.set(issueIdentity(issue), issue);
	return [...unique.values()].sort((left, right) => left.path.localeCompare(right.path, undefined,
		{ numeric: true, sensitivity: 'base' }) || (left.occurrence?.from ?? -1) - (right.occurrence?.from ?? -1));
}

/**
 * Live Stage 13 consumer. It owns presentation cache/invalidation only; Stage 12
 * remains the source of snapshots, scanning, edits, preferences and job state.
 */
export class InternalLinksController {
	private files = new Map<string, InspectedLinkFile>();
	private listeners = new Set<() => void>();
	private cleanup: (() => void)[] = [];
	private paths: string[] = [];
	private dirty = new Set<string>();
	private timer: number | undefined;
	private refreshEpoch = 0;
	private running = false;
	private connected = false;
	private disposed = false;
	private nativePointer: LinkPointerCapture | null = null;
	mode: InternalLinksMode = 'active';
	selected: LinkOccurrenceLocator | null = null;
	loading = false;

	constructor(private plugin: SagaPlugin) {}

	get currentFiles(): readonly InspectedLinkFile[] {
		return this.paths.map(path => this.files.get(path) ?? { path });
	}
	get isManuscript(): boolean { return this.plugin.analysis.isManuscript; }
	get selectedFolder(): string { return get(selectedFolderPathStore); }

	connect(listener: () => void): () => void {
		this.listeners.add(listener);
		if (!this.connected) {
			this.connected = true;
			this.cleanup.push(this.plugin.analysis.subscribe(() => this.syncScope()));
			this.cleanup.push(this.plugin.analysis.subscribeSurface(() => this.syncScope(true)));
			this.cleanup.push(this.plugin.loreLinker.subscribe(paths => this.linkerChanged(paths)));
			// A note created, deleted or renamed elsewhere can make a link by name ambiguous, or settle it.
			const vault = this.plugin.app.vault;
			const refs = [vault.on('create', file => this.namesChanged([file.path])), vault.on('delete', file => this.namesChanged([file.path])),
				vault.on('rename', (file, oldPath) => this.namesChanged([file.path, oldPath]))];
			this.cleanup.push(() => { for (const ref of refs) vault.offref(ref); });
			this.syncScope(true);
		}
		listener();
		return () => {
			this.listeners.delete(listener);
			if (!this.listeners.size) this.disconnect();
		};
	}

	setMode(mode: InternalLinksMode): void { this.mode = mode; this.emit(); }
	select(locator: LinkOccurrenceLocator | null): void { this.selected = locator; this.mode = 'active'; this.emit(); }

	capturePointer(view: EditorView, path: string, manuscript: boolean, position: number | null): LinkPointerCapture | null {
		if (position === null || !this.plugin.analysis.includesPath(path)) {
			if (!manuscript) this.nativePointer = null;
			return null;
		}
		const source = view.state.doc.toString(), occurrence = linkAtPosition(source, path, position);
		const capture = occurrence ? { view, path, manuscript, position, source, occurrence, capturedAt: Date.now() } : null;
		if (!manuscript) this.nativePointer = capture;
		return capture;
	}

	nativeCapture(file: TFile, editor: Editor): LinkPointerCapture | null {
		const capture = this.nativePointer;
		this.nativePointer = null;
		if (!capture || capture.manuscript || capture.path !== file.path || Date.now() - capture.capturedAt > 1500
			|| capture.view.state.doc.toString() !== capture.source || !this.plugin.analysis.ownsEditor(capture.view, false)) return null;
		const ownsView = this.plugin.app.workspace.getLeavesOfType('markdown').some(leaf => leaf.view instanceof MarkdownView
			&& leaf.view.file === file && leaf.view.editor === editor && leaf.view.containerEl.contains(capture.view.dom));
		return ownsView ? capture : null;
	}

	async openPointer(capture: LinkPointerCapture): Promise<void> {
		const resolved = await this.inspectPointer(capture);
		if (!resolved.occurrence.target) throw new Error('That link target could not be resolved.');
		await this.openTarget(resolved.occurrence.target);
	}

	async reviewPointer(capture: LinkPointerCapture): Promise<LinkOccurrenceLocator> {
		const resolved = await this.inspectPointer(capture);
		const locator = occurrenceLocator(resolved.inspection, resolved.occurrence);
		this.files.set(capture.path, { path: capture.path, inspection: resolved.inspection });
		this.select(locator);
		return locator;
	}

	async openOccurrence(locator: LinkOccurrenceLocator): Promise<void> {
		const { occurrence } = await this.reinspect(locator, item => item.kind === 'link');
		if (!occurrence.target) throw new Error('That link target could not be resolved.');
		await this.openTarget(occurrence.target);
	}
	async openPath(path: string): Promise<void> { await this.openTarget(path); }

	async navigateOccurrence(locator: LinkOccurrenceLocator, toggle = false): Promise<void> {
		if (toggle && sameOccurrence(this.selected, locator)) {
			const cached = this.files.get(locator.path)?.inspection;
			if (cached) this.collapseSelection(cached);
			this.selected = null;
			this.emit();
			return;
		}
		const resolved = await this.navigationOccurrence(locator);
		await this.focusOccurrence(resolved.inspection, resolved.occurrence);
		this.selected = locator;
		this.emit();
	}

	/** `keepUnlinked` also excludes this one occurrence from future linking. */
	async unlink(locator: LinkOccurrenceLocator, keepUnlinked = false): Promise<void> {
		const { inspection, occurrence } = await this.reinspect(locator, item => item.kind === 'link');
		await this.plugin.loreLinker.editOccurrence(inspection, occurrence, null, keepUnlinked);
		this.clearIfSelected(locator, inspection);
		this.schedule([locator.path], 0);
	}

	/** Whether an active-view scan owns the single job (Clear Lore links waits for it). */
	get manualScanRunning(): boolean {
		const progress = this.plugin.loreLinker.job.progress;
		return progress.mode === 'manual' && ['running', 'waiting', 'paused'].includes(progress.status);
	}

	/** Freshly inspects every note of the active view and lists its body Lore links, for the confirmation. Edits nothing. */
	async prepareClearLinks(): Promise<ClearLinksPlan> {
		if (this.manualScanRunning) throw new Error('Wait for the active-view scan to finish, or cancel it.');
		const paths = this.clearScope(), files: ClearLinksFile[] = [];
		let count = 0, kept = 0, unavailable = 0;
		for (const path of paths) {
			let inspection: LoreLinkInspection;
			try { inspection = await this.inspectFile(path, true); } catch { unavailable++; continue; }
			const clearable = clearableLoreLinks(inspection, target => !!this.plugin.loreIndex.get(target));
			kept += clearable.kept;
			if (clearable.links.length) { files.push({ path, links: clearable.links }); count += clearable.links.length; }
		}
		return { paths, files, count, kept, unavailable };
	}

	/**
	 * Removes the confirmed links. The existing session pause comes first, so automatic linking neither runs nor
	 * relinks meanwhile. Each note is re-inspected, and edited only while its Lore links are exactly the confirmed
	 * ones, in one guarded edit with ordinary Unlink semantics; a changed note is left as it is.
	 */
	async clearLinks(plan: ClearLinksPlan): Promise<ClearLinksResult> {
		const scope = this.clearScope();
		if (scope.length !== plan.paths.length || scope.some((path, index) => path !== plan.paths[index])) throw new Error('The active view changed. Review again.');
		this.plugin.loreLinker.setAutomaticPaused(true);
		let removed = 0, files = 0, changed = 0, error: string | undefined;
		for (const file of plan.files) {
			try {
				const inspection = await this.inspectFile(file.path, true);
				const links = clearableLoreLinks(inspection, target => !!this.plugin.loreIndex.get(target)).links;
				if (!sameLinks(links, file.links)) { changed++; continue; }
				await this.plugin.loreLinker.unlinkOccurrences(inspection, links);
				removed += links.length; files++;
			} catch (reason) {
				changed++;
				error ??= reason instanceof Error ? reason.message : undefined;
			}
		}
		if (this.selected && plan.files.some(file => file.path === this.selected!.path)) this.selected = null;
		this.schedule(plan.files.map(file => file.path), 0);
		this.emit();
		return { removed, files, changed, ...(error ? { error } : {}) };
	}

	private clearScope(): string[] {
		return this.plugin.analysis.currentPaths().filter(path => this.plugin.isPathInActiveManuscript(path));
	}

	/** Removes one exclusion marker; the wording stays as it is and becomes eligible again. */
	async allowLinking(locator: ExclusionLocator): Promise<void> {
		const { inspection, exclusion } = await this.reinspectExclusion(locator);
		await this.plugin.loreLinker.restoreExclusion(inspection, exclusion);
		this.schedule([locator.path], 0);
	}

	async navigateExclusion(locator: ExclusionLocator): Promise<void> {
		let inspection = this.files.get(locator.path)?.inspection;
		const canProceed = () => this.plugin.analysis.currentPaths().includes(locator.path);
		let exclusion = inspection && await this.plugin.loreLinker.documents.validate(inspection.snapshot, canProceed)
			? inspection.plan.exclusions?.find(item => sameExclusion(item, locator)) : undefined;
		if (!inspection || !exclusion) ({ inspection, exclusion } = await this.reinspectExclusion(locator));
		// A selection over the visible wording only; the marker itself is never selected.
		await this.focusOccurrence(inspection, { path: locator.path, from: exclusion.from,
			to: exclusion.markerFrom, text: exclusion.text, phrase: exclusion.text, candidates: [], kind: 'match' });
	}

	/** Points an ambiguous existing link at the chosen note by its full path; its wording is unchanged. */
	async qualify(locator: LinkOccurrenceLocator, target: string): Promise<void> {
		const { inspection, occurrence } = await this.reinspect(locator, isAmbiguousLink);
		await this.plugin.loreLinker.qualifyLink(inspection, occurrence, target);
		this.clearIfSelected(locator, inspection);
		this.schedule([locator.path], 0);
	}

	async resolve(locator: LinkOccurrenceLocator, target: string, remember: boolean): Promise<void> {
		const { inspection, occurrence } = await this.reinspect(locator, item => item.kind === 'conflict');
		if (remember) await this.plugin.loreLinker.rememberChoice(inspection, occurrence, target);
		await this.plugin.loreLinker.editOccurrence(inspection, occurrence, target);
		this.clearIfSelected(locator, inspection);
		this.schedule([locator.path], 0);
	}

	dispose(): void {
		this.disposed = true;
		this.disconnect();
		this.files.clear(); this.listeners.clear(); this.nativePointer = null; this.selected = null;
	}

	private disconnect(): void {
		if (!this.connected) return;
		this.connected = false;
		for (const cleanup of this.cleanup.splice(0)) cleanup();
		window.clearTimeout(this.timer); this.timer = undefined;
		this.dirty.clear(); ++this.refreshEpoch; this.loading = false;
	}

	private syncScope(force = false): void {
		if (!this.connected || this.disposed) return;
		const next = this.plugin.analysis.currentPaths().filter(path => this.plugin.isPathInActiveManuscript(path));
		const changed = force || next.length !== this.paths.length || next.some((path, index) => path !== this.paths[index]);
		if (!changed) return;
		this.paths = next;
		const retained = new Map<string, InspectedLinkFile>();
		for (const path of next) if (this.files.has(path)) retained.set(path, this.files.get(path)!);
		this.files = retained;
		if (this.selected && !next.includes(this.selected.path)) this.selected = null;
		++this.refreshEpoch;
		this.dirty.clear();
		this.schedule(next, 0);
		this.emit();
	}

	private linkerChanged(paths?: readonly string[]): void {
		if (!this.connected) return;
		const active = paths ? paths.filter(path => this.paths.includes(path)) : this.paths;
		if (active.length) this.schedule(active);
		else if (!paths) this.emit();
	}

	/** Re-inspects only the shown notes holding a link whose last path segment names one of `paths`. */
	private namesChanged(paths: readonly string[]): void {
		if (!this.connected || this.disposed) return;
		const names = new Set(paths.map(linkName));
		const affected = [...this.files.values()].filter(file => file.inspection?.plan.occurrences.some(item =>
			(item.kind === 'link' || item.kind === 'embed') && names.has(linkName(item.phrase)))).map(file => file.path);
		if (affected.length) this.schedule(affected);
	}

	private schedule(paths: readonly string[], delay = PANEL_CONTENT_REFRESH_MS): void {
		if (!this.connected || this.disposed) return;
		for (const path of paths) if (this.paths.includes(path)) this.dirty.add(path);
		if (!this.dirty.size) return;
		++this.refreshEpoch;
		window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => { this.timer = undefined; void this.refresh(); }, delay);
	}

	private async refresh(): Promise<void> {
		if (this.running || !this.connected || this.disposed) return;
		const targets = [...this.dirty]; this.dirty.clear();
		const epoch = this.refreshEpoch;
		this.running = true; this.loading = true;
		if (!this.files.size) this.emit();
		try {
			for (let index = 0; index < targets.length; index++) {
				const path = targets[index]!;
				if (!this.valid(epoch, path)) { this.requeue(targets.slice(index)); break; }
				const file = this.plugin.app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'md') {
					this.files.delete(path); continue;
				}
				try {
					const inspection = await this.plugin.loreLinker.inspect(file, {
						mode: 'manual', valid: () => this.valid(epoch, path), yield: () => this.yield(epoch, path),
					});
					if (inspection && this.valid(epoch, path)) this.files.set(path, { path, inspection });
					else if (!inspection && this.valid(epoch, path)) this.files.set(path, { path,
						error: 'Internal-link inspection is unavailable for the current project configuration.' });
				} catch (error) {
					if (this.valid(epoch, path)) this.files.set(path, { path,
						error: error instanceof Error ? error.message : 'This note could not be inspected.' });
				}
				if (!this.valid(epoch, path)) { this.requeue(targets.slice(index)); break; }
			}
		} finally {
			this.running = false;
			this.loading = false;
			this.emit();
			if (this.dirty.size && this.connected && !this.disposed) {
				window.clearTimeout(this.timer);
				this.timer = window.setTimeout(() => { this.timer = undefined; void this.refresh(); }, 0);
			}
		}
	}

	private valid(epoch: number, path: string): boolean {
		return this.connected && !this.disposed && epoch === this.refreshEpoch && this.paths.includes(path)
			&& this.plugin.analysis.currentPaths().includes(path);
	}

	private requeue(paths: readonly string[]): void {
		for (const path of paths) if (this.paths.includes(path)) this.dirty.add(path);
	}

	private async yield(epoch: number, path: string): Promise<boolean> {
		await new Promise<void>(resolve => window.setTimeout(resolve, 0));
		return this.valid(epoch, path);
	}

	/** `cooperative` yields to the event loop during the scan (for passes over every note of the view). */
	private async inspectFile(path: string, cooperative = false): Promise<LoreLinkInspection> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || !this.plugin.analysis.currentPaths().includes(path)) throw new Error('That link is no longer in the active view.');
		let valid = true;
		const canProceed = () => valid && this.plugin.analysis.currentPaths().includes(path);
		try {
			const inspection = await this.plugin.loreLinker.inspect(file, { mode: 'manual', valid: canProceed,
				yield: async () => {
					if (cooperative) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
					return canProceed();
				} });
			if (!inspection || !await this.plugin.loreLinker.documents.validate(inspection.snapshot, canProceed))
				throw new Error('The active link changed. Refresh the panel and try again.');
			this.files.set(path, { path, inspection });
			return inspection;
		} finally { valid = false; }
	}

	private async reinspect(locator: LinkOccurrenceLocator,
		accept: (occurrence: LinkOccurrence) => boolean): Promise<{ inspection: LoreLinkInspection; occurrence: LinkOccurrence }> {
		const inspection = await this.inspectFile(locator.path);
		const occurrence = inspection.plan.occurrences.find(item => accept(item) && item.from === locator.from
			&& item.to === locator.to && item.text === locator.text);
		if (!occurrence) throw new Error('This occurrence changed. Review the refreshed panel before acting.');
		return { inspection, occurrence };
	}

	private async reinspectExclusion(locator: ExclusionLocator): Promise<{ inspection: LoreLinkInspection; exclusion: LinkExclusion }> {
		const inspection = await this.inspectFile(locator.path);
		const exclusion = inspection.plan.exclusions?.find(item => sameExclusion(item, locator));
		if (!exclusion) throw new Error('This occurrence changed. Review the refreshed panel before acting.');
		return { inspection, exclusion };
	}

	private async navigationOccurrence(locator: LinkOccurrenceLocator): Promise<{ inspection: LoreLinkInspection; occurrence: LinkOccurrence }> {
		const inspection = this.files.get(locator.path)?.inspection;
		if (inspection) {
			const canProceed = () => this.plugin.analysis.currentPaths().includes(locator.path);
			if (await this.plugin.loreLinker.documents.validate(inspection.snapshot, canProceed)) {
				const occurrence = inspection.plan.occurrences.find(item => item.kind === locator.kind && item.from === locator.from
					&& item.to === locator.to && item.text === locator.text);
				if (occurrence) return { inspection, occurrence };
			}
		}
		return this.reinspect(locator, item => item.kind === locator.kind);
	}

	private async inspectPointer(capture: LinkPointerCapture): Promise<{ inspection: LoreLinkInspection; occurrence: LinkOccurrence }> {
		if (!this.plugin.analysis.ownsEditor(capture.view, capture.manuscript, capture.manuscript ? capture.path : undefined)
			|| capture.view.state.doc.toString() !== capture.source) throw new Error('The link changed before the action could run.');
		const inspection = await this.inspectFile(capture.path);
		if (!this.plugin.analysis.ownsEditor(capture.view, capture.manuscript, capture.manuscript ? capture.path : undefined)
			|| capture.view.state.doc.toString() !== capture.source) throw new Error('The link changed before the action could run.');
		const bodyOffset = capture.manuscript ? splitFrontmatter(inspection.snapshot.content).frontmatter.length : 0;
		const position = snapshotOffsetForEditorPosition(inspection.snapshot.content, bodyOffset, capture.source, capture.position);
		if (position === null) throw new Error('The link changed before the action could run.');
		const occurrence = inspection.plan.occurrences.find(item => item.kind === 'link'
			&& item.from <= position && position < item.to && item.text === capture.occurrence.text);
		if (!occurrence) throw new Error('No internal link is under the pointer anymore.');
		return { inspection, occurrence };
	}

	private async focusOccurrence(inspection: LoreLinkInspection, occurrence: LinkOccurrence): Promise<void> {
		const display = occurrenceDisplayRange(occurrence);
		if (inspection.snapshot.scene) {
			const editor = inspection.snapshot.editors[0];
			if (!editor) throw new Error('That manuscript scene is not mounted yet.');
			const bodyOffset = splitFrontmatter(inspection.snapshot.content).frontmatter.length;
			const range = editorRangeForSnapshotOffsets(inspection.snapshot.content, bodyOffset,
				editor.state.doc.toString(), display.from, display.to);
			if (!range) throw new Error(display.from < bodyOffset
				? 'That occurrence is in frontmatter and is not visible in the manuscript editor.'
				: 'The manuscript occurrence changed before it could be selected.');
			activeNotePathStore.set(inspection.snapshot.path);
			const leaf = this.plugin.analysis.activeLeaf;
			if (leaf) await this.plugin.app.workspace.revealLeaf(leaf);
			editor.dispatch({ selection: { anchor: range.from, head: range.to } });
			editor.focus();
			const stack = editor.dom.closest<HTMLElement>('.scrivenings-scrollable-stack');
			if (stack) {
				await new Promise<void>(resolve => {
					if (typeof window.requestAnimationFrame === 'function') window.requestAnimationFrame(() => resolve());
					else window.setTimeout(resolve, 0);
				});
				const viewport = stack.getBoundingClientRect(), line = editor.lineBlockAt(range.from);
				stack.scrollTo({ top: centeredScrollTop(stack.scrollTop, viewport.top, viewport.height,
					editor.documentTop + line.top, editor.documentTop + line.bottom), behavior: 'smooth' });
			}
			return;
		}
		const view = inspection.snapshot.views[0];
		if (!view) throw new Error('That occurrence is not currently available in an editor.');
		const leaf = this.plugin.app.workspace.getLeavesOfType('markdown').find(candidate => candidate.view === view);
		if (leaf) await this.plugin.app.workspace.revealLeaf(leaf);
		const anchor = view.editor.offsetToPos(display.from), head = view.editor.offsetToPos(display.to);
		view.editor.setSelection(anchor, head);
		view.editor.scrollIntoView({ from: anchor, to: head }, true);
		view.editor.focus();
	}

	private clearIfSelected(locator: LinkOccurrenceLocator, inspection: LoreLinkInspection): void {
		if (!sameOccurrence(this.selected, locator)) return;
		this.collapseSelection(inspection);
		this.selected = null;
		this.emit();
	}

	private collapseSelection(inspection: LoreLinkInspection): void {
		const editor = inspection.snapshot.editors[0];
		if (editor?.dom.isConnected) {
			const head = editor.state.selection.main.head;
			editor.dispatch({ selection: { anchor: head } });
			return;
		}
		const view = inspection.snapshot.views[0];
		if (view) view.editor.setCursor(view.editor.getCursor('head'));
	}

	private async openTarget(path: string): Promise<void> {
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile)) throw new Error('The linked note is no longer available.');
		const existing = this.plugin.app.workspace.getLeavesOfType('markdown').find(leaf => leaf.view instanceof MarkdownView
			&& leaf.view.file?.path === file.path);
		if (existing) {
			await this.plugin.app.workspace.revealLeaf(existing);
			return;
		}
		const leaf = this.plugin.app.workspace.getLeaf('tab');
		await leaf.openFile(file, { active: true });
		await this.plugin.app.workspace.revealLeaf(leaf);
	}

	private emit(): void { for (const listener of this.listeners) listener(); }
}

/** A file or link path's last segment without a Markdown extension, compared without case as Obsidian resolves names. */
function linkName(path: string): string {
	return path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '').toLocaleLowerCase();
}

function sameExclusion(exclusion: LinkExclusion, locator: ExclusionLocator): boolean {
	return exclusion.from === locator.from && exclusion.markerFrom === locator.markerFrom && exclusion.to === locator.to && exclusion.text === locator.text;
}

export function showInternalLinkError(error: unknown): void {
	new Notice(error instanceof Error ? error.message : 'The internal-link action could not be completed.');
}
