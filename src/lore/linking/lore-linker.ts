import { TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../main';
import { LoreLinkDocuments, StaleLinkSnapshotError, type FullDocumentSnapshot } from './lore-link-documents';
import { LoreMatcher, ambiguousLinkMessage, isAmbiguousLink, preferenceKey, qualifiedLinkText, unlinkOccurrence,
	type LinkEdit, type LinkOccurrence, type LinkPlan } from './lore-link-matcher';
import { linkpathCandidates } from './obsidian-links';
import { LoreLinkJob, LINK_IDLE_MS, type LinkJobContext } from './lore-link-job';
import { buildLinkedApplicability } from './lore-link-applicability';
import { LoreLinkHints } from './lore-link-hints';
import { configuredPathContains } from '../../core/projects';
import { splitFrontmatter } from '../../analysis/analysis-cache';
import { exclusionMarker, type LinkExclusion } from './lore-link-exclusions';

export interface LoreLinkIssue {
	path: string; kind: 'conflict' | 'ambiguous-link' | 'failure' | 'applicability'; message: string;
	occurrence?: LinkOccurrence; target?: string;
}
export interface LoreLinkInspection { snapshot: FullDocumentSnapshot; plan: LinkPlan; projectId: string; generation: number; indexRevision: number; }

/** Integration owner: the shared index, document coordinator and one job serve automatic and manual scans. */
export class LoreLinker {
	readonly documents: LoreLinkDocuments;
	readonly job: LoreLinkJob;
	private matcher: LoreMatcher | undefined;
	private keys = new Map<string, readonly string[]>();
	private hints = new Map<string, LoreLinkHints>();
	private issues = new Map<string, LoreLinkIssue[]>();
	private listeners = new Set<(paths?: readonly string[]) => void>();
	private activity = new Map<string, number>();
	private applying = new Set<string>();
	private mutating = new Set<string>();
	private generation = 0;
	private indexRevision = 0;
	private snapshotSequence = 0;
	private config = '';
	private started = false;
	private suspended = false;
	private disposed = false;
	private quietUntil = 0;
	private indexTimer: number | undefined;
	private loreEditTimer: number | undefined;
	private pendingLoreEdits = new Map<string, number>();
	private unsubscribeIndex: () => void;
	private manualScope: string | null = null;
	/** Session-only automatic-linking pause, by project ID. Never persisted. */
	private pausedProjects = new Set<string>();
	private pauseListeners = new Set<() => void>();
	private rediscoverAfterManual = false;
	constructor(private plugin: SagaPlugin) {
		this.documents = new LoreLinkDocuments(plugin.app, plugin.documents, path => plugin.analysis.manuscriptEditors(path), (path, action) => {
			this.mutating.add(path);
			try { action(); } finally { this.mutating.delete(path); }
		});
		this.job = new LoreLinkJob((path, context) => this.process(path, context),
			(path, error) => this.report(path, { path, kind: 'failure', message: error instanceof Error ? error.message : String(error) }),
			() => this.automaticEnabled());
		// A resume while a manual scan owns the single job rediscovers once that scan ends.
		this.job.subscribe(state => {
			if (!this.rediscoverAfterManual || ['running', 'waiting', 'paused'].includes(state.status)) return;
			this.rediscoverAfterManual = false;
			void this.discoverActiveRoot();
		});
		this.unsubscribeIndex = plugin.loreIndex.subscribe(paths => {
			// Invalidate plans immediately; delayed compilation must never permit an old candidate set to commit.
			const changed = paths ? paths.some(path => JSON.stringify(plugin.loreIndex.get(path)?.keys) !== JSON.stringify(this.keys.get(path)))
				: plugin.loreIndex.size !== this.keys.size || plugin.loreIndex.all().some(candidate => JSON.stringify(candidate.keys) !== JSON.stringify(this.keys.get(candidate.path)));
			if (changed) ++this.indexRevision;
			window.clearTimeout(this.indexTimer);
			this.indexTimer = window.setTimeout(() => { void this.refreshIndex().catch(error => console.error('Saga: lore matcher refresh failed', error)); }, 50);
		});
	}
	start(): void { this.started = true; this.configure(); }
	/** Called synchronously before settings/scope transitions can await I/O. */
	invalidate(): void {
		++this.generation; this.suspended = true; this.config = ''; this.job.cancel(); this.manualScope = null;
		window.clearTimeout(this.loreEditTimer); this.pendingLoreEdits.clear(); this.rediscoverAfterManual = false;
	}
	configure(): void {
		if (!this.started || this.disposed) return;
		const project = this.plugin.getActiveProject(), scope = this.plugin.getActiveEffectiveLoreScope();
		const next = JSON.stringify([project?.id, this.plugin.getActiveManuscriptRoot(), scope,
			project?.automaticLoreLinking === true, this.plugin.settings.projects.map(item => [item.id, item.seriesId])]);
		if (next === this.config) return;
		this.invalidate(); this.suspended = false; this.config = next; this.keys.clear(); this.hints.clear(); this.issues.clear(); this.emit();
		void this.refreshIndex(true).catch(error => console.error('Saga: could not start lore linking', error));
	}
	private automaticEnabled(): boolean {
		const project = this.plugin.getActiveProject();
		return this.started && !this.disposed && !this.suspended && project?.automaticLoreLinking === true && !this.pausedProjects.has(project.id)
			&& !!this.plugin.getActiveManuscriptRoot() && this.plugin.getActiveEffectiveLoreScope().status === 'ready';
	}
	/** True while the active project's automatic linking is paused for this plugin session. */
	get automaticPaused(): boolean {
		const id = this.plugin.getActiveProject()?.id;
		return !!id && this.pausedProjects.has(id);
	}
	/**
	 * Pause/resume only the active project's automatic linking, independent of its
	 * persisted setting: resuming never enables a disabled project. Manual scans and
	 * explicit occurrence actions are unaffected.
	 */
	setAutomaticPaused(paused: boolean): void {
		const id = this.plugin.getActiveProject()?.id;
		if (!id || this.disposed || paused === this.pausedProjects.has(id)) return;
		if (paused) {
			this.pausedProjects.add(id);
			this.rediscoverAfterManual = false;
			if (this.job.progress.mode === 'automatic' && ['running', 'waiting', 'paused'].includes(this.job.progress.status)) this.job.cancel();
		} else {
			this.pausedProjects.delete(id);
			// Edits made while paused were not queued; catch up as at startup.
			if (this.job.progress.mode === 'manual' && ['running', 'waiting', 'paused'].includes(this.job.progress.status)) this.rediscoverAfterManual = true;
			else void this.discoverActiveRoot();
		}
		for (const listener of this.pauseListeners) listener();
	}
	subscribePause(listener: () => void): () => void { this.pauseListeners.add(listener); return () => this.pauseListeners.delete(listener); }
	private async discoverActiveRoot(): Promise<void> {
		if (!this.automaticEnabled()) return;
		const root = this.plugin.app.vault.getAbstractFileByPath(this.plugin.getActiveManuscriptRoot()!);
		if (root instanceof TFolder) await this.discover(root, this.generation);
	}
	interaction(): void { this.quietUntil = Date.now() + 100; }
	editorActivity(path: string, changed: boolean): void {
		if (this.mutating.has(path) || this.plugin.lorePreparation.isMutating(path) || this.disposed) return;
		this.activity.set(path, Date.now() + LINK_IDLE_MS);
		this.interaction();
		if (changed && this.plugin.loreIndex.contains(path)) {
			this.pendingLoreEdits.set(path, ++this.indexRevision);
			window.clearTimeout(this.loreEditTimer);
			this.loreEditTimer = window.setTimeout(() => { void this.refreshEditedLore(); }, LINK_IDLE_MS);
		}
		if (changed) this.changed(path);
	}
	private async refreshEditedLore(): Promise<void> {
		const generation = this.generation, pending = [...this.pendingLoreEdits];
		for (const [path] of pending) {
			const file = this.plugin.app.vault.getAbstractFileByPath(path);
			if (file instanceof TFile) this.plugin.loreIndex.modified(file);
		}
		await this.plugin.loreIndex.whenIdle();
		if (generation !== this.generation || this.disposed) return;
		for (const [path, revision] of pending) if (this.pendingLoreEdits.get(path) === revision) this.pendingLoreEdits.delete(path);
	}
	/** Invalidate before the index's async read catches up with a vault/Properties change. */
	loreChanged(path: string): void {
		if (!this.applying.has(path) && this.plugin.loreIndex.contains(path)) ++this.indexRevision;
	}
	changed(path: string): void {
		this.emit([path]);
		if (this.applying.has(path) || !this.automaticEnabled() || !this.plugin.isPathInActiveManuscript(path)) return;
		this.job.enqueue([path], 'automatic', LINK_IDLE_MS);
	}
	removed(path: string): void {
		for (const key of this.hints.keys()) if (configuredPathContains(path, key)) { this.hints.delete(key); this.issues.delete(key); this.activity.delete(key); }
		this.emit();
	}
	renamed(file: TFile | TFolder, oldPath: string): void {
		this.removed(oldPath);
		if (this.automaticEnabled()) void this.discover(file, this.generation);
	}
	scanActiveScope(): void {
		if (!this.started || this.disposed || this.suspended) return;
		const paths = this.plugin.analysis.currentPaths().filter(path => this.plugin.isPathInActiveManuscript(path));
		this.manualScope = JSON.stringify(paths);
		this.job.startManual(paths);
	}
	getIssues(paths?: readonly string[]): readonly LoreLinkIssue[] {
		return [...this.issues].filter(([path]) => !paths || paths.includes(path)).flatMap(([, values]) => values);
	}
	subscribe(listener: (paths?: readonly string[]) => void): () => void { this.listeners.add(listener); return () => this.listeners.delete(listener); }
	private emit(paths?: readonly string[]): void { for (const listener of this.listeners) listener(paths); }
	private report(path: string, issue: LoreLinkIssue): void {
		const entries = this.issues.get(path) ?? [];
		if (!entries.some(item => item.kind === issue.kind && item.message === issue.message && item.target === issue.target)) entries.push(issue);
		this.issues.set(path, entries); this.emit([path]);
	}
	private async refreshIndex(initial = false): Promise<void> {
		if (!this.started || this.disposed || this.suspended) return;
		const generation = this.generation;
		await this.plugin.loreIndex.whenIdle();
		if (generation !== this.generation || this.disposed) return;
		const changed = new Set<string>();
		const next = new Map(this.plugin.loreIndex.all().map(candidate => [candidate.path, candidate.keys]));
		for (const [path, keys] of this.keys) if (JSON.stringify(next.get(path)) !== JSON.stringify(keys)) for (const key of keys) changed.add(key);
		for (const [path, keys] of next) if (JSON.stringify(this.keys.get(path)) !== JSON.stringify(keys)) for (const key of keys) changed.add(key);
		if (!this.matcher || changed.size || initial) { this.matcher = new LoreMatcher(this.plugin.loreIndex); ++this.indexRevision; }
		this.keys = next;
		if (changed.size || initial) this.emit();
		const project = this.plugin.getActiveProject();
		if (project?.loreLinkPreferences?.length) {
			const preferences = project.loreLinkPreferences.filter(value => value.projectId === project.id
				&& preferenceKey(value.phrase, value.candidates) === preferenceKey(value.phrase, this.matcher!.resolvePhrase(value.phrase)));
			if (preferences.length !== project.loreLinkPreferences.length) {
				await this.plugin.updateProject(project.id, { loreLinkPreferences: preferences });
				if (generation !== this.generation || this.disposed) return;
			}
		}
		if (!this.automaticEnabled()) return;
		if (initial) {
			const root = this.plugin.app.vault.getAbstractFileByPath(this.plugin.getActiveManuscriptRoot()!);
			if (root instanceof TFolder) await this.discover(root, generation);
		} else if (changed.size) {
			const paths = [...this.hints].filter(([, hints]) => [...changed].some(key => hints.mayContain(key))).map(([path]) => path);
			this.job.enqueue(paths, 'automatic', LINK_IDLE_MS);
		}
	}
	private async discover(root: TFile | TFolder, generation: number): Promise<void> {
		const cancellation = this.job.cancellationVersion;
		const pending: (TFile | TFolder)[] = [root];
		while (pending.length && generation === this.generation && cancellation === this.job.cancellationVersion && this.automaticEnabled()) {
			const paths: string[] = [];
			for (let count = 0; count < 100 && pending.length; count++) {
				const node = pending.pop()!;
				if (!this.plugin.isPathInActiveManuscript(node.path)) continue;
				if (node instanceof TFolder) {
					for (const child of node.children) if (child instanceof TFile || child instanceof TFolder) pending.push(child);
				} else if (node.extension.toLowerCase() === 'md') paths.push(node.path);
			}
			this.job.enqueue(paths, 'automatic', LINK_IDLE_MS);
			await new Promise(resolve => window.setTimeout(resolve, 10));
		}
	}
	private available(path: string): boolean {
		return !this.disposed && Date.now() >= this.quietUntil && Date.now() >= (this.activity.get(path) ?? 0)
			&& !this.plugin.documents.isLocked(path);
	}
	private async drain<T>(iterator: Generator<void, T>, valid: () => boolean, yieldTask: () => Promise<boolean>): Promise<T | null> {
		let start = performance.now();
		for (;;) {
			if (!valid()) return null;
			const step = iterator.next();
			if (step.done) return step.value;
			if (performance.now() - start >= 5) { if (!await yieldTask()) return null; start = performance.now(); }
		}
	}
	/** Stage 13 consumes the same full-document snapshot and exact occurrence model. */
	async inspect(file: TFile, context: LinkJobContext): Promise<LoreLinkInspection | null> {
		const generation = this.generation, indexRevision = this.indexRevision;
		const project = this.plugin.getActiveProject();
		const valid = () => context.valid() && !this.disposed && !this.suspended && generation === this.generation
			&& indexRevision === this.indexRevision && !this.pendingLoreEdits.size && this.plugin.getActiveProject()?.id === project?.id
			&& this.plugin.isPathInActiveManuscript(file.path) && this.plugin.getActiveEffectiveLoreScope().status === 'ready';
		await this.plugin.loreIndex.whenIdle();
		if (!project || !valid()) return null;
		if (!this.matcher) this.matcher = new LoreMatcher(this.plugin.loreIndex);
		const snapshot = await this.documents.snapshot(file);
		const plan = await this.drain(this.matcher.scan(snapshot.content, snapshot.path, project.id, project.loreLinkPreferences), valid, context.yield);
		if (plan) {
			const snapshotId = ++this.snapshotSequence;
			let count = 0;
			for (const occurrence of plan.occurrences) {
				if (++count % 256 === 0 && (!await context.yield() || !valid())) return null;
				occurrence.snapshotId = snapshotId;
				if (occurrence.kind !== 'link' && occurrence.kind !== 'embed') continue;
				// Obsidian's choice first; a bare or partial name matching several notes keeps every candidate.
				const candidates = linkpathCandidates(this.plugin.app.metadataCache, occurrence.phrase, snapshot.path);
				if (candidates.length) { occurrence.target = candidates[0]!.path; occurrence.candidates = candidates.map(file => file.path); }
				else occurrence.failure = `The link target “${occurrence.phrase}” could not be resolved.`;
			}
		}
		return plan && valid() ? { snapshot, plan, projectId: project.id, generation, indexRevision } : null;
	}
	private async process(path: string, context: LinkJobContext): Promise<'done' | 'defer'> {
		const generation = this.generation, revision = this.indexRevision;
		const valid = () => context.valid() && generation === this.generation && revision === this.indexRevision
			&& !this.pendingLoreEdits.size
			&& this.plugin.getActiveEffectiveLoreScope().status === 'ready'
			&& this.plugin.isPathInActiveManuscript(path) && this.available(path)
			&& (context.mode !== 'manual' || this.manualScope === JSON.stringify(this.plugin.analysis.currentPaths()));
		const file = this.plugin.app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || file.extension.toLowerCase() !== 'md' || !this.plugin.isPathInActiveManuscript(path)) return 'done';
		if (context.mode === 'manual' && this.manualScope !== JSON.stringify(this.plugin.analysis.currentPaths())) return 'done';
		if (!valid()) return 'defer';
		let inspection: LoreLinkInspection | null;
		try { inspection = await this.inspect(file, { ...context, valid }); }
		catch (error) { if (error instanceof StaleLinkSnapshotError) return 'defer'; throw error; }
		if (!inspection || !valid()) return 'defer';
		const { snapshot, plan } = inspection;
		const hints = new LoreLinkHints();
		await this.drain(hints.collect(snapshot.content), valid, context.yield);
		if (!await this.documents.validate(snapshot, valid)) return 'defer';
		this.hints.set(path, hints);
		this.issues.set(path, plan.occurrences.filter(item => !item.covered && (item.kind === 'conflict' || item.failure || isAmbiguousLink(item))).map(occurrence => ({
			path, kind: occurrence.failure ? 'failure' : occurrence.kind === 'conflict' ? 'conflict' : 'ambiguous-link', occurrence,
			message: occurrence.failure ?? (occurrence.kind === 'conflict' ? `Choose a lore target for “${occurrence.text}”.` : ambiguousLinkMessage(occurrence)),
		})));
		this.emit([path]);
		if (plan.edits.length) {
			this.applying.add(path);
			try { await this.documents.apply(snapshot, plan.edits, valid); }
			catch (error) {
				if (!valid() || !await this.documents.validate(snapshot, valid)) return 'defer';
				throw error;
			}
			finally { this.applying.delete(path); }
		}
		// Only committed new occurrences and actual resolved existing links can broaden scope.
		const editedRanges = new Set(plan.edits.map(edit => `${edit.from}:${edit.to}`));
		const targets = new Set(plan.occurrences.filter(item => item.target && editedRanges.has(`${item.from}:${item.to}`)).map(item => item.target!));
		// A name several notes share may resolve to the wrong one, so it never broadens applicability.
		for (const occurrence of plan.occurrences.filter(item => (item.kind === 'link' || item.kind === 'embed') && item.candidates.length <= 1)) {
			if (occurrence.target && this.plugin.loreIndex.get(occurrence.target)) targets.add(occurrence.target);
		}
		for (const target of targets) {
			if (!await context.yield() || !valid()) return 'defer';
			if (!this.available(target)) return 'defer';
			const lore = this.plugin.app.vault.getAbstractFileByPath(target);
			if (!(lore instanceof TFile) || !this.plugin.loreIndex.contains(target)) continue;
			this.applying.add(target);
			try {
				await this.plugin.lorePreparation.editFile(lore,
					source => buildLinkedApplicability(source, this.plugin.loreIndex.effectiveScope, this.plugin.settings.projects),
					() => valid() && this.available(target) && this.plugin.loreIndex.contains(target));
			} catch (error) {
				if (valid()) this.report(path, { path, target, kind: 'applicability', message: error instanceof Error ? error.message : String(error) });
			} finally { this.applying.delete(target); }
		}
		return 'done';
	}
	/**
	 * Stage 13 explicit occurrence edit; caller supplies the inspected snapshot.
	 * `keepUnlinked` (unlink only) also writes an exclusion marker after the visible wording.
	 */
	async editOccurrence(inspection: LoreLinkInspection, occurrence: LinkOccurrence, target: string | null, keepUnlinked = false): Promise<void> {
		const project = this.plugin.getActiveProject(), generation = this.generation;
		if (!project || project.id !== inspection.projectId || generation !== inspection.generation
			|| inspection.indexRevision !== this.indexRevision || !inspection.plan.occurrences.includes(occurrence)) throw new Error('Refresh this occurrence before editing.');
		const valid = () => generation === this.generation && !this.disposed && !this.suspended && !this.pendingLoreEdits.size
			&& inspection.indexRevision === this.indexRevision && this.plugin.getActiveEffectiveLoreScope().status === 'ready'
			&& this.plugin.isPathInActiveManuscript(inspection.snapshot.path);
		let edit: LinkEdit;
		if (target === null) {
			edit = unlinkOccurrence(occurrence);
			if (keepUnlinked) {
				if (occurrence.from < splitFrontmatter(inspection.snapshot.content).frontmatter.length)
					throw new Error('Properties cannot keep an occurrence unlinked. Use Unlink instead.');
				edit = { ...edit, text: edit.text + exclusionMarker(edit.text) };
			}
		} else {
			if (keepUnlinked) throw new Error('Only an unlink can keep an occurrence unlinked.');
			if (!occurrence.candidates.includes(target) || !this.plugin.loreIndex.get(target)) throw new Error('The lore candidates changed. Scan this occurrence again.');
			if (/[[\]|#\r\n]/u.test(target) || /[[\]|\r\n]/u.test(occurrence.text)) throw new Error('This occurrence cannot be represented as a wikilink.');
			edit = { from: occurrence.from, to: occurrence.to, text: `[[${target.replace(/\.md$/iu, '')}|${occurrence.text}]]` };
		}
		await this.documents.apply(inspection.snapshot, [edit], valid);
		if (target && valid()) {
			const lore = this.plugin.app.vault.getAbstractFileByPath(target);
			if (lore instanceof TFile) await this.plugin.lorePreparation.editFile(lore,
				source => buildLinkedApplicability(source, this.plugin.loreIndex.effectiveScope, this.plugin.settings.projects), valid);
		}
	}
	/**
	 * Explicit choice for an existing link whose name several notes share: rewrite it to `target`'s full vault path,
	 * keeping its visible wording and subpath. A Lore target gains applicability, as an explicitly resolved link does.
	 */
	async qualifyLink(inspection: LoreLinkInspection, occurrence: LinkOccurrence, target: string): Promise<void> {
		const project = this.plugin.getActiveProject(), generation = this.generation;
		if (!project || project.id !== inspection.projectId || generation !== inspection.generation
			|| inspection.indexRevision !== this.indexRevision || !inspection.plan.occurrences.includes(occurrence)) throw new Error('Refresh this occurrence before editing.');
		if (!isAmbiguousLink(occurrence) || !occurrence.candidates.includes(target)) throw new Error('The link candidates changed. Review the refreshed panel.');
		const text = qualifiedLinkText(occurrence, target);
		if (!text) throw new Error('This link cannot be rewritten with its full path here. Edit it in the note.');
		const valid = () => generation === this.generation && !this.disposed && !this.suspended && !this.pendingLoreEdits.size
			&& inspection.indexRevision === this.indexRevision && this.plugin.getActiveEffectiveLoreScope().status === 'ready'
			&& this.plugin.isPathInActiveManuscript(inspection.snapshot.path);
		await this.documents.apply(inspection.snapshot, [{ from: occurrence.from, to: occurrence.to, text }], valid);
		const lore = this.plugin.app.vault.getAbstractFileByPath(target);
		if (lore instanceof TFile && this.plugin.loreIndex.get(target) && valid()) await this.plugin.lorePreparation.editFile(lore,
			source => buildLinkedApplicability(source, this.plugin.loreIndex.effectiveScope, this.plugin.settings.projects), valid);
	}
	/**
	 * Explicit unlink of several inspected link occurrences of one file in a single guarded edit: ordinary Unlink
	 * semantics for each (visible wording kept, no exclusion marker, no applicability change). Used by Clear Lore links.
	 */
	async unlinkOccurrences(inspection: LoreLinkInspection, occurrences: readonly LinkOccurrence[]): Promise<void> {
		const project = this.plugin.getActiveProject(), generation = this.generation;
		if (!project || project.id !== inspection.projectId || generation !== inspection.generation || inspection.indexRevision !== this.indexRevision
			|| !occurrences.length || occurrences.some(occurrence => occurrence.kind !== 'link' || !inspection.plan.occurrences.includes(occurrence)))
			throw new Error('Refresh this occurrence before editing.');
		const valid = () => generation === this.generation && !this.disposed && !this.suspended && !this.pendingLoreEdits.size
			&& inspection.indexRevision === this.indexRevision && this.plugin.getActiveEffectiveLoreScope().status === 'ready'
			&& this.plugin.isPathInActiveManuscript(inspection.snapshot.path);
		await this.documents.apply(inspection.snapshot, [...occurrences].sort((a, b) => a.from - b.from).map(unlinkOccurrence), valid);
	}
	/** Explicitly removes one exclusion marker, leaving its wording eligible for linking again. */
	async restoreExclusion(inspection: LoreLinkInspection, exclusion: LinkExclusion): Promise<void> {
		const project = this.plugin.getActiveProject(), generation = this.generation;
		if (!project || project.id !== inspection.projectId || generation !== inspection.generation
			|| inspection.indexRevision !== this.indexRevision || !inspection.plan.exclusions?.includes(exclusion)) throw new Error('Refresh this occurrence before editing.');
		const valid = () => generation === this.generation && !this.disposed && !this.suspended
			&& this.plugin.getActiveEffectiveLoreScope().status === 'ready' && this.plugin.isPathInActiveManuscript(inspection.snapshot.path);
		await this.documents.apply(inspection.snapshot, [{ from: exclusion.markerFrom, to: exclusion.to, text: '' }], valid);
		if (this.automaticEnabled()) this.job.enqueue([inspection.snapshot.path], 'automatic', LINK_IDLE_MS);
	}
	async rememberChoice(inspection: LoreLinkInspection, occurrence: LinkOccurrence, target: string): Promise<void> {
		const project = this.plugin.getActiveProject();
		if (!project || project.id !== inspection.projectId || inspection.generation !== this.generation
			|| inspection.indexRevision !== this.indexRevision || !inspection.plan.occurrences.includes(occurrence)
			|| !occurrence.candidates.includes(target)) throw new Error('The project or lore candidates changed.');
		const key = preferenceKey(occurrence.phrase, occurrence.candidates);
		const preferences = (project.loreLinkPreferences ?? []).filter(value => preferenceKey(value.phrase, value.candidates) !== key);
		preferences.push({ projectId: project.id, phrase: occurrence.phrase, candidates: [...occurrence.candidates], target });
		await this.plugin.updateProject(project.id, { loreLinkPreferences: preferences });
		if (this.automaticEnabled()) {
			const paths = [...this.issues].filter(([, issues]) => issues.some(issue => issue.occurrence
				&& preferenceKey(issue.occurrence.phrase, issue.occurrence.candidates) === key)).map(([path]) => path);
			this.job.enqueue(paths, 'automatic', LINK_IDLE_MS);
		}
	}
	dispose(): void {
		this.disposed = true; this.invalidate(); this.job.dispose(); this.pauseListeners.clear(); this.pausedProjects.clear(); window.clearTimeout(this.indexTimer); this.unsubscribeIndex();
		this.listeners.clear(); this.issues.clear(); this.hints.clear(); this.activity.clear(); this.keys.clear();
	}
}
