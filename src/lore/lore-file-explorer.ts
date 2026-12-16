import { Platform, type App, type WorkspaceLeaf } from 'obsidian';
import { EffectiveLoreIndex } from './lore-index';

const ROW_SELECTOR = '.nav-file-title, .nav-folder-title';
const TREE_SELECTOR = '.nav-files-container';
const PATH_SELECTOR = '[data-path]';
const CLASSES = ['saga-lore-book', 'saga-lore-series', 'saga-lore-other', 'saga-lore-unclassified',
	'saga-lore-correction', 'saga-lore-applicable', 'saga-lore-folder'] as const;

interface LeafBinding { container: HTMLElement; tree: HTMLElement; observer: MutationObserver; }
interface WaitingLeaf { container: HTMLElement; observer: MutationObserver; }

/** Replaceable, read-only adapter for rendered native File Explorer rows. */
export class LoreFileExplorerAdapter {
	private bindings = new Map<WorkspaceLeaf, LeafBinding>();
	private waiting = new Map<WorkspaceLeaf, WaitingLeaf>();
	private incompatible = new Map<WorkspaceLeaf, HTMLElement>();
	private unsubscribe: (() => void) | undefined;
	private pendingPaths = new Set<string>();
	private refreshAll = false;
	private frame: number | undefined;
	private disposed = false;

	constructor(private app: App, private index: EffectiveLoreIndex) {
		this.unsubscribe = index.subscribe(paths => this.schedule(paths));
	}

	rebind(): void {
		if (this.disposed) return;
		if (Platform.isMobile) { this.clearBindings(); return; }
		try { this.bindLeaves(); }
		catch { this.clearBindings(); }
	}

	private bindLeaves(): void {
		const leaves = new Set(this.app.workspace.getLeavesOfType('file-explorer'));
		for (const [leaf, binding] of this.bindings) {
			if (!leaves.has(leaf) || leaf.view.containerEl !== binding.container || !binding.tree.isConnected
				|| binding.container.querySelector(TREE_SELECTOR) !== binding.tree) {
				this.unbind(leaf);
			}
		}
		for (const [leaf, container] of this.incompatible) {
			if (!leaves.has(leaf) || leaf.view.containerEl !== container) this.incompatible.delete(leaf);
		}
		for (const [leaf, waiting] of this.waiting) {
			if (!leaves.has(leaf) || leaf.view.containerEl !== waiting.container) this.stopWaiting(leaf);
		}
		for (const leaf of leaves) {
			if (this.bindings.has(leaf) || this.incompatible.has(leaf)) continue;
			const container = leaf.view.containerEl;
			const tree = container?.querySelector<HTMLElement>(TREE_SELECTOR);
			if (!tree) { if (container) this.waitForTree(leaf, container); continue; }
			this.stopWaiting(leaf);
			try {
				const Observer = tree.ownerDocument.defaultView?.MutationObserver;
				if (!Observer) { this.clearClasses(container); continue; }
				const observer = new Observer(records => this.changedRows(tree, records));
				observer.observe(tree, { childList: true, subtree: true, attributes: true, attributeFilter: ['data-path'] });
				this.bindings.set(leaf, { container, tree, observer });
				this.paintTree(tree);
			} catch { this.clearClasses(container); this.incompatible.set(leaf, container); }
		}
	}

	dispose(): void {
		this.disposed = true;
		this.unsubscribe?.(); this.unsubscribe = undefined;
		if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
		this.frame = undefined; this.clearBindings(); this.incompatible.clear(); this.pendingPaths.clear();
	}

	private schedule(paths?: readonly string[]): void {
		if (this.disposed) return;
		if (!paths) this.refreshAll = true;
		else for (const path of paths) {
			this.pendingPaths.add(path);
			let parent = path.slice(0, path.lastIndexOf('/'));
			while (parent) { this.pendingPaths.add(parent); parent = parent.slice(0, parent.lastIndexOf('/')); }
		}
		if (this.frame !== undefined) return;
		this.frame = window.requestAnimationFrame(() => {
			this.frame = undefined;
			this.rebind();
			const pathsToPaint = this.refreshAll ? null : new Set(this.pendingPaths);
			this.refreshAll = false; this.pendingPaths.clear();
			for (const { tree } of this.bindings.values()) {
				try {
					if (!pathsToPaint) this.paintTree(tree);
					else for (const row of Array.from(tree.querySelectorAll<HTMLElement>(ROW_SELECTOR))) {
						const path = this.rowPath(row);
						if (path && pathsToPaint.has(path)) this.paint(row);
					}
				} catch { this.disableTree(tree); }
			}
		});
	}

