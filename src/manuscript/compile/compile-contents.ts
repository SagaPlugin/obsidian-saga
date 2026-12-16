/**
 * What an export holds, as a read-only list beside the dialog: the folders and scenes of the resolved scope (lens
 * applied) in the Scene overview's Manuscript-column presentation. The panel is attached to the dialog's measured
 * edge, so the dialog itself never moves, and it scrolls on its own. It never selects or changes the scope; the
 * Binder stays the selection UI.
 */
import { setIcon } from 'obsidian';
import { binderCoreTitle } from '../../binder/binder-items';

export interface ContentsEntry { readonly path: string; readonly title: string; readonly depth: number; readonly folder: boolean }

/** Folder and scene rows for scene paths in Binder order; each folder appears once where its first scene does. */
export function contentsEntries(root: string, scenes: readonly string[]): ContentsEntry[] {
	const prefix = root ? root + '/' : '';
	const chain: string[] = [];
	const entries: ContentsEntry[] = [];
	for (const path of scenes) {
		const parts = path.startsWith(prefix) ? path.slice(prefix.length).split('/') : [path];
		for (let depth = 0; depth < parts.length - 1; depth++) {
			const folder = prefix + parts.slice(0, depth + 1).join('/');
			if (chain[depth] === folder) continue;
			chain.length = depth;
			chain.push(folder);
			entries.push({ path: folder, title: binderCoreTitle(parts[depth]!, true), depth, folder: true });
		}
		chain.length = parts.length - 1;
		const name = parts[parts.length - 1]!;
		entries.push({ path, title: binderCoreTitle(name, false, 'md'), depth: parts.length - 1, folder: false });
	}
	return entries;
}

const GAP = 8, WIDTH = 340;

export class CompileContentsPanel {
	private panel: HTMLElement | null = null;
	private entries: readonly ContentsEntry[] = [];
	private summary = '';
	private collapsed = new Set<string>();
	private observer: ResizeObserver | null = null;
	private readonly reposition = () => this.position();

	/** `anchor` is the dialog's list button: a panel that must overlap the dialog starts below it, leaving it reachable. */
	constructor(private readonly modalEl: HTMLElement, private readonly containerEl: HTMLElement, private readonly anchor: () => HTMLElement | null) {}

	get isOpen(): boolean { return this.panel !== null; }

	/** Show or refresh the list; it stays open across dialog re-renders. */
	show(entries: readonly ContentsEntry[], summary: string): void {
		this.entries = entries;
		this.summary = summary;
		if (!this.panel) {
			this.panel = this.containerEl.createDiv({ cls: 'saga-compile-contents', attr: { role: 'region', 'aria-label': 'Exported folders and scenes' } });
			const win = this.modalEl.win;
			this.observer = new (win as Window & typeof globalThis).ResizeObserver(this.reposition);
			this.observer.observe(this.modalEl);
			win.addEventListener('resize', this.reposition);
		}
		this.renderList();
		this.position();
	}

	update(entries: readonly ContentsEntry[], summary: string): void {
		if (this.panel) this.show(entries, summary);
	}

	hide(): void {
		this.observer?.disconnect();
		this.observer = null;
		this.modalEl.win.removeEventListener('resize', this.reposition);
		this.panel?.remove();
		this.panel = null;
	}

	/**
	 * Beside the dialog's right edge, else its left edge. In a window too narrow for either it overlaps the dialog's
	 * right side below the list button, so the dialog's title, close button and the button itself stay in reach.
	 */
	private position(): void {
		if (!this.panel) return;
		const rect = this.modalEl.getBoundingClientRect(), viewport = this.modalEl.win.innerWidth;
		const width = Math.min(WIDTH, viewport - 2 * GAP);
		let left = rect.right + GAP;
		if (left + width > viewport - GAP) left = rect.left - GAP - width >= GAP ? rect.left - GAP - width : Math.max(GAP, viewport - GAP - width);
		const overlapping = left < rect.right && left + width > rect.left;
		const top = overlapping ? Math.min(rect.bottom - 120, (this.anchor()?.getBoundingClientRect().bottom ?? rect.top) + GAP) : rect.top;
		this.panel.toggleClass('is-overlapping', overlapping);
		this.panel.setCssProps({ '--saga-compile-contents-left': `${Math.round(left)}px`, '--saga-compile-contents-top': `${Math.round(top)}px`,
			'--saga-compile-contents-width': `${Math.round(width)}px`, '--saga-compile-contents-height': `${Math.round(rect.bottom - top)}px` });
	}

	private renderList(): void {
		const panel = this.panel!;
		const scroll = panel.querySelector('.saga-compile-contents-scroller')?.scrollTop ?? 0;
		panel.empty();
		const header = panel.createDiv({ cls: 'saga-compile-contents-header' });
		header.createDiv({ cls: 'saga-compile-contents-title', text: 'In this export' });
		header.createDiv({ cls: 'saga-compile-contents-summary', text: this.summary });
		const scroller = panel.createDiv({ cls: 'saga-compile-contents-scroller', attr: { tabindex: '0' } });
		const table = scroller.createEl('table', { cls: 'saga-so-table' });
		table.createEl('thead').createEl('tr').createEl('th', { text: 'Manuscript' });
		const body = table.createEl('tbody');
		let hiddenBelow: number | null = null;
		for (const entry of this.entries) {
			if (hiddenBelow !== null && entry.depth > hiddenBelow) continue;
			hiddenBelow = null;
			const row = body.createEl('tr', { cls: `saga-so-row ${entry.folder ? 'is-folder' : 'is-scene'}`, attr: { 'aria-level': String(entry.depth + 1) } });
			const inner = row.createEl('td', { cls: 'saga-so-title' }).createDiv({ cls: 'saga-so-title-inner' });
			inner.setCssProps({ '--saga-so-depth': String(entry.depth) });
			if (entry.folder) {
				const collapsed = this.collapsed.has(entry.path);
				if (collapsed) hiddenBelow = entry.depth;
				const toggle = inner.createEl('button', { cls: 'clickable-icon saga-so-toggle', attr: { type: 'button', 'data-path': entry.path,
					'aria-label': `${collapsed ? 'Expand' : 'Collapse'} ${entry.title}`, 'aria-expanded': String(!collapsed) } });
				setIcon(toggle, collapsed ? 'chevron-right' : 'chevron-down');
				toggle.addEventListener('click', () => {
					if (collapsed) this.collapsed.delete(entry.path); else this.collapsed.add(entry.path);
					this.renderList();
					this.panel?.querySelector<HTMLElement>(`button[data-path="${CSS.escape(entry.path)}"]`)?.focus();
				});
			} else inner.createSpan({ cls: 'saga-so-toggle-spacer' });
			setIcon(inner.createSpan({ cls: `saga-so-node-icon ${entry.folder ? 'is-folder' : 'is-scene'}`, attr: { 'aria-hidden': 'true' } }), entry.folder ? 'folder' : 'file-text');
			inner.createSpan({ cls: 'saga-so-node-title', text: entry.title, attr: { title: entry.path } });
		}
		scroller.scrollTop = scroll;
	}
}
