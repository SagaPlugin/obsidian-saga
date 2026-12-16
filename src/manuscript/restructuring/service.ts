import { join } from 'node:path';
import { FileSystemAdapter, Notice, TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../main';
import { configuredPathContains, effectiveLoreTypeProperties, resolveProjectOperationalFolder } from '../../core/projects';
import { MANUSCRIPT_GOALS_CHANGED } from '../../core/manuscript-goals';
import { snapshotOffsetForEditorPosition } from '../../lore/linking/lore-link-documents';
import { configuredHistoryOwners } from '../../lore/history/storage/lore-history-owner';
import { HistoryVaultIO, LoreHistoryTransactions } from '../../lore/history/storage/lore-history-transaction';
import { ledgerName } from '../../planning/knowledge/knowledge-owner';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { ManuscriptRestructuringIO } from './io';
import { prepareRestructuring, type PlannerHost, type PreparedRestructuring, type RestructuringRequest } from './planner';
import { chooseRecovery, reviewRestructuring } from './review-modal';
import { ManuscriptRestructuringSession } from './session';
import { ManuscriptJournal, RestructuringTransaction, type RestructuringPlan } from './transaction';

export type SplitKind = 'split-scene' | 'split-chapter';
export type MergeKind = 'merge-scenes' | 'merge-chapters';
/** Captured when the menu opens: the scene, the editor's own text and the boundary in that editor's coordinates. */
export interface SplitCapture { path: string; surface: 'stack' | 'native'; text: string; position: number }
export interface BinderSelectionProvider { selection(): readonly string[]; anchor(): string | null; select(path: string): void }

const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');
const message = (error: unknown) => error instanceof AggregateError ? error.message : error instanceof Error ? error.message : String(error);
const ownedPaths = (plan: RestructuringPlan) => [...new Set(plan.steps.flatMap(step => step.kind === 'move' ? [step.from, step.to]
	: step.kind === 'document' && step.origin ? [step.path, step.origin] : [step.path]))].filter(path => !path.startsWith(':'));

export class ManuscriptRestructuring {
	binder: BinderSelectionProvider | null = null;
	/** Latest undo token and interrupted state per project, mirrored from the journals for synchronous command checks. */
	private latest = new Map<string, { token: string; description: string } | null>();
	private pending = new Set<string>();

	constructor(private plugin: SagaPlugin, readonly session: ManuscriptRestructuringSession) {}

	private basePath(): string {
		const adapter = this.plugin.app.vault.adapter;
		if (!(adapter instanceof FileSystemAdapter)) throw new Error('Manuscript restructuring needs the desktop app.');
		return adapter.getBasePath();
	}
	private journal(projectId: string) {
		return new ManuscriptJournal(join(this.basePath(), this.plugin.manifest.dir ?? `${this.plugin.app.vault.configDir}/plugins/saga`), projectId);
	}

	/** Re-reads the book's journal: true while an interrupted restructuring awaits review. Unreadable counts as interrupted. */
	async interrupted(projectId: string): Promise<boolean> {
		try { await this.refreshState(projectId); } catch { this.pending.add(projectId); }
		return this.pending.has(projectId);
	}

	/** Snapshot capture, restore and archive work and restructuring never overlap (docs/architecture.md › Protected storage). */
	private assertSnapshotsIdle() {
		if (this.plugin.snapshots.busy) throw new Error('Wait for the current snapshot operation to finish.');
	}

	canUndo(projectId: string | null | undefined): boolean { return !!projectId && !!this.latest.get(projectId) && !this.pending.has(projectId); }
	hasPending(projectId: string | null | undefined): boolean { return !!projectId && this.pending.has(projectId); }

	/** Startup and project changes: mirror each book's journal and disclose interrupted work. */
	async start(): Promise<void> {
		for (const project of this.plugin.settings.projects) {
			try { await this.refreshState(project.id); }
			catch (error) { console.error('[Saga] Manuscript restructuring journal needs review:', error); this.pending.add(project.id); }
		}
		const interrupted = this.plugin.settings.projects.filter(project => this.pending.has(project.id));
		if (interrupted.length) new Notice(`Manuscript restructuring was interrupted in ${interrupted.map(p => p.name).join(', ')}. Open that book and run “Review interrupted manuscript restructuring”.`, 15000);
	}

	private async refreshState(projectId: string) {
		const journal = this.journal(projectId), state = await journal.read();
		if (state.pending) this.pending.add(projectId); else this.pending.delete(projectId);
		this.latest.set(projectId, state.latest ? { token: state.latest, description: (await journal.plan(state.latest)).description } : null);
	}

	private active() {
		const project = this.plugin.getActiveProject(), rootPath = this.plugin.getActiveManuscriptRoot();
		const root = rootPath === null ? null : rootPath === '/' ? this.plugin.app.vault.getRoot() : this.plugin.app.vault.getAbstractFileByPath(rootPath);
		if (!project || !(root instanceof TFolder)) throw new Error('Open a book with an available manuscript first.');
		return { project, root };
	}

	private io() {
		const plugin = this.plugin;
		return new ManuscriptRestructuringIO({
			app: plugin.app, basePath: this.basePath(), documents: plugin.loreLinker.documents,
			current: plan => !plugin.isUnloading && plugin.getActiveProject()?.id === plan.projectId && plugin.getActiveManuscriptRoot() === plan.root,
			settings: () => plugin.settings as unknown as Record<string, unknown>,
			writeSettings: async values => {
				Object.assign(plugin.settings, values);
				await plugin.saveData(plugin.settings);
				plugin.notifyStatusesChanged();
				window.dispatchEvent(new Event(MANUSCRIPT_GOALS_CHANGED));
				if ('excludedManuscriptPaths' in values) plugin.notifyManuscriptExclusionChanged();
				plugin.comments.settingsReplaced();
				plugin.revision.notify();
			},
			flush: () => this.flush(),
			assertHistoryAvailable: async paths => {
				const protocol = new LoreHistoryTransactions(plugin.app.vault, new HistoryVaultIO(plugin.app.vault));
				for (const owner of configuredHistoryOwners(plugin.settings))
					if (paths.some(path => configuredPathContains(owner.folder, path))) await protocol.assertAvailable(owner.folder, owner);
			},
		});
	}

	private async flush() {
		const root = this.plugin.getActiveManuscriptRoot();
		if (root !== null) await this.plugin.documents.flushWithin(root);
		await this.plugin.planning.flushLiveCanvases();
	}

	private async plannerHost(): Promise<PlannerHost> {
		const plugin = this.plugin, { project, root } = this.active(), settings = plugin.settings;
		const trash = resolveProjectOperationalFolder(settings.projects, project.id, 'Trash');
		const timeline = plugin.getEffectiveTimelineScope(project.id);
		const owners = configuredHistoryOwners(settings).filter(owner => owner.kind === 'project' ? owner.id === project.id : owner.id === project.seriesId);
		const knowledgeScope = plugin.knowledge.scope(project.id);
		if (knowledgeScope.claim) plugin.knowledge.recovery.assertAvailable(knowledgeScope.claim.owner, true);
		const planning = plugin.planning.activeScope;
		return {
			app: plugin.app, basePath: this.basePath(), settings, projectId: project.id, seriesId: project.seriesId ?? null, root,
			eligible: path => plugin.isPathInActiveManuscript(path),
			read: async file => {
				const snapshot = await plugin.loreLinker.documents.snapshot(file);
				if (editorText(snapshot.content) !== editorText(snapshot.stored)) throw new Error(`${file.path} has unsaved changes. Let it save, then try again.`);
				return snapshot.stored;
			},
			trash: trash?.status === 'ready' && trash.associated ? trash.path : null,
			timelineEvents: timeline.status === 'ready' && timeline.folder ? `${timeline.folder}/Events` : null,
			historyOwners: owners,
			knowledge: knowledgeScope.claim ? { path: `${knowledgeScope.folder}/${ledgerName}`, claim: knowledgeScope.claim } : null,
			relationships: plugin.relationships.collectionOf(project.id),
			planningCanvas: planning?.projectId === project.id ? planning.canvasPath : null,
			loreProperties: effectiveLoreTypeProperties(settings, project.id).map(entry => entry.property),
			newCanvasId: () => crypto.randomUUID().replace(/-/gu, '').slice(0, 16),
		};
	}

	/** Re-read the captured scene after flushing; a changed editor text or caret target refuses. */
	private async splitRequest(kind: SplitKind, capture: SplitCapture): Promise<RestructuringRequest> {
		const file = this.plugin.app.vault.getAbstractFileByPath(capture.path);
		if (!(file instanceof TFile) || !this.plugin.isPathInActiveManuscript(file.path)) throw new Error('The scene is no longer in the active manuscript.');
		const snapshot = await this.plugin.loreLinker.documents.snapshot(file);
		const raw = snapshot.stored;
		if (editorText(snapshot.content) !== editorText(raw)) throw new Error('The scene is still saving. Try again in a moment.');
		const { frontmatter, body } = splitFrontmatter(raw);
		const source = capture.surface === 'stack' ? body : raw;
		if (editorText(source) !== capture.text) throw new Error('The scene changed after the menu opened. Choose the position again.');
		const offset = snapshotOffsetForEditorPosition(source, 0, editorText(source), capture.position);
		if (offset === null) throw new Error('Choose a position between complete characters or line endings.');
		const at = capture.surface === 'stack' ? offset : offset - frontmatter.length;
		if (at < 0) throw new Error('Choose a position in the scene text, not in its properties.');
		return { kind, file, raw, at };
	}

	private mergeRequest(kind: MergeKind, destination: string, selection: readonly string[]): RestructuringRequest {
		const lookup = (path: string) => {
			const item = this.plugin.app.vault.getAbstractFileByPath(path);
			if (!(item instanceof TFile || item instanceof TFolder)) throw new Error(`${path} is no longer in the manuscript.`);
			return item;
		};
		return { kind, destination: lookup(destination), selected: [...new Set(selection)].map(lookup) };
	}

	split(kind: SplitKind, capture: SplitCapture): Promise<void> { return this.operate(() => this.splitRequest(kind, capture)); }

	merge(kind: MergeKind, destination: string, selection: readonly string[]): Promise<void> {
		return this.operate(async () => this.mergeRequest(kind, destination, selection), true);
	}

	/** Keyboard merge: the Binder's anchor row inside the selection is the unambiguous destination. */
	mergeFromBinder(kind: MergeKind): void {
		const selection = this.binder?.selection() ?? [], anchor = this.binder?.anchor() ?? null;
		if (selection.length < 2 || !anchor || !selection.includes(anchor)) {
			new Notice('Select the items in the Binder, then right-click the one that should remain.');
			return;
		}
		void this.merge(kind, anchor, selection);
	}

	private async operate(request: () => Promise<RestructuringRequest>, merging = false): Promise<void> {
		const plugin = this.plugin;
		try {
			const { project } = this.active();
			if (this.session.busy) throw new Error('Another manuscript restructuring is still running.');
			this.assertSnapshotsIdle();
			if (this.pending.has(project.id)) throw new Error('Review the interrupted manuscript restructuring first.');
			// The plan reads stored Event Chapters as they are numbered now.
			await plugin.eventChapters?.requireSettled(project.id);
			if (merging) await plugin.claimProjectOperationalFolder(project.id, 'Trash');
			let answers = new Map<string, string>(), shown: string | null = null;
			for (;;) {
				// The proposal is recomputed under the barrier each time; only one identical to the reviewed one executes.
				const outcome = await plugin.runProjectBarrier(() => this.holdPlanning(async () => {
					if (plugin.getActiveProject()?.id !== project.id) throw new Error('The active book changed.');
					this.assertSnapshotsIdle();
					await this.flush();
					const prepared = await prepareRestructuring(await this.plannerHost(), await request(), answers);
					const signature = JSON.stringify(prepared.impacts);
					if (prepared.impacts.length && signature !== shown) return { prepared, signature, review: true };
					prepared.review.assertResolved();
					await this.execute(prepared);
					return { prepared, signature, review: false };
				}));
				if (!outcome.review) { this.announce(project.id, outcome.prepared); return; }
				const reviewed = await reviewRestructuring(plugin.app, outcome.prepared.confirm, outcome.prepared.plan.description + '.',
					outcome.prepared.impacts, outcome.prepared.confirm, answers, shown !== null);
				if (!reviewed) return;
				answers = reviewed; shown = outcome.signature;
			}
		} catch (error) {
			console.error('[Saga] Manuscript restructuring refused:', error);
			const id = plugin.getActiveProject()?.id;
			new Notice(message(error) + (this.hasPending(id) ? ' Run “Review interrupted manuscript restructuring”.' : ''), 10000);
		}
	}

	private async execute(prepared: PreparedRestructuring): Promise<void> {
		const plan = prepared.plan, transaction = new RestructuringTransaction(this.journal(plan.projectId), this.io());
		await this.session.run(prepared.owned, async () => {
			this.plugin.loreLinker.invalidate();
			try {
				const token = await transaction.run(plan);
				this.latest.set(plan.projectId, { token, description: plan.description });
			} finally { await this.settle(plan.projectId); }
		});
		// Like Binder creation under an active Narrative lens: results stay visible; the lens itself is unchanged.
		for (const path of [prepared.focus, ...plan.steps.flatMap(step => step.kind === 'document' && step.before === null ? [step.path] : [])])
			this.plugin.narrativeLens.reveal(path);
		if (plan.operation.startsWith('merge')) this.binder?.select(prepared.focus);
	}

	/**
	 * Runs a supporting plan (`undoable: false`, built by the caller behind the project barrier): journaled and
	 * recoverable like a restructuring, never the book's Undo. Manuscript cut and return use it for stored Event
	 * Chapters. Refuses while a restructuring runs, a snapshot operation is busy or interrupted work awaits review.
	 */
	async runSupporting(plan: RestructuringPlan): Promise<void> {
		const { project } = this.active();
		if (plan.undoable !== false) throw new Error('Only a supporting plan can run here.');
		if (project.id !== plan.projectId) throw new Error('The active book changed.');
		if (this.session.busy) throw new Error('A manuscript restructuring is still running.');
		this.assertSnapshotsIdle();
		if (this.pending.has(project.id)) throw new Error('Review the interrupted manuscript restructuring first.');
		await this.session.run(ownedPaths(plan), async () => {
			try { await new RestructuringTransaction(this.journal(plan.projectId), this.io()).run(plan); }
			finally { await this.settle(plan.projectId); }
		});
	}

	private announce(projectId: string, prepared: PreparedRestructuring) {
		const token = this.latest.get(projectId)?.token;
		const fragment = createFragment(f => {
			f.createSpan({ text: `${prepared.summary.replace(/\.$/u, '')}. ` });
			if (!token) return;
			const button = f.createEl('button', { text: 'Undo' });
			button.addEventListener('click', () => { notice.hide(); void this.undo(token); });
		});
		const notice = new Notice(fragment, 15000);
	}

	/** One coherent refresh after the journal settles, whatever the outcome. */
	private async settle(projectId: string) {
		try { await this.refreshState(projectId); } catch { this.pending.add(projectId); }
		this.plugin.analysis.refreshDecorations();
	}

	/** Planning finishes queued work and stands aside for the whole pass (reading, review check, writing, settling),
	 * so neither its sync nor a live Canvas reload writes behind the plan. One rescan re-indexes what it skipped. */
	private async holdPlanning<T>(action: () => Promise<T>): Promise<T> {
		try { await this.plugin.planning.hold(); return await action(); }
		finally { this.plugin.planning.rescan(); }
	}

	async undo(token?: string): Promise<void> {
		const plugin = this.plugin;
		try {
			const { project } = this.active();
			if (this.session.busy) throw new Error('Another manuscript restructuring is still running.');
			this.assertSnapshotsIdle();
			await plugin.eventChapters?.requireSettled(project.id);
			let description = '';
			await plugin.runProjectBarrier(() => this.holdPlanning(async () => {
				this.assertSnapshotsIdle();
				const journal = this.journal(project.id), state = await journal.read();
				if (state.pending) throw new Error('Review the interrupted manuscript restructuring first.');
				if (!state.latest || token && token !== state.latest) throw new Error('This restructuring is no longer available to undo.');
				const plan = await journal.plan(state.latest);
				description = plan.description;
				await this.flush();
				await this.session.run(ownedPaths(plan), async () => {
					this.plugin.loreLinker.invalidate();
					try { await new RestructuringTransaction(journal, this.io()).undo(state.latest!); }
					finally { await this.settle(project.id); }
				});
			}));
			new Notice(`Undid: ${description}.`);
		} catch (error) {
			console.error('[Saga] Manuscript restructuring undo refused:', error);
			new Notice(message(error), 10000);
		}
	}

	async reviewRecovery(): Promise<void> {
		const plugin = this.plugin;
		try {
			const { project } = this.active(), journal = this.journal(project.id), state = await journal.read();
			if (!state.pending) { this.pending.delete(project.id); new Notice('No interrupted manuscript restructuring.'); return; }
			const plan = await journal.plan(state.pending.token);
			this.assertSnapshotsIdle();
			const choice = await chooseRecovery(plugin.app, plan.description, state.pending.reversing);
			if (!choice) return;
			await plugin.runProjectBarrier(() => this.holdPlanning(async () => {
				this.assertSnapshotsIdle();
				await this.flush();
				await this.session.run(ownedPaths(plan), async () => {
					this.plugin.loreLinker.invalidate();
					try { await new RestructuringTransaction(journal, this.io()).recover(choice); }
					finally { await this.settle(project.id); }
				});
			}));
			new Notice(choice === 'rollback' ? 'The interrupted restructuring was rolled back.' : `Completed: ${plan.description}.`);
		} catch (error) {
			console.error('[Saga] Manuscript restructuring recovery stopped:', error);
			new Notice(message(error), 10000);
		}
	}

	dispose(): void { this.binder = null; this.session.dispose(); }
}