	private changedRows(tree: HTMLElement, records: MutationRecord[]): void {
		if (!tree.isConnected) { this.rebind(); return; }
		try {
			for (const record of records) {
				if (record.target.nodeType === 1) {
					const target = record.target as HTMLElement;
					const row = target.closest<HTMLElement>(ROW_SELECTOR);
					if (row && tree.contains(row)) this.paint(row);
					if (record.type === 'attributes' && record.attributeName === 'data-path') {
						for (const childRow of Array.from(target.querySelectorAll<HTMLElement>(ROW_SELECTOR))) this.paint(childRow);
					}
				}
				for (const node of Array.from(record.addedNodes)) if (node.nodeType === 1) {
					const element = node as HTMLElement;
					if (element.matches(ROW_SELECTOR)) this.paint(element);
					for (const row of Array.from(element.querySelectorAll<HTMLElement>(ROW_SELECTOR))) this.paint(row);
				}
			}
		} catch { this.disableTree(tree); }
	}

	private paintTree(tree: HTMLElement): void {
		try { for (const row of Array.from(tree.querySelectorAll<HTMLElement>(ROW_SELECTOR))) this.paint(row); }
		catch { this.disableTree(tree); }
	}

	private paint(row: HTMLElement): void {
		this.clearRow(row);
		const path = this.rowPath(row);
		if (!path || !this.index.contains(path)) return;
		if (row.matches('.nav-folder-title')) {
			const count = this.index.getApplicableDescendantCount(path);
			if (count > 0) { row.classList.add('saga-lore-folder'); row.setAttribute('data-saga-lore-count', String(count)); }
			return;
		}
		const candidate = this.index.get(path);
		if (!candidate) return;
		const applicability = candidate.applicability;
		if (applicability.applicable) row.classList.add('saga-lore-applicable');
		switch (applicability.kind) {
			case 'book': row.classList.add('saga-lore-book'); break;
			case 'series-wide': row.classList.add('saga-lore-series'); break;
			case 'other-book': row.classList.add('saga-lore-other'); break;
			case 'unclassified': row.classList.add('saga-lore-unclassified'); break;
			case 'stale':
				row.classList.add('saga-lore-correction');
				if (!applicability.applicable) row.classList.add('saga-lore-other');
				break;
			case 'malformed': case 'conflicting': row.classList.add('saga-lore-correction'); break;
		}
	}

	private rowPath(row: HTMLElement): string | null {
		const owner = row.matches(PATH_SELECTOR) ? row : row.closest<HTMLElement>(PATH_SELECTOR);
		return owner?.getAttribute('data-path') ?? null;
	}
	private clearRow(row: HTMLElement): void { row.classList.remove(...CLASSES); row.removeAttribute('data-saga-lore-count'); }
	private clearClasses(container: HTMLElement): void {
		for (const row of Array.from(container.querySelectorAll<HTMLElement>(ROW_SELECTOR))) this.clearRow(row);
	}
	private disableTree(tree: HTMLElement): void {
		for (const [leaf, binding] of this.bindings) if (binding.tree === tree) {
			this.unbind(leaf); this.incompatible.set(leaf, binding.container); break;
		}
	}
	private unbind(leaf: WorkspaceLeaf): void {
		const binding = this.bindings.get(leaf); if (!binding) return;
		binding.observer.disconnect(); this.clearClasses(binding.container); this.bindings.delete(leaf);
	}
	private waitForTree(leaf: WorkspaceLeaf, container: HTMLElement): void {
		if (this.waiting.get(leaf)?.container === container) return;
		this.stopWaiting(leaf);
		this.clearClasses(container);
		try {
			const Observer = container.ownerDocument.defaultView?.MutationObserver;
			if (!Observer) { this.incompatible.set(leaf, container); return; }
			const observer = new Observer(() => {
				if (container.querySelector(TREE_SELECTOR)) this.rebind();
			});
			observer.observe(container, { childList: true, subtree: true });
			this.waiting.set(leaf, { container, observer });
			if (container.querySelector(TREE_SELECTOR)) this.rebind();
		} catch { this.stopWaiting(leaf); this.incompatible.set(leaf, container); }
	}
	private stopWaiting(leaf: WorkspaceLeaf): void {
		const waiting = this.waiting.get(leaf); if (!waiting) return;
		waiting.observer.disconnect(); this.waiting.delete(leaf);
	}
	private clearBindings(): void {
		for (const leaf of [...this.bindings.keys()]) this.unbind(leaf);
		for (const leaf of [...this.waiting.keys()]) this.stopWaiting(leaf);
	}
}
