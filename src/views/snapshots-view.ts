import { ItemView, Modal, Notice, Setting, setIcon, setTooltip, TFile, TFolder, type TAbstractFile, type WorkspaceLeaf } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import type SagaPlugin from '../main';
import { segmentedControl } from './editorial-view';
import { actionButton, actionIconButton } from '../shared/action-button';
import { confirmAction } from '../shared/confirm-action';
import { trashVaultEntry } from '../shared/vault-trash';
import { cleanVaultPath, containsPath } from '../snapshots/snapshot-paths';
import { CreateSnapshotModal, packageChoice } from '../snapshots/snapshot-modals';
import { compareScene, prepareComparisonInput, type ComparisonBasis, type ComparisonHunk } from '../snapshots/snapshot-compare';
import { createSnapshotReader } from '../snapshots/review/review-reader';
import { SystemTrashRefused, type SnapshotPackage } from '../snapshots/snapshot-store';
import { bindSearchDropdown } from '../shared/search-dropdown';
import { currentVersion, legacyVersion, packageVersion, type ComparableVersion } from '../snapshots/workspace/snapshot-versions';
import { buildOverview, compareOverview, overviewTotals, type Overview, type OverviewRow } from '../snapshots/workspace/snapshot-overview';

export const VIEW_TYPE_SNAPSHOTS = 'saga-snapshots';

/**
 * The Snapshots workspace (docs/architecture.md › Snapshots workspace): the active book's archive with search and scope filters, a read-only
 * preview in captured order, management (label, description, deletion) and comparison of two versions with an
 * overview and a side-by-side scene view, then **Review in manuscript** through the ordinary stack. It is
 * administrative: no editor, no live write. The protected store emits no events, so the archive is listed when
 * opened, after the workspace's own actions, after any snapshot operation and on Refresh.
 */
type Entry =
	| { kind: 'package'; key: string; pkg: SnapshotPackage; title: string; scope: string; date: number; scenes: number | null }
	| { kind: 'legacy'; key: string; item: TAbstractFile; title: string; scope: string; date: number; scenes: number | null };
type Filter = 'all' | 'scene' | 'folder' | 'manuscript' | 'legacy';
type Tab = 'preview' | 'compare';

const FILTERS: readonly { id: Filter; label: string }[] = [
	{ id: 'all', label: 'All' }, { id: 'scene', label: 'Scenes' }, { id: 'folder', label: 'Folders' }, { id: 'manuscript', label: 'Manuscript' }, { id: 'legacy', label: 'Older' },
];
const SCOPE_NAMES: Record<string, string> = { scene: 'Scene', file: 'File', folder: 'Folder', manuscript: 'Whole manuscript', legacy: 'Older snapshot' };
const CLASS_NAMES: Record<string, string> = {
	modified: 'Modified', unchanged: 'Unchanged', added: 'Added', removed: 'Removed', renamed: 'Renamed', moved: 'Moved',
	reordered: 'Reordered', 'not-covered': 'Not covered', unmatched: 'Unmatched', unavailable: 'Unavailable', pending: 'Comparing…',
};
const sceneName = (path: string) => path.split('/').pop()?.replace(/\.md$/iu, '') ?? path;
const dateOf = (time: number) => new Date(time).toLocaleString(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });

class LabelModal extends Modal {
	constructor(app: SagaPlugin['app'], private label: string, private description: string, private save: (label: string, description: string) => Promise<boolean>) { super(app); }
	onOpen(): void {
		this.titleEl.setText('Edit snapshot label');
		let label = this.label, description = this.description;
		new Setting(this.contentEl).setName('Label').addText(input => input.setValue(label).onChange(value => { label = value; }));
		new Setting(this.contentEl).setName('Description').setDesc('Optional.').addTextArea(input => input.setValue(description).onChange(value => { description = value; }));
		const buttons = this.contentEl.createDiv('modal-button-container');
		buttons.createEl('button', { text: 'Cancel' }).addEventListener('click', () => this.close());
		const save = buttons.createEl('button', { text: 'Save', cls: 'mod-cta' });
		save.addEventListener('click', () => { save.disabled = true; void this.save(label, description).then(done => { if (done) this.close(); else save.disabled = false; }); });
	}
	onClose(): void { this.contentEl.empty(); }
}

