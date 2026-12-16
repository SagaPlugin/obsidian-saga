import { MarkdownView, Notice, setIcon, TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { EffectiveLoreIndex } from '../lore-index';
import { LoreManualAssignment, type LoreAssignmentChoice } from './lore-assignment';
import type { LoreIndexState } from '../lore-index';
import type { SagaProject } from '../../core/projects';
import { createFrontmatterPreview, FrontmatterVisibility, propertiesBlockChanged } from '../../manuscript/editor/frontmatter-visibility';

interface VisibilityBinding {
	path: string;
	control: FrontmatterVisibility;
	observer?: MutationObserver;
}

interface ControlBinding {
	host: HTMLElement;
	bar: HTMLElement;
	filePath: string;
	expanded: boolean;
	observer?: MutationObserver;
	resizeObserver?: ResizeObserver;
}

/** A small, visible metadata strip on native notes in the active effective lore root. */
export class LoreScopeControl {
	private bindings = new Map<WorkspaceLeaf, ControlBinding>();
	private unsubscribe: (() => void) | undefined;
	private disposed = false;
	private pending = new Set<string>();
	private visibility = new Map<WorkspaceLeaf, VisibilityBinding>();

	constructor(private app: App, private index: EffectiveLoreIndex, private assignments: LoreManualAssignment,
		private state: () => LoreIndexState) {
		this.unsubscribe = index.subscribe(() => this.sync());
	}

	sync(): void {
		if (this.disposed) return;
		for (const [leaf, binding] of this.visibility) {
			if (!(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== binding.path || !this.index.contains(binding.path)
				|| !this.app.workspace.getLeavesOfType('markdown').includes(leaf)) {
				binding.observer?.disconnect(); binding.control.release(); this.visibility.delete(leaf);
			} else binding.control.apply(leaf.view);
		}
		for (const leaf of this.app.workspace.getLeavesOfType('markdown')) {
			const view = leaf.view;
			if (view instanceof MarkdownView && view.file instanceof TFile && view.file.extension === 'md'
				&& this.index.contains(view.file.path) && !this.visibility.has(leaf)) this.bindVisibility(leaf, view, view.file).control.apply(view);
		}
		const scope = this.index.effectiveScope;
		const state = this.state();
		const members = scope.seriesId ? state.projects.filter(project => project.seriesId === scope.seriesId) : [];
		const leaves = new Set(this.app.workspace.getLeavesOfType('markdown'));
		for (const [leaf, binding] of this.bindings) {
			if (!leaves.has(leaf) || !(leaf.view instanceof MarkdownView) || leaf.view.contentEl !== binding.host
				|| leaf.view.file?.path !== binding.filePath || !binding.bar.isConnected || !this.showFor(binding.filePath)) {
				this.remove(leaf);
			}
		}
		for (const leaf of leaves) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !(view.file instanceof TFile) || !this.showFor(view.file.path)) continue;
			let binding = this.bindings.get(leaf);
			if (!binding) {
				const bar = view.contentEl.ownerDocument.createElement('div');
				bar.className = 'saga-lore-scope-control';
				bar.setAttribute('role', 'group'); bar.setAttribute('aria-label', 'Lore metadata');
				view.contentEl.prepend(bar);
				binding = { host: view.contentEl, bar, filePath: view.file.path,
					expanded: false };
				const Observer = view.contentEl.ownerDocument.defaultView?.MutationObserver;
				if (Observer) {
					try {
						binding.observer = new Observer(() => {
							if (!bar.isConnected) this.sync();
						});
						binding.observer.observe(view.contentEl, { childList: true, subtree: true });
					} catch { binding.observer?.disconnect(); binding.observer = undefined; }
				}
				this.bindings.set(leaf, binding);
				const Resize = view.contentEl.ownerDocument.defaultView?.ResizeObserver;
				if (Resize) {
					const currentBinding = binding;
					try {
						binding.resizeObserver = new Resize(() => this.updateOverflow(currentBinding));
						binding.resizeObserver.observe(bar);
					} catch { binding.resizeObserver?.disconnect(); binding.resizeObserver = undefined; }
				}
			}
			this.render(leaf, view, view.file, binding, members);
		}
	}

	dispose(): void {
		this.disposed = true; this.unsubscribe?.(); this.unsubscribe = undefined;
		for (const leaf of [...this.bindings.keys()]) this.remove(leaf);
		this.pending.clear();
		for (const binding of this.visibility.values()) { binding.observer?.disconnect(); binding.control.release(); }
		this.visibility.clear();
	}

	/** Lore Details moves the existing per-native-leaf toggle here without changing global Properties settings. */
	frontmatterFor(file: TFile): { visible: boolean; unavailable: boolean; toggle: () => void } | null {
		const leaves = this.app.workspace.getLeavesOfType('markdown');
		const recent = this.app.workspace.getMostRecentLeaf(this.app.workspace.rootSplit);
		const leaf = leaves.find(leaf => leaf === recent && leaf.view instanceof MarkdownView && leaf.view.file === file)
			?? leaves.find(leaf => leaf.view instanceof MarkdownView && leaf.view.file === file);
		if (!leaf || !(leaf.view instanceof MarkdownView)) return null;
		const view = leaf.view;
		let binding = this.visibility.get(leaf);
		if (binding && binding.path !== file.path) {
			binding.observer?.disconnect(); binding.control.release(); this.visibility.delete(leaf); binding = undefined;
		}
		binding ??= this.bindVisibility(leaf, view, file);
		const control = binding.control; control.apply(view);
		return { visible: control.visible(view), unavailable: control.unavailable(view), toggle: () => { control.toggle(view); control.apply(view); } };
	}

	/**
	 * Lore notes open with frontmatter hidden in this leaf only; a manual toggle then persists while the
	 * leaf shows the note. Source-mode YAML and Obsidian's global Properties setting are untouched.
	 */
	private bindVisibility(leaf: WorkspaceLeaf, view: MarkdownView, file: TFile): VisibilityBinding {
		const preview = createFrontmatterPreview(view.contentEl.ownerDocument); view.contentEl.prepend(preview);
		const control = new FrontmatterVisibility(view.contentEl, preview);
		control.override = 'hidden';
		const binding: VisibilityBinding = { path: file.path, control };
		const Observer = view.contentEl.ownerDocument.defaultView?.MutationObserver;
		if (Observer) {
			try {
				binding.observer = new Observer(records => {
					// Typing mutates only the editor content; the Properties block is rendered outside it.
					if (propertiesBlockChanged(records.filter(record => !(record.target as Element).closest?.('.cm-content')))) control.apply(view);
				});
				binding.observer.observe(view.contentEl, { childList: true, subtree: true });
			} catch { binding.observer?.disconnect(); binding.observer = undefined; }
		}
		this.visibility.set(leaf, binding);
		return binding;
	}

	private showFor(path: string): boolean {
		const scope = this.index.effectiveScope;
		return scope.status === 'ready' && scope.source === 'series' && this.index.contains(path)
			&& !!this.index.get(path);
	}

	private render(leaf: WorkspaceLeaf, view: MarkdownView, file: TFile, binding: ControlBinding, members: SagaProject[]): void {
		const candidate = this.index.get(file.path);
		if (!candidate) return;
		const { bar } = binding;
		bar.replaceChildren();
		bar.classList.toggle('saga-lore-scope-collapsed', !binding.expanded);
		const doc = bar.ownerDocument;
		const top = doc.createElement('div'); top.className = 'saga-lore-scope-top'; bar.append(top);
		const scope = this.index.effectiveScope;
		const seriesLore = scope.source === 'series';
		const title = doc.createElement('span'); title.className = 'saga-lore-scope-label'; title.textContent = seriesLore ? 'Lore scope' : 'Lore'; top.append(title);
		const choices = doc.createElement('div'); choices.className = 'saga-lore-scope-choices'; top.append(choices);
		const tools = doc.createElement('div'); tools.className = 'saga-lore-scope-tools'; top.append(tools);
		let collapse: HTMLButtonElement | undefined;
		if (seriesLore) {
			collapse = doc.createElement('button'); collapse.type = 'button';
			collapse.className = 'saga-lore-scope-tool saga-lore-collapse-tool saga-lore-collapse-unneeded';
			collapse.setAttribute('aria-label', binding.expanded ? 'Collapse lore scope' : 'Expand lore scope');
			collapse.setAttribute('aria-expanded', String(binding.expanded));
			collapse.title = binding.expanded ? 'Collapse lore scope' : 'Expand lore scope';
			setIcon(collapse, binding.expanded ? 'chevron-up' : 'chevron-down');
			collapse.addEventListener('click', () => { binding.expanded = !binding.expanded; this.render(leaf, view, file, binding, members); });
		}
		const waiting = this.pending.has(file.path);
		if (collapse) tools.append(collapse);
		const blocked = ['malformed', 'stale', 'conflicting'].includes(candidate.applicability.kind);
		if (seriesLore) {
			this.button(choices, 'Unclassified', candidate.applicability.kind === 'unclassified', blocked || waiting,
				() => { void this.apply(leaf, file, { kind: 'unclassified' }); });
			this.button(choices, 'Series-wide', candidate.applicability.kind === 'series-wide', blocked || waiting,
				() => { void this.apply(leaf, file, { kind: 'series-wide' }); });
			for (const member of members) {
				const selected = candidate.applicability.validIds.includes(member.id);
				this.button(choices, member.name, selected, blocked || waiting,
					() => this.toggle(leaf, file, member.id));
			}
		}
		if (seriesLore && blocked) {
			const warning = doc.createElement('span'); warning.className = 'saga-lore-scope-warning';
			warning.textContent = 'Correct saga-books in properties before changing assignments.'; bar.append(warning);
		}
		this.updateOverflow(binding);
	}

	private updateOverflow(binding: ControlBinding): void {
		const buttons = Array.from(binding.bar.querySelectorAll<HTMLButtonElement>('.saga-lore-scope-choice'));
		const first = buttons[0];
		if (!first) { binding.bar.classList.toggle('saga-lore-scope-overflow', false); return; }
		const collapse = binding.bar.querySelector<HTMLButtonElement>('.saga-lore-collapse-tool');
		collapse?.classList.add('saga-lore-collapse-unneeded');
		const needsCollapse = buttons.some(button => button.offsetTop > first.offsetTop + 1);
		collapse?.classList.toggle('saga-lore-collapse-unneeded', !needsCollapse);
		const firstTop = first.offsetTop;
		const wrapped = buttons.some(button => button.offsetTop > firstTop + 1);
		const firstRowHeight = Math.max(...buttons.filter(button => button.offsetTop <= firstTop + 1)
			.map(button => button.offsetHeight));
		if (firstRowHeight > 0) binding.bar.setCssProps({ '--saga-lore-first-row-height': `${firstRowHeight}px` });
		binding.bar.classList.toggle('saga-lore-scope-overflow', wrapped);
		if (collapse) {
			collapse.disabled = !needsCollapse;
			collapse.setAttribute('aria-hidden', String(!needsCollapse));
		}
		for (const button of buttons) {
			const hidden = wrapped && !binding.expanded && button.offsetTop > firstTop + 1;
			button.tabIndex = hidden ? -1 : 0;
			button.setAttribute('aria-hidden', String(hidden));
		}
	}

	private button(parent: HTMLElement, label: string, selected: boolean, disabled: boolean, action: () => void): void {
		const button = parent.ownerDocument.createElement('button'); button.type = 'button';
		button.className = 'saga-lore-scope-choice'; button.textContent = label;
		button.setAttribute('aria-pressed', String(selected)); button.disabled = disabled;
		button.addEventListener('click', action); parent.append(button);
	}

	private toggle(leaf: WorkspaceLeaf, file: TFile, projectId: string): void {
		const candidate = this.index.get(file.path); if (!candidate) return;
		const ids = new Set(candidate.applicability.validIds);
		if (ids.has(projectId)) ids.delete(projectId); else ids.add(projectId);
		const choice: LoreAssignmentChoice = ids.size ? { kind: 'books', projectIds: [...ids] } : { kind: 'unclassified' };
		void this.apply(leaf, file, choice);
	}

	private async apply(leaf: WorkspaceLeaf, file: TFile, choice: LoreAssignmentChoice): Promise<void> {
		if (this.pending.has(file.path) || !this.showFor(file.path)
			|| !(leaf.view instanceof MarkdownView) || leaf.view.file?.path !== file.path) return;
		this.pending.add(file.path); this.sync();
		try {
			const scope = this.index.effectiveScope;
			const shown = this.index.get(file.path)?.applicability;
			await this.assignments.assign(file, choice, scope, this.state().projects,
				() => this.index.effectiveScope.projectId === scope.projectId && this.index.effectiveScope.root === scope.root
					&& this.showFor(file.path) && leaf.view instanceof MarkdownView && leaf.view.file?.path === file.path,
				shown ? { kind: shown.kind, ids: shown.ids } : undefined);
		} catch (error) {
			new Notice(`Lore assignment failed: ${error instanceof Error ? error.message : 'unknown error'}`);
		} finally {
			this.index.modified(file); await this.index.whenIdle();
			this.pending.delete(file.path); this.sync();
		}
	}

	private remove(leaf: WorkspaceLeaf): void {
		const binding = this.bindings.get(leaf); if (!binding) return;
		binding.observer?.disconnect();
		binding.resizeObserver?.disconnect();
		binding.bar.remove(); this.bindings.delete(leaf);
	}
}
