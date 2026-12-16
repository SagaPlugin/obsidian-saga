import { MarkdownView, Modal, Notice, type TFile } from 'obsidian';
import type SagaPlugin from '../../../main';
import { configuredPathContains } from '../../../core/projects';
import { HistorySurfaceSession, historyError } from './lore-history-controller';
import { HistorySurfaceDrafts } from '../editing/lore-history-drafts';
import { ConfigureHistoryModal } from './lore-history-configure';
import { LoreHistorySurface } from './lore-history-surface';
import { requireHistory } from '../lore-history-model';
import type { HistoryConfigurationFocus } from '../editing/lore-history-configuration';
import type { HistoryOperationDraft } from '../editing/lore-history-operations';
import { LoreTemplateAccess } from '../../creation/lore-template-access';
import { TemplateHistorySession } from '../templates/lore-history-template-session';
import { ConfigureTemplateHistoryModal } from '../templates/lore-history-template-configure';
import { HistoryCreationRepairModal } from './lore-history-creation-repair';
import type { HistoryOwnerScope } from '../storage/lore-history-owner';
import { EventLoreStatesModal } from './lore-history-event-modal';
import type { HistoryFocus } from '../lore-history-navigation';
import { trashVaultEntry } from '../../../shared/vault-trash';

interface PendingCapture { session: HistorySurfaceSession; draft: HistoryOperationDraft | null; current: () => boolean; }

/** Lifecycle/entry-point owner only; active targeting stays in AnalysisContext and
 * Lore Details. Creating this manager performs no reads, scans or subscriptions. */
export class LoreHistoryUI {
	private surfaces = new Map<MarkdownView, LoreHistorySurface>();
	private modals = new Set<Modal>();
	private opening = new Set<MarkdownView>();
	private capturing = new Set<TFile>();
	private pendingCaptures = new Map<TFile, PendingCapture>();
	private disposed = false;
	private generation = 0;
	readonly drafts: HistorySurfaceDrafts;
	constructor(private plugin: SagaPlugin) { this.drafts = new HistorySurfaceDrafts(plugin.app.vault, file => trashVaultEntry(plugin.app, file), (owner, action) => plugin.loreHistory.retainDraft(owner, action)); }
	private eligible(file: TFile): boolean { const scope = this.plugin.getActiveEffectiveLoreScope(); return !this.disposed && scope.status === 'ready' && !!scope.root && configuredPathContains(scope.root, file.path); }
	private targetSurface(file: TFile): LoreHistorySurface | undefined { const active = this.plugin.analysis.activeLeaf?.view; return active instanceof MarkdownView && active.file === file ? this.surfaces.get(active) : [...this.surfaces].find(([view]) => view.file === file)?.[1]; }
	async toggle(file: TFile): Promise<void> { const surface = this.targetSurface(file); if (surface) await surface.requestClose(); else await this.open(file); }
	async newState(file: TFile, current: () => boolean = () => true): Promise<void> {
		requireHistory(this.eligible(file) && current(), 'Choose a current Lore target.');
		const surface = this.targetSurface(file);
		if (surface) { await surface.runAfterDraft(async () => { surface.close(); await this.newState(file, current); }); return; }
		if (this.capturing.has(file)) return; this.capturing.add(file);
		let pending = this.pendingCaptures.get(file);
		if (!pending) {
			const generation = this.generation;
			const session = new HistorySurfaceSession(this.plugin, file, () => !this.disposed && generation === this.generation && pending!.current());
			pending = { session, draft: null, current }; this.pendingCaptures.set(file, pending); this.plugin.addChild(session);
		} else pending.current = current;
		const { session } = pending;
		try {
			if (!pending.draft) { await session.refresh(false); pending.draft = await session.prepare({ kind: 'save-state' }); }
			const draft = pending.draft, result = await draft.commit();
			requireHistory(result && draft.proposal?.stateId && session.current(), 'The saved-state target changed.');
			this.pendingCaptures.delete(file);
			this.plugin.removeChild(session); new Notice('State saved.');
		} catch (error) { if (!pending.draft || !this.pendingCaptures.has(file)) { this.pendingCaptures.delete(file); this.plugin.removeChild(session); } throw error; } finally { this.capturing.delete(file); }
	}
	configure(file: TFile, current: () => boolean = () => true, focus?: HistoryConfigurationFocus): void {
		requireHistory(this.eligible(file) && current(), 'Choose a current Lore target.');
		const session = new HistorySurfaceSession(this.plugin, file, () => !this.disposed && current()); this.plugin.addChild(session);
		const modal = new ConfigureHistoryModal(session, this.drafts, () => { this.modals.delete(modal); this.plugin.removeChild(session); }, focus);
		this.modals.add(modal);
		try { modal.open(); } catch (error) { modal.close(); this.plugin.removeChild(session); throw error; }
	}
	configureTemplate(file: TFile): void {
		requireHistory(!this.disposed && new LoreTemplateAccess(this.plugin.app, () => this.plugin.settings.loreTemplateFolder).valid(file.path) === file, 'Choose a configured Lore template.');
		const session = new TemplateHistorySession(this.plugin, file); this.plugin.addChild(session);
		const modal = new ConfigureTemplateHistoryModal(session, () => { this.modals.delete(modal); this.plugin.removeChild(session); });
		this.modals.add(modal); try { modal.open(); } catch (error) { modal.close(); throw error; }
	}
	repairCreation(owner: HistoryOwnerScope): void {
		const generation = this.generation;
		const modal = new HistoryCreationRepairModal(this.plugin, owner, () => !this.disposed && this.generation === generation, () => this.modals.delete(modal));
		this.modals.add(modal); modal.open();
	}
	repairEvent(owner: HistoryOwnerScope): void {
		const generation = this.generation;
		const modal = new HistoryCreationRepairModal(this.plugin, owner, () => !this.disposed && this.generation === generation, () => this.modals.delete(modal), true);
		this.modals.add(modal); modal.open();
	}
	eventStates(file: TFile, projectId: string, source: string, current: () => boolean): void {
		const generation = this.generation;
		const modal = new EventLoreStatesModal(this.plugin, file, projectId, source, () => !this.disposed && this.generation === generation && current(), () => this.modals.delete(modal));
		this.modals.add(modal); try { modal.open(); } catch (error) { modal.close(); throw error; }
	}
	/** Opens the note's History; `focus` selects its state at that Event (or that state), also in a History already open. */
	async open(file: TFile, focus?: HistoryFocus): Promise<void> {
		requireHistory(this.eligible(file), 'Choose a Lore note in the active owner.');
		const generation = this.generation;
		const active = this.plugin.analysis.activeLeaf, leaves = this.plugin.app.workspace.getLeavesOfType('markdown');
		const leaf = active?.view instanceof MarkdownView && active.view.file === file ? active : leaves.find(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file) ?? active ?? this.plugin.app.workspace.getLeaf(false);
		if (!(leaf.view instanceof MarkdownView) || leaf.view.file !== file) await leaf.openFile(file);
		await this.plugin.app.workspace.revealLeaf(leaf);
		const view = leaf.view; requireHistory(view instanceof MarkdownView && view.file === file && this.eligible(file) && generation === this.generation, 'The native Lore target changed.');
		const open = this.surfaces.get(view);
		if (open) { if (focus) await open.focusEventState(focus); return; }
		if (this.opening.has(view)) return;
		this.opening.add(view);
		let session: HistorySurfaceSession | null = null, surface: LoreHistorySurface | null = null;
		try {
			session = new HistorySurfaceSession(this.plugin, file, () => !this.disposed && leaf.view === view && view.file === file); this.plugin.addChild(session);
			const ownedSession = session;
			surface = new LoreHistorySurface(this.plugin, session, view, this.drafts, focus => this.configure(file, ownedSession.current, focus), () => {
				this.surfaces.delete(view); if (surface) this.plugin.removeChild(surface); this.plugin.removeChild(ownedSession);
			}, focus ?? null);
			this.surfaces.set(view, surface); this.plugin.addChild(surface);
		} catch (error) { surface?.close(); if (session) this.plugin.removeChild(session); this.surfaces.delete(view); throw error; }
		finally { this.opening.delete(view); }
	}
	closeTargets(): void { this.generation++; for (const modal of [...this.modals]) modal.close(); this.modals.clear(); for (const surface of [...this.surfaces.values()]) surface.close(false); this.surfaces.clear(); this.opening.clear(); for (const pending of this.pendingCaptures.values()) this.plugin.removeChild(pending.session); this.pendingCaptures.clear(); }
	dispose(): void { this.disposed = true; this.closeTargets(); }
}

