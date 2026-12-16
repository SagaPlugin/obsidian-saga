import { MarkdownView, setIcon, TFile, type App, type WorkspaceLeaf } from 'obsidian';
import { createFrontmatterPreview, FrontmatterVisibility, propertiesBlockChanged } from './frontmatter-visibility';

interface Binding {
	view: MarkdownView;
	filePath: string;
	action: HTMLElement;
	frontmatter: FrontmatterVisibility;
	observer?: MutationObserver;
}

const SOURCE_MODE_LABEL = 'Obsidian Source mode displays YAML in the editor';

/**
 * The Lore header's frontmatter show/hide for native notes in the active manuscript, as a single
 * view-header action instead of a header bar. Saga's stacked manuscript editors are not native
 * Markdown leaves and keep hiding frontmatter as before.
 */
export class ManuscriptFrontmatterControl {
	private bindings = new Map<WorkspaceLeaf, Binding>();
	private disposed = false;

	constructor(private app: App, private eligible: (path: string) => boolean) {}

	sync(): void {
		if (this.disposed) return;
		const leaves = new Set(this.app.workspace.getLeavesOfType('markdown'));
		for (const [leaf, binding] of this.bindings) {
			if (!leaves.has(leaf) || leaf.view !== binding.view || binding.view.file?.path !== binding.filePath
				|| !binding.action.isConnected || !this.eligible(binding.filePath)) this.remove(leaf);
		}
		for (const leaf of leaves) {
			const view = leaf.view;
			if (!(view instanceof MarkdownView) || !(view.file instanceof TFile) || view.file.extension !== 'md'
				|| !this.eligible(view.file.path)) continue;
			this.render(this.bindings.get(leaf) ?? this.bind(leaf, view, view.file));
		}
	}

	dispose(): void {
		this.disposed = true;
		for (const leaf of [...this.bindings.keys()]) this.remove(leaf);
	}

	private bind(leaf: WorkspaceLeaf, view: MarkdownView, file: TFile): Binding {
		const preview = createFrontmatterPreview(view.contentEl.ownerDocument);
		view.contentEl.prepend(preview);
		const action = view.addAction('eye', 'Show frontmatter', () => {
			if (binding.frontmatter.unavailable(view)) return;
			binding.frontmatter.toggle(view);
			this.render(binding);
		});
		action.classList.add('saga-manuscript-frontmatter-action');
		const binding: Binding = { view, filePath: file.path, action, frontmatter: new FrontmatterVisibility(view.contentEl, preview) };
		const Observer = view.contentEl.ownerDocument.defaultView?.MutationObserver;
		if (Observer) {
			try {
				binding.observer = new Observer(records => {
					// Typing mutates only the editor content; the Properties block is rendered outside it.
					const relevant = records.filter(record => !(record.target as Element).closest?.('.cm-content'));
					if (!preview.isConnected || propertiesBlockChanged(relevant)) this.sync();
				});
				binding.observer.observe(view.contentEl, { childList: true, subtree: true });
			} catch { binding.observer?.disconnect(); binding.observer = undefined; }
		}
		this.bindings.set(leaf, binding);
		return binding;
	}

	private render(binding: Binding): void {
		const { view, frontmatter, action } = binding;
		if (!binding.frontmatter.preview.isConnected) view.contentEl.prepend(binding.frontmatter.preview);
		const visible = frontmatter.visible(view);
		const unavailable = frontmatter.unavailable(view);
		const label = unavailable ? SOURCE_MODE_LABEL : visible ? 'Hide frontmatter' : 'Show frontmatter';
		setIcon(action, visible ? 'eye-off' : 'eye');
		action.setAttribute('aria-label', label);
		action.setAttribute('aria-pressed', String(visible));
		action.setAttribute('aria-disabled', String(unavailable));
		action.classList.toggle('is-disabled', unavailable);
		frontmatter.apply(view);
	}

	private remove(leaf: WorkspaceLeaf): void {
		const binding = this.bindings.get(leaf);
		if (!binding) return;
		binding.observer?.disconnect();
		binding.frontmatter.release();
		binding.action.remove();
		this.bindings.delete(leaf);
	}
}