export class SnapshotsView extends ItemView {
	private entries: Entry[] = [];
	private ignored: { path: string; reason: string }[] = [];
	private selected: string | null = null;
	private filter: Filter = 'all';
	private query = '';
	private tab: Tab = 'preview';
	private basis: ComparisonBasis = 'prose';
	private compareWith = 'current';
	private focus: { paths: string[]; title: string } | null = null;
	private projectId: string | null = null;
	private listing = 0;
	private work: AbortController | null = null;
	private readers: EditorView[] = [];
	/** Bindings of the current detail (dropdowns), released when the detail is rebuilt. */
	private cleanups: (() => void)[] = [];
	private openRow: string | null = null;
	private overview: { key: string; overview: Overview; a: ComparableVersion; b: ComparableVersion } | null = null;
	private root!: HTMLElement;
	private listEl!: HTMLElement;
	private detailEl!: HTMLElement;
	private subtitleEl!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType(): string { return VIEW_TYPE_SNAPSHOTS; }
	getDisplayText(): string { return 'Snapshots'; }
	getIcon(): string { return 'history'; }

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.root = this.contentEl.createDiv('saga-snapshots');
		const header = this.root.createDiv('saga-snapshots-header');
		setIcon(header.createSpan({ cls: 'saga-snapshots-header-icon', attr: { 'aria-hidden': 'true' } }), 'history');
		const heading = header.createDiv('saga-snapshots-heading');
		heading.createEl('h2', { text: 'Snapshots' });
		this.subtitleEl = heading.createDiv('saga-snapshots-subtitle');
		const toolbar = this.root.createDiv('saga-snapshots-toolbar');
		const search = toolbar.createDiv('saga-snapshots-search');
		setIcon(search.createSpan({ cls: 'saga-snapshots-search-icon', attr: { 'aria-hidden': 'true' } }), 'search');
		const input = search.createEl('input', { type: 'search', attr: { placeholder: 'Search snapshots', 'aria-label': 'Search snapshots' } });
		input.addEventListener('input', () => { this.query = input.value.trim().toLocaleLowerCase(); this.renderList(); });
		this.filterSlot = toolbar.createDiv('saga-snapshots-filter');
		toolbar.createDiv('saga-snapshots-spacer');
		const whole = toolbar.createEl('button', { text: 'Snapshot whole manuscript', cls: 'mod-cta' });
		whole.addEventListener('click', () => this.snapshotWholeManuscript());
		const refresh = actionIconButton(toolbar, 'refresh-cw', 'Refresh the archive', { cls: 'saga-snapshots-refresh' });
		refresh.addEventListener('click', () => { void this.reload(); });
		const body = this.root.createDiv('saga-snapshots-body');
		this.listEl = body.createDiv({ cls: 'saga-snapshots-list', attr: { role: 'listbox', 'aria-label': 'Snapshots' } });
		this.detailEl = body.createDiv('saga-snapshots-detail');
		this.register(this.plugin.subscribeProjectSettings(() => { if (this.plugin.getActiveProject()?.id !== this.projectId) { this.focus = null; this.selected = null; void this.reload(); } }));
		// A capture, restore or deletion anywhere: list again once it finishes (the store emits no events).
		let wasBusy = this.plugin.snapshots.busy;
		this.register(this.plugin.snapshots.subscribe(busy => { if (wasBusy && !busy) void this.reload(); wasBusy = busy; }));
		this.renderFilter();
		await this.reload();
	}

	private filterSlot!: HTMLElement;

	async onClose(): Promise<void> {
		this.work?.abort();
		this.destroyReaders();
		this.contentEl.empty();
	}

	/** Pre-scope to Binder items (Review snapshots): their snapshots, and the whole-manuscript ones that cover them. */
	scopeTo(paths: string[]): void {
		const root = this.plugin.getActiveManuscriptRoot();
		if (!root) return;
		this.focus = paths.length ? { paths, title: paths.length === 1 ? sceneName(paths[0]!) || 'Manuscript' : `${paths.length} items` } : null;
		this.selected = null;
		void this.reload();
	}

	private relativeOf(path: string): string {
		const root = cleanVaultPath(this.plugin.getActiveManuscriptRoot() ?? '');
		const clean = cleanVaultPath(path);
		return !root ? clean : clean === root ? '' : clean.slice(root.length + 1);
	}

	private async reload(): Promise<void> {
		const request = ++this.listing;
		const project = this.plugin.getActiveProject(), scope = this.plugin.getActiveSnapshotScope();
		this.projectId = project?.id ?? null;
		if (!project || !scope) {
			this.entries = []; this.ignored = [];
			this.subtitleEl.setText('Open a book with an available manuscript to see its snapshots.');
			this.renderList(); this.renderDetail();
			return;
		}
		let packages: SnapshotPackage[] = [], ignored: { path: string; reason: string }[] = [];
		try {
			const store = this.plugin.snapshots.store;
			if (store) ({ packages, ignored } = await store.list(project.id));
		} catch (error) { console.error('[Saga] The snapshot store could not be listed.', error); new Notice('Snapshots could not be listed.'); }
		if (request !== this.listing || this.plugin.getActiveProject()?.id !== project.id) return;
		const legacy = this.plugin.snapshots.listLegacy(scope);
		this.entries = [
			...packages.map((pkg): Entry => ({ kind: 'package', key: `package:${pkg.captureId}`, pkg, title: packageChoice(pkg).text.split(' · ')[0] ?? pkg.captureId,
				scope: pkg.manifest?.scope ?? 'unavailable', date: pkg.manifest ? Date.parse(pkg.manifest.capturedAt) : 0, scenes: pkg.manifest?.scenes.length ?? null })),
			...legacy.map((item): Entry => ({ kind: 'legacy', key: `legacy:${item.path}`, item, title: item.name.replace(/\.md$/iu, ''), scope: 'legacy',
				date: item instanceof TFile ? item.stat.mtime : 0, scenes: null })),
		];
		this.ignored = ignored;
		this.subtitleEl.setText(`${project.name} · ${packages.length} snapshot${packages.length === 1 ? '' : 's'}${legacy.length ? ` · ${legacy.length} older` : ''}`);
		if (this.selected && !this.entries.some(entry => entry.key === this.selected)) this.selected = null;
		this.renderList();
		this.renderDetail();
	}

	private visible(): Entry[] {
		const focus = this.focus?.paths.map(path => this.relativeOf(path));
		return this.entries.filter(entry => {
			if (this.filter === 'legacy' ? entry.kind !== 'legacy' : this.filter !== 'all' && (entry.kind !== 'package' || (entry.pkg.manifest?.scope === 'file' ? 'scene' : entry.pkg.manifest?.scope) !== this.filter)) return false;
			if (this.query && !`${entry.title} ${SCOPE_NAMES[entry.scope] ?? ''} ${entry.kind === 'package' ? entry.pkg.manifest?.payload.name ?? entry.pkg.path : entry.item.path}`.toLocaleLowerCase().includes(this.query)) return false;
			if (focus) {
				if (entry.kind === 'legacy') return focus.some(relative => entry.item.name.toLocaleLowerCase().startsWith(sceneName(relative).toLocaleLowerCase()));
				const origin = entry.pkg.manifest?.origin;
				return origin === undefined || origin === '' || focus.some(relative => containsPath(origin, relative) || containsPath(relative, origin));
			}
			return true;
		});
	}

	private renderFilter(): void {
		this.filterSlot.empty();
		segmentedControl(this.filterSlot, 'Show', FILTERS, this.filter, id => { this.filter = id; this.renderFilter(); this.renderList(); });
		if (this.focus) {
			const chip = this.filterSlot.createEl('button', { cls: 'saga-snapshots-focus', attr: { type: 'button', 'aria-pressed': 'true' } });
			chip.createSpan({ text: `For ${this.focus.title}` });
			setIcon(chip.createSpan({ cls: 'saga-snapshots-focus-clear', attr: { 'aria-hidden': 'true' } }), 'x');
			setTooltip(chip, 'Show every snapshot of the book');
			chip.addEventListener('click', () => { this.focus = null; this.renderFilter(); this.renderList(); });
		}
	}

	private renderList(): void {
		this.renderFilter();
		this.listEl.empty();
		const visible = this.visible();
		if (!visible.length) {
			this.listEl.createDiv({ cls: 'saga-snapshots-empty', text: this.entries.length ? 'No snapshots match.' : 'No snapshots yet. Take one with Snapshot whole manuscript, or from the Binder: Create snapshot.' });
		}
		for (const entry of visible) {
			const row = this.listEl.createEl('button', { cls: `saga-snapshots-row${entry.key === this.selected ? ' is-selected' : ''}`, attr: { type: 'button', role: 'option', 'aria-selected': String(entry.key === this.selected) } });
			setIcon(row.createSpan({ cls: 'saga-snapshots-row-icon', attr: { 'aria-hidden': 'true' } }), entry.scope === 'manuscript' ? 'book-copy' : entry.scope === 'folder' || (entry.kind === 'legacy' && entry.item instanceof TFolder) ? 'folder' : 'file-text');
			const text = row.createDiv('saga-snapshots-row-text');
			text.createDiv({ cls: 'saga-snapshots-row-title', text: entry.title });
			const meta = [SCOPE_NAMES[entry.scope] ?? entry.scope, entry.date ? dateOf(entry.date) : null, entry.scenes !== null ? `${entry.scenes} scene${entry.scenes === 1 ? '' : 's'}` : null].filter(Boolean).join(' · ');
			text.createDiv({ cls: 'saga-snapshots-row-meta', text: meta });
			const badge = entry.kind === 'package' ? entry.pkg.status === 'unavailable' ? 'Unavailable' : entry.pkg.status === 'changed' ? 'Changed' : null : 'Older';
			if (badge) row.createSpan({ cls: `saga-editorial-pill${badge === 'Older' ? '' : ' is-warning'}`, text: badge });
			row.addEventListener('click', () => {
				this.selected = entry.key;
				if (this.compareWith === entry.key) this.compareWith = 'current';
				this.openRow = null;
				this.renderList(); this.renderDetail();
			});
		}
		if (this.ignored.length) {
			const note = this.listEl.createDiv({ cls: 'saga-snapshots-ignored', text: `${this.ignored.length} unfinished or unknown item${this.ignored.length === 1 ? '' : 's'} in the snapshot store` });
			setTooltip(note, this.ignored.map(item => `${item.path}: ${item.reason}`).join('\n'));
		}
	}

	private selectedEntry(): Entry | null { return this.entries.find(entry => entry.key === this.selected) ?? null; }

	private destroyReaders(): void {
		for (const reader of this.readers.splice(0)) reader.destroy();
		for (const cleanup of this.cleanups.splice(0)) cleanup();
	}

	private renderDetail(): void {
		this.work?.abort();
		this.work = null;
		this.destroyReaders();
		this.detailEl.empty();
		const entry = this.selectedEntry();
		if (!entry) { this.detailEl.createDiv({ cls: 'saga-snapshots-empty', text: 'Choose a snapshot to preview or compare it.' }); return; }
		const header = this.detailEl.createDiv('saga-snapshots-detail-header');
		header.createDiv({ cls: 'saga-snapshots-detail-title', text: entry.title });
		const manifest = entry.kind === 'package' ? entry.pkg.manifest : undefined;
		const meta = entry.kind === 'package'
			? [SCOPE_NAMES[manifest?.scope ?? ''] ?? 'Unavailable', manifest ? dateOf(Date.parse(manifest.capturedAt)) : entry.pkg.path, manifest?.origin ? manifest.origin : null].filter(Boolean).join(' · ')
			: `Older snapshot, as stored · ${entry.item.path}`;
		header.createDiv({ cls: 'saga-snapshots-detail-meta', text: meta });
		if (manifest?.description) header.createDiv({ cls: 'saga-snapshots-detail-description', text: manifest.description });
		if (entry.kind === 'package' && entry.pkg.status === 'unavailable') header.createDiv({ cls: 'saga-snapshots-detail-warning', text: `Unavailable: ${entry.pkg.issue ?? 'unknown reason'}. It remains at ${entry.pkg.path}.` });
		if (entry.kind === 'package' && entry.pkg.status === 'changed') header.createDiv({ cls: 'saga-snapshots-detail-warning', text: 'Changed outside Saga since it was taken: readable and copyable, not restored or recovered.' });
		const actions = header.createDiv('saga-snapshots-actions');
		if (entry.kind === 'package' && manifest) {
			actionButton(actions, { text: 'Review in manuscript', icon: 'layers', accent: true }).addEventListener('click', () => { void this.reviewInManuscript(entry.pkg, null); });
			actionButton(actions, { text: 'Edit label', icon: 'pencil' }).addEventListener('click', () => this.editLabel(entry.pkg));
		}
		const remove = actionButton(actions, { text: 'Delete', icon: 'trash-2', cls: 'mod-warning' });
		remove.addEventListener('click', () => { void this.remove(entry); });
		const usable = entry.kind === 'legacy' || (entry.pkg.status !== 'unavailable' && !!manifest);
		if (!usable) return;
		const tabs = this.detailEl.createDiv('saga-snapshots-tabs');
		segmentedControl(tabs, 'View', [{ id: 'preview', label: 'Preview' }, { id: 'compare', label: 'Compare' }], this.tab, tab => { this.tab = tab; this.openRow = null; this.renderDetail(); }, { tabs: true });
		const content = this.detailEl.createDiv('saga-snapshots-content');
		if (this.tab === 'preview') void this.renderPreview(entry, content);
		else void this.renderCompare(entry, content);
	}

	private async version(entry: Entry, signal: AbortSignal): Promise<ComparableVersion> {
		const project = this.plugin.getActiveProject();
		if (entry.kind === 'package') return packageVersion(this.plugin.snapshots.store!, entry.pkg, entry.title);
		return legacyVersion(this.app, entry.item, project?.id ?? '', entry.title, signal);
	}

	/** The captured text in captured order (derived Binder order for older snapshots), read-only, in small batches. */
	private async renderPreview(entry: Entry, content: HTMLElement): Promise<void> {
		const work = this.work = new AbortController();
		const tools = content.createDiv('saga-snapshots-preview-tools');
		const find = tools.createEl('input', { type: 'search', attr: { placeholder: 'Find scenes containing…', 'aria-label': 'Find scenes containing text' } });
		const jumpHost = tools.createDiv();
		const jump = jumpHost.createEl('input', { type: 'text', attr: { placeholder: 'Go to scene…', 'aria-label': 'Go to scene' } });
		const scroller = content.createDiv({ cls: 'saga-snapshots-preview', attr: { tabindex: '0' } });
		const status = scroller.createDiv({ cls: 'saga-snapshots-empty', text: 'Reading the snapshot…' });
		let version: ComparableVersion;
		try { version = await this.version(entry, work.signal); } catch { return; }
		if (work.signal.aborted) return;
		status.remove();
		const sections: { element: HTMLElement; body: string; relative: string }[] = [];
		for (const scene of version.scenes) {
			if (work.signal.aborted) return;
			const read = await version.read(scene);
			if (work.signal.aborted) return;
			const section = scroller.createDiv('saga-snapshots-scene');
			const head = section.createDiv('saga-snapshots-scene-head');
			head.createSpan({ cls: 'saga-snapshots-scene-title', text: scene.relative.replace(/\.md$/iu, '') });
			if (read.status === 'unavailable') { head.createSpan({ cls: 'saga-snapshots-scene-note', text: read.reason }); sections.push({ element: section, body: '', relative: scene.relative }); continue; }
			if (read.status === 'changed') head.createSpan({ cls: 'saga-snapshots-scene-note', text: 'Changed outside Saga since the snapshot' });
			if (read.status === 'stored') head.createSpan({ cls: 'saga-snapshots-scene-note', text: 'As stored' });
			actionIconButton(head, 'copy', `Copy ${sceneName(scene.relative)}`).addEventListener('click', () => { void navigator.clipboard.writeText(read.body).then(() => new Notice('Copied the text from the snapshot.')); });
			this.readers.push(createSnapshotReader(section.createDiv('saga-snapshots-scene-text'), read.body.replace(/\r\n?/gu, '\n'), false));
			sections.push({ element: section, body: read.body.toLocaleLowerCase(), relative: scene.relative });
			await new Promise(resolve => window.setTimeout(resolve, 0));
		}
		if (!version.scenes.length) scroller.createDiv({ cls: 'saga-snapshots-empty', text: 'This snapshot holds no scenes.' });
		const picker = bindSearchDropdown(jumpHost, jump, `snapshot-scenes-${version.key}`,
			() => sections.map((section, index) => ({ title: sceneName(section.relative), path: String(index), detail: section.relative.split('/').slice(0, -1).join(' › ') || undefined })),
			candidate => { sections[Number(candidate.path)]?.element.scrollIntoView({ block: 'start' }); jump.value = ''; jump.blur(); });
		this.cleanups.push(() => picker.dispose());
		find.addEventListener('input', () => {
			const query = find.value.trim().toLocaleLowerCase();
			for (const section of sections) section.element.toggleClass('is-hidden', !!query && !section.body.includes(query) && !section.relative.toLocaleLowerCase().includes(query));
		});
	}

	/** A (this snapshot) against B (the current manuscript by default, or another snapshot); never inverted silently. */
	private async renderCompare(entry: Entry, content: HTMLElement): Promise<void> {
		const work = this.work = new AbortController();
		const controls = content.createDiv('saga-snapshots-compare-controls');
		controls.createSpan({ cls: 'saga-snapshots-label', text: 'Compare with' });
		const choice = controls.createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Compare with' } });
		choice.createEl('option', { text: 'The current manuscript', value: 'current' });
		for (const other of this.entries) if (other.key !== entry.key && (other.kind === 'legacy' || (other.pkg.status !== 'unavailable' && other.pkg.manifest)))
			choice.createEl('option', { text: `${other.title}${other.kind === 'legacy' ? ' (older)' : ` · ${SCOPE_NAMES[other.scope] ?? ''}`}`, value: other.key });
		choice.value = this.compareWith;
		choice.addEventListener('change', () => { this.compareWith = choice.value; this.openRow = null; this.renderDetail(); });
		const basisSlot = controls.createDiv();
		segmentedControl(basisSlot, 'Compare', [{ id: 'prose', label: 'Prose' }, { id: 'markdown', label: 'Markdown' }], this.basis, basis => { this.basis = basis; this.renderDetail(); });
		const direction = content.createDiv({ cls: 'saga-snapshots-direction' });
		const summary = content.createDiv('saga-snapshots-summary');
		const table = content.createDiv('saga-snapshots-compare');
		const side = content.createDiv('saga-snapshots-side');
		summary.createSpan({ cls: 'saga-editorial-pill', text: 'Preparing…' });
		let a: ComparableVersion, b: ComparableVersion;
		try {
			a = await this.version(entry, work.signal);
			if (this.compareWith === 'current') {
				const rootPath = this.plugin.getActiveManuscriptRoot();
				const root = rootPath === '/' ? this.app.vault.getRoot() : rootPath ? this.app.vault.getAbstractFileByPath(rootPath) : null;
				if (!(root instanceof TFolder) || !rootPath) { summary.empty(); summary.createSpan({ cls: 'saga-editorial-pill is-warning', text: 'The manuscript is unavailable' }); return; }
				b = await currentVersion(this.app, root, rootPath, file => this.plugin.documents.get(file)?.text ?? null, work.signal);
			} else {
				const other = this.entries.find(item => item.key === this.compareWith);
				if (!other) { this.compareWith = 'current'; this.renderDetail(); return; }
				b = await this.version(other, work.signal);
			}
		} catch { return; }
		if (work.signal.aborted) return;
		direction.setText(`Changes from “${a.title}” to “${b.title}”${b.live ? ', including unsaved edits in open scenes' : ''}.`);
		const overview = buildOverview(a, b);
		this.overview = { key: entry.key, overview, a, b };
		const render = () => {
			summary.empty();
			const totals = overviewTotals(overview);
			const pills: [string, number, boolean][] = [['modified', totals.counts.modified, false], ['added', totals.counts.added, false], ['removed', totals.counts.removed, false],
				['renamed', totals.counts.renamed, false], ['moved', totals.counts.moved, false], ['reordered', totals.counts.reordered, false],
				['not-covered', totals.counts['not-covered'], true], ['unmatched', totals.counts.unmatched, true], ['unavailable', totals.counts.unavailable, true], ['pending', totals.counts.pending, false]];
			summary.createSpan({ cls: 'saga-editorial-pill', text: `${totals.scenes} scenes` });
			for (const [cls, count, warn] of pills) if (count) summary.createSpan({ cls: `saga-editorial-pill${warn ? ' is-warning' : ''}`, text: `${count} ${CLASS_NAMES[cls]!.toLocaleLowerCase()}` });
			if (totals.oldWords !== null && totals.newWords !== null) {
				const net = totals.newWords - totals.oldWords;
				const words = summary.createSpan({ cls: 'saga-editorial-pill', text: `${totals.oldWords.toLocaleString()} → ${totals.newWords.toLocaleString()} words (${net >= 0 ? '+' : ''}${net.toLocaleString()})` });
				setTooltip(words, 'Words in the compared scenes only.');
			}
			if (overview.absenceWithheld) setTooltip(summary.createSpan({ cls: 'saga-editorial-pill is-warning', text: 'No added or removed claims' }), overview.absenceWithheld);
			if (overview.folders && (overview.folders.added.length || overview.folders.removed.length))
				setTooltip(summary.createSpan({ cls: 'saga-editorial-pill', text: `Folders: ${overview.folders.added.length} new, ${overview.folders.removed.length} gone` }),
					[...overview.folders.added.map(path => `New: ${path}`), ...overview.folders.removed.map(path => `Gone: ${path}`)].join('\n'));
			this.renderRows(table, overview, a, b, entry, side);
		};
		render();
		let scheduled = 0;
		await compareOverview(overview, a, b, this.basis, work.signal, () => {
			if (scheduled) return;
			scheduled = window.setTimeout(() => { scheduled = 0; if (!work.signal.aborted) render(); }, 120);
		});
		window.clearTimeout(scheduled);
		if (!work.signal.aborted) render();
	}

	private renderRows(table: HTMLElement, overview: Overview, a: ComparableVersion, b: ComparableVersion, entry: Entry, side: HTMLElement): void {
		table.empty();
		const element = table.createEl('table', { cls: 'saga-so-table' });
		const columns = element.createEl('colgroup');
		columns.createEl('col');
		columns.createEl('col', { cls: 'is-changes' });
		columns.createEl('col', { cls: 'is-words' });
		const review = b.live && entry.kind === 'package';
		if (review) columns.createEl('col', { cls: 'is-action' });
		const head = element.createEl('thead').createEl('tr');
		head.createEl('th', { text: 'Manuscript' });
		head.createEl('th', { text: 'Changes' });
		head.createEl('th', { cls: 'is-words', text: 'Words' });
		if (review) head.createEl('th', { attr: { 'aria-label': 'Review in manuscript' } });
		const body = element.createEl('tbody');
		// Rows only in A (removed or unmatched) follow the last row of their folder rather than the end of the list.
		const ordered: OverviewRow[] = [];
		for (const row of overview.rows) {
			if (row.b) { ordered.push(row); continue; }
			let at = -1;
			ordered.forEach((other, index) => { if (other.folder === row.folder) at = index; });
			if (at < 0) ordered.push(row); else ordered.splice(at + 1, 0, row);
		}
		const shown = new Set<string>();
		const cells = review ? 4 : 3;
		for (const row of ordered) {
			const parts = row.folder ? row.folder.split('/') : [];
			parts.forEach((part, depth) => {
				const path = parts.slice(0, depth + 1).join('/');
				if (shown.has(path)) return;
				shown.add(path);
				const line = body.createEl('tr', { cls: 'saga-so-row is-folder' });
				const cell = line.createEl('td', { attr: { colspan: String(cells) } });
				const inner = cell.createDiv('saga-so-title-inner');
				inner.setCssProps({ '--saga-so-depth': String(depth) });
				setIcon(inner.createSpan({ cls: 'saga-so-node-icon is-folder', attr: { 'aria-hidden': 'true' } }), 'folder');
				inner.createSpan({ cls: 'saga-so-node-title', text: part.replace(/^\d+_+/u, '') });
			});
			const openable = !!row.a && !!row.b && row.textual !== 'unavailable';
			const line = body.createEl('tr', { cls: `saga-so-row is-scene${row.key === this.openRow ? ' is-open' : ''}`, attr: openable ? { tabindex: '0', 'aria-label': `Compare ${row.title} side by side` } : {} });
			const title = line.createEl('td', { cls: 'saga-so-title' }).createDiv('saga-so-title-inner');
			title.setCssProps({ '--saga-so-depth': String(parts.length) });
			setIcon(title.createSpan({ cls: 'saga-so-node-icon', attr: { 'aria-hidden': 'true' } }), 'file-text');
			title.createSpan({ cls: 'saga-so-node-title', text: row.title });
			const classes = line.createEl('td').createDiv('saga-snapshots-line-classes');
			for (const cls of [...(row.textual !== 'none' ? [row.textual] : []), ...row.structural]) {
				const pill = classes.createSpan({ cls: `saga-editorial-pill${cls === 'not-covered' || cls === 'unmatched' || cls === 'unavailable' ? ' is-warning' : cls === 'modified' || cls === 'added' ? ' is-active' : ''}`, text: CLASS_NAMES[cls] ?? cls });
				if (row.reason && (cls === 'unmatched' || cls === 'unavailable')) setTooltip(pill, row.reason);
			}
			if (row.formatting) classes.createSpan({ cls: 'saga-editorial-pill', text: `${row.formatting} formatting` });
			const comparison = row.comparison;
			line.createEl('td', { cls: 'is-words', text: comparison && comparison.status !== 'unavailable' ? `${comparison.oldWords} → ${comparison.newWords}` : '—' });
			if (review) {
				const action = line.createEl('td');
				if (row.b?.path && entry.kind === 'package') {
					const open = actionIconButton(action, 'layers', 'Review in manuscript');
					open.addEventListener('click', event => { event.stopPropagation(); void this.reviewInManuscript(entry.pkg, row.b!.path!); });
				}
			}
			if (openable) {
				const open = () => {
					this.openRow = row.key;
					const scroll = table.scrollTop;
					this.renderRows(table, overview, a, b, entry, side);
					table.addClass('is-hidden');
					void this.renderSide(side, row, a, b, () => {
						side.empty();
						table.removeClass('is-hidden');
						table.scrollTop = scroll;
						(table.querySelector<HTMLElement>('.saga-so-row.is-open') ?? table).focus({ preventScroll: true });
					});
				};
				line.addEventListener('click', open);
				line.addEventListener('keydown', event => { if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); open(); } });
			}
		}
	}

	/** One scene side by side: the earlier text with removals struck, the later with additions marked; read-only. */
	private async renderSide(side: HTMLElement, row: OverviewRow, a: ComparableVersion, b: ComparableVersion, back: () => void): Promise<void> {
		side.empty();
		const bar = side.createDiv('saga-snapshots-side-back');
		const backButton = actionButton(bar, { text: 'Back to all scenes', icon: 'arrow-left' });
		backButton.addEventListener('click', back);
		side.onkeydown = event => { if (event.key === 'Escape') { event.preventDefault(); back(); } };
		if (!row.a || !row.b) return;
		const [old, current] = await Promise.all([a.read(row.a), b.read(row.b)]);
		if (!side.contains(backButton)) return;
		if (old.status === 'unavailable' || current.status === 'unavailable') { side.createDiv({ cls: 'saga-snapshots-empty', text: 'This scene cannot be read.' }); return; }
		const oldInput = prepareComparisonInput(old.body, this.basis), newInput = prepareComparisonInput(current.body, this.basis);
		const result = compareScene(oldInput, newInput);
		const hunks: ComparisonHunk[] = result.status === 'unavailable' ? [] : result.hunks;
		const head = bar;
		head.createSpan({ cls: 'saga-snapshots-scene-title', text: row.title });
		backButton.focus({ preventScroll: true });
		// Each difference's marks in both columns; stepping outlines the current pair and reveals it only when needed.
		const marks = hunks.map(() => [] as HTMLElement[]);
		const position = head.createSpan({ cls: 'saga-editorial-pill', text: hunks.length ? `${hunks.length} difference${hunks.length === 1 ? '' : 's'}` : 'No differences' });
		let index = -1;
		const step = (direction: 1 | -1) => {
			if (!hunks.length) return;
			for (const mark of marks[index] ?? []) mark.removeClass('is-current');
			index = index < 0 && direction < 0 ? hunks.length - 1 : (index + direction + hunks.length) % hunks.length;
			for (const mark of marks[index]!) mark.addClass('is-current');
			marks[index]!.at(-1)?.scrollIntoView({ block: 'nearest' });
			position.setText(`${index + 1} of ${hunks.length}`);
			position.addClass('is-active');
		};
		actionIconButton(head, 'chevron-up', 'Previous difference').addEventListener('click', () => step(-1));
		actionIconButton(head, 'chevron-down', 'Next difference').addEventListener('click', () => step(1));
		const columns = side.createDiv('saga-snapshots-columns');
		const column = (title: string, textValue: string, ranges: { index: number; from: number; to: number }[], cls: string) => {
			const element = columns.createDiv('saga-snapshots-column');
			element.createDiv({ cls: 'saga-snapshots-column-title', text: title });
			const body = element.createDiv('saga-snapshots-column-text');
			let at = 0;
			for (const range of [...ranges].sort((x, y) => x.from - y.from)) {
				if (range.from > at) body.appendText(textValue.slice(at, range.from));
				const mark = body.createSpan({ cls, text: textValue.slice(range.from, range.to) || '␣' });
				marks[range.index]!.push(mark);
				at = Math.max(at, range.to);
			}
			body.appendText(textValue.slice(at));
		};
		column(a.title, oldInput.text, hunks.flatMap((hunk, at) => hunk.old.to > hunk.old.from ? [{ index: at, ...hunk.old }] : []), 'saga-review-removed');
		column(b.title, newInput.text, hunks.map((hunk, at) => ({ index: at, from: hunk.new.from, to: hunk.new.to > hunk.new.from ? hunk.new.to : hunk.new.from })), 'saga-review-added');
		if (!hunks.length) side.createDiv({ cls: 'saga-snapshots-empty', text: 'No differences under this comparison.' });
	}

	private snapshotWholeManuscript(): void {
		const scope = this.plugin.getActiveSnapshotScope(), rootPath = this.plugin.getActiveManuscriptRoot();
		const root = rootPath === '/' ? this.app.vault.getRoot() : rootPath ? this.app.vault.getAbstractFileByPath(rootPath) : null;
		if (!scope || !(root instanceof TFolder)) { new Notice('Open a book with an available manuscript first.'); return; }
		new CreateSnapshotModal(this.app, this.plugin.snapshots, root, scope).open();
	}

	private editLabel(pkg: SnapshotPackage): void {
		const manifest = pkg.manifest, store = this.plugin.snapshots.store;
		if (!manifest || !store) return;
		new LabelModal(this.app, manifest.label, manifest.description ?? '', async (label, description) => {
			if (this.plugin.getActiveProject()?.id !== pkg.projectId) { new Notice('The active book changed.'); return false; }
			try { await store.updateMetadata(pkg, manifest, { label, description }); }
			catch (error) { new Notice(error instanceof Error ? error.message : 'The label could not be saved.'); return false; }
			await this.reload();
			return true;
		}).open();
	}

	/** Deletion with confirmation, revalidated at execution: packages under the Deleted files setting, older copies through the checked trash. */
	private async remove(entry: Entry): Promise<void> {
		const name = entry.title;
		if (!await confirmAction(this.app, 'Delete snapshot', `Delete the snapshot “${name}”?`, 'Delete snapshot',
			{ destructive: true, detail: 'It goes where Obsidian\'s Deleted files setting sends deleted files. Your manuscript is not changed.' })) return;
		if (this.plugin.snapshots.busy) { new Notice('Wait for the current snapshot operation to finish.'); return; }
		try {
			if (entry.kind === 'package') {
				if (this.plugin.getActiveProject()?.id !== entry.pkg.projectId) throw new Error('The active book changed.');
				try { await this.plugin.snapshots.store!.deletePackage(entry.pkg, entry.pkg.manifest); }
				catch (error) {
					if (!(error instanceof SystemTrashRefused)) throw error;
					if (!await confirmAction(this.app, 'Delete permanently?', `Obsidian could not move the snapshot “${name}” to the system trash, so it was kept.`, 'Delete permanently',
						{ destructive: true, detail: 'Deleting it permanently cannot be undone. Your manuscript is not changed.' })) return;
					await this.plugin.snapshots.store!.deletePackage(entry.pkg, entry.pkg.manifest, true);
				}
			} else {
				const scope = this.plugin.getActiveSnapshotScope();
				if (!scope || !this.plugin.snapshots.listLegacy(scope).includes(entry.item)) throw new Error('The older snapshot moved or changed. Refresh and try again.');
				await trashVaultEntry(this.app, entry.item);
			}
			new Notice(`Deleted the snapshot “${name}”.`);
		} catch (error) { new Notice(error instanceof Error ? error.message : 'The snapshot could not be deleted.'); }
		this.selected = null;
		await this.reload();
	}

	/** Opens the ordinary stack on the scene's folder (or the snapshot's origin) with this snapshot as the baseline. */
	private async reviewInManuscript(pkg: SnapshotPackage, scenePath: string | null): Promise<void> {
		const rootPath = this.plugin.getActiveManuscriptRoot(), manifest = pkg.manifest;
		if (!rootPath || !manifest || this.plugin.getActiveProject()?.id !== pkg.projectId) { new Notice('Open the book this snapshot belongs to first.'); return; }
		const join = (relative: string) => rootPath === '/' ? relative : relative ? `${rootPath}/${relative}` : rootPath;
		let folder = scenePath ? scenePath.slice(0, Math.max(0, scenePath.lastIndexOf('/'))) || rootPath : join(manifest.scope === 'folder' || manifest.scope === 'manuscript' ? manifest.origin : manifest.origin.split('/').slice(0, -1).join('/'));
		if (!(folder === rootPath || this.app.vault.getAbstractFileByPath(folder) instanceof TFolder)) folder = rootPath;
		await this.plugin.showFolderInManuscript(folder);
		const stack = this.plugin.app.workspace.getLeavesOfType('manuscript-stack-view')[0]?.view as { openSnapshotReview?: (pkg: SnapshotPackage, focus?: string) => void } | undefined;
		stack?.openSnapshotReview?.(pkg, scenePath ?? undefined);
	}
}

export async function openSnapshots(plugin: SagaPlugin, paths: string[] = []): Promise<void> {
	const workspace = plugin.app.workspace;
	const existing = workspace.getLeavesOfType(VIEW_TYPE_SNAPSHOTS)[0];
	const leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_SNAPSHOTS, active: true });
	await workspace.revealLeaf(leaf);
	if (leaf.view instanceof SnapshotsView) leaf.view.scopeTo(paths);
}
