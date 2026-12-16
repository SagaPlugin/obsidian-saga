import { getFrontMatterInfo, type MarkdownView } from 'obsidian';

const HIDDEN_CLASS = 'saga-lore-native-frontmatter-hidden';
const SHOWN_CLASS = 'saga-lore-native-frontmatter-shown';

export function createFrontmatterPreview(doc: Document): HTMLElement {
	const preview = doc.createElement('pre');
	preview.className = 'saga-lore-frontmatter-preview'; preview.hidden = true;
	preview.setAttribute('aria-label', 'Frontmatter preview');
	return preview;
}

export function isSourceMode(view: MarkdownView): boolean {
	return view.getMode() === 'source' && !!view.contentEl.querySelector('.markdown-source-view.mod-cm6:not(.is-live-preview)');
}

/** True when a DOM mutation added or removed a rendered Properties block. */
export function propertiesBlockChanged(records: readonly MutationRecord[]): boolean {
	return records.some(record => [...Array.from(record.addedNodes), ...Array.from(record.removedNodes)]
		.some(node => node.nodeType === 1 && ((node as Element).matches('.metadata-container')
			|| !!(node as Element).querySelector('.metadata-container'))));
}

/**
 * One leaf's per-note frontmatter show/hide. It toggles the rendered native Properties block, or
 * shows a read-only live preview when that block is absent; Obsidian's global Properties setting
 * is never changed, and Source-mode YAML is outside the toggle.
 */
export class FrontmatterVisibility {
	override: 'shown' | 'hidden' | null = null;
	private native: HTMLElement | null = null;

	constructor(private host: HTMLElement, readonly preview: HTMLElement) {}

	nativeBlock(view: MarkdownView): HTMLElement | null {
		const modeClass = view.getMode() === 'preview' ? 'markdown-preview-view' : 'markdown-source-view';
		return Array.from(this.host.querySelectorAll<HTMLElement>('.metadata-container'))
			.find(element => {
				if (element.closest('.markdown-embed, .canvas-node')) return false;
				const surface = element.closest('.markdown-source-view, .markdown-preview-view');
				return !surface || surface.classList.contains(modeClass);
			}) ?? null;
	}

	visible(view: MarkdownView): boolean {
		if (this.override === 'shown') return true;
		if (this.override === 'hidden') return false;
		const native = this.nativeBlock(view);
		return !!native && native.ownerDocument.defaultView?.getComputedStyle(native).display !== 'none'
			&& native.getClientRects().length > 0;
	}

	/** Source mode shows the YAML in the editor itself, so there is nothing to toggle. */
	unavailable(view: MarkdownView): boolean {
		return isSourceMode(view) && !this.nativeBlock(view);
	}

	toggle(view: MarkdownView): void {
		this.override = this.visible(view) ? 'hidden' : 'shown';
	}

	apply(view: MarkdownView): void {
		const native = this.nativeBlock(view);
		if (this.native && this.native !== native) this.native.classList.remove(HIDDEN_CLASS, SHOWN_CLASS);
		this.native = native;
		native?.classList.toggle(HIDDEN_CLASS, this.override === 'hidden');
		native?.classList.toggle(SHOWN_CLASS, this.override === 'shown');
		// Hidden tabs have no layout boxes. That is not evidence that native Properties is unavailable.
		if (this.override !== 'shown' || this.host.getClientRects().length === 0
			|| (native && native.getClientRects().length > 0) || isSourceMode(view)) {
			this.preview.hidden = true; this.preview.textContent = ''; return;
		}
		const info = getFrontMatterInfo(view.getViewData());
		this.preview.textContent = info.exists ? `---\n${info.frontmatter}\n---` : 'No frontmatter in this note.';
		this.preview.hidden = false;
	}

	release(): void {
		this.native?.classList.remove(HIDDEN_CLASS, SHOWN_CLASS);
		this.native = null;
		this.preview.remove();
	}
}