export function registerLoreHistoryUI(plugin: SagaPlugin): LoreHistoryUI {
	const ui = new LoreHistoryUI(plugin); plugin.register(() => ui.dispose());
	plugin.addCommand({ id: 'lore-history-template-configure', name: 'Configure history defaults for this lore template', checkCallback: checking => {
		const view = plugin.analysis.activeLeaf?.view, access = new LoreTemplateAccess(plugin.app, () => plugin.settings.loreTemplateFolder);
		if (!(view instanceof MarkdownView) || !view.file || access.valid(view.file.path) !== view.file) return false;
		if (!checking) { try { ui.configureTemplate(view.file); } catch (error) { new Notice(historyError(error)); } } return true;
	} });
	// The shared transition barrier also notifies after draft/history writes.
	// Only a real configuration change invalidates the target's ownership.
	const identity = () => JSON.stringify([plugin.settings.activeProjectId, plugin.settings.projects, plugin.settings.series]);
	let configuration = identity();
	plugin.register(plugin.subscribeProjectSettings(() => { const next = identity(); if (next !== configuration) { configuration = next; ui.closeTargets(); } }));
	plugin.registerEvent(plugin.app.workspace.on('editor-menu', (menu, editor, info) => {
		const file = info.file, scope = plugin.getActiveEffectiveLoreScope();
		if (!file || scope.status !== 'ready' || !scope.root || !configuredPathContains(scope.root, file.path)) return;
		menu.addItem(item => item.setTitle('Configure history for this section').setIcon('history').onClick(() => {
			const source = editor.getValue(), position = editor.getCursor();
			const from = source.split('\n').slice(0, position.line).reduce((sum, line) => sum + line.length + 1, 0) + position.ch;
			try { ui.configure(file, () => info.file === file, { from, expectedSource: source }); } catch (error) { new Notice(historyError(error)); }
		}));
	}));
	const target = () => { const view = plugin.analysis.activeLeaf?.view, scope = plugin.getActiveEffectiveLoreScope(); return view instanceof MarkdownView && view.file && scope.status === 'ready' && scope.root && configuredPathContains(scope.root, view.file.path) ? view.file : null; };
	for (const configure of [false, true]) plugin.addCommand({ id: configure ? 'lore-history-configure' : 'lore-history', name: configure ? 'Configure history for this Lore note' : 'Open history for this Lore note', checkCallback: checking => {
		const file = target(); if (!file) return false;
		if (!checking) void Promise.resolve().then(() => configure ? ui.configure(file) : ui.open(file)).catch(error => new Notice(historyError(error)));
		return true;
	} });
	return ui;
}
