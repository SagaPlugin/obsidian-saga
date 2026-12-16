import { Notice, setIcon, TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { actionButton } from '../../shared/action-button';
import { relationshipPathKey } from './relationship-model';
import type { NoteRelationship, RelationshipSnapshot } from './relationship-storage';
import { relationshipAnchorTitles, relationshipHistoryLine, type AnchorTitle } from './relationship-history-ui';
import {
	applicabilityCue, deleteRelationship, loreTitle, openRelationshipDialog, openRelationshipNote, openRelationshipTypes, relationshipIssue,
	reviewRelationshipRecovery, type RelationshipContext
} from './relationship-dialogs';

/**
 * Lore Details' **Relationships** section (docs/lore-relationships.md). One retained element that Lore Details places after
 * its type, associated and Location fields; it refreshes on its own, so relationship changes never rebuild the note's
 * property rows or discard their drafts, and note edits never re-read the collection. It reads the owner's cached
 * snapshot through its per-note lookup, subscribes only while a note is shown, and releases everything on close.
 */
/** Whether the section is open: one choice for the session, kept across notes, as Plot's folds keep theirs. */
let sectionOpen = true;

export class LoreRelationshipsSection {
	readonly element: HTMLDetailsElement;
	/** The fold's heading (chevron, title, count and quiet icons), built once; only its count and icons refresh. */
	private readonly count: HTMLElement;
	private readonly actions: HTMLElement;
	private readonly body: HTMLElement;
	private file: TFile | null = null;
	private frame: number | undefined;
	private generation = 0;
	private shown = new Set<string>();
	private removals: (() => void)[] = [];
	private closed = false;
	constructor(private plugin: SagaPlugin, document: Document) {
		// Plot's collapsible section (`saga-plot-fold`): a native disclosure whose heading holds the title, the count and
		// the section's quiet icons. Collapsed, nothing below the heading is built.
		this.element = document.createElement('details');
		this.element.className = 'saga-plot-section saga-plot-fold saga-lore-relationships';
		this.element.open = sectionOpen;
		const heading = this.element.createEl('summary', { cls: 'saga-plot-fold-heading' });
		setIcon(heading.createSpan({ cls: 'saga-plot-storylines-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-right');
		heading.createEl('h4', { text: 'Relationships' });
		this.count = heading.createSpan({ cls: 'saga-plot-fold-count' });
		this.actions = heading.createDiv('saga-plot-storylines-actions saga-lore-relationships-icons');
		this.body = this.element.createDiv('saga-plot-fold-body');
		this.element.addEventListener('toggle', () => {
			if (this.element.open === sectionOpen) return;
			sectionOpen = this.element.open;
			if (sectionOpen) this.refresh();
		});
	}
	/** Retargets the section. Its subscriptions live with the view, not the target, so the owner's cached snapshot
	 * survives navigation between notes; `close` releases them and, with the last consumer, the snapshot. */
	show(file: TFile | null) {
		if (this.closed) return;
		if (file === this.file) return;
		this.file = file;
		this.generation++;
		if (!file) { this.shown.clear(); this.body.empty(); this.actions.empty(); this.count.setText(''); return; }
		// A failure stays in this section's slot; it never stops Lore Details rendering the note's fields.
		try {
			if (!this.removals.length) {
				this.removals.push(this.plugin.relationships.subscribe(() => this.refresh()));
				this.removals.push(this.plugin.loreIndex.subscribe(paths => { if (!paths || paths.some(path => this.shown.has(relationshipPathKey(path)))) this.refresh(); }));
			}
		} catch (error) { this.failed(error); return; }
		this.refresh();
	}
	refresh() {
		if (this.closed || !this.file || this.frame !== undefined) return;
		const view = this.element.ownerDocument.defaultView ?? window;
		this.frame = view.requestAnimationFrame(() => { this.frame = undefined; void this.render().catch(error => this.failed(error)); });
	}
	private failed(error: unknown) {
		const hint = this.element.ownerDocument.createElement('div');
		hint.className = 'saga-lore-relationships-hint is-warning'; hint.textContent = relationshipIssue(error);
		this.body.replaceChildren(hint);
	}
	close() {
		this.closed = true; this.file = null; this.generation++;
		if (this.frame !== undefined) (this.element.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.frame);
		this.frame = undefined; this.unsubscribe(); this.element.empty(); this.element.remove();
	}
	private unsubscribe() { this.removals.splice(0).forEach(remove => remove()); this.shown.clear(); }
	private async render() {
		const file = this.file, project = this.plugin.getActiveProject(), generation = ++this.generation;
		if (!file) return;
		const current = () => !this.closed && this.file === file && this.generation === generation && this.plugin.settings.activeProjectId === project?.id;
		const host = this.element.ownerDocument.createElement('div');
		if (!project) return;
		let snapshot: RelationshipSnapshot | null = null;
		try { snapshot = await this.plugin.relationships.snapshot(project.id); }
		catch (error) {
			if (!current()) return;
			this.heading(null, null);
			host.createDiv({ cls: 'saga-lore-relationships-hint is-warning', text: relationshipIssue(error) });
			if (this.plugin.settings.relationshipPending?.length) actionButton(host, { text: 'Review interrupted operation', icon: 'wrench' }).addEventListener('click', () => reviewRelationshipRecovery(this.plugin));
			this.publish(host, []); return;
		}
		if (!current()) return;
		const ctx: RelationshipContext = { plugin: this.plugin, snapshot, path: file.path, current: () => !this.closed && this.file === file && this.plugin.settings.activeProjectId === project.id };
		const entries = this.plugin.relationships.relationshipsOf(snapshot, file.path);
		this.heading(snapshot.unavailable ? null : ctx, entries.length);
		if (snapshot.unavailable) { host.createDiv({ cls: 'saga-lore-relationships-hint', text: snapshot.unavailable }); this.publish(host, entries); return; }
		// Collapsed, only the heading's count is kept current.
		if (!this.element.open) { this.publish(host, entries); return; }
		// Rows in catalogue order, each presented label once (a type read from its source, then from its target); former
		// relationships follow in their own rows. Anchor titles for history tooltips come from the metadata cache only.
		const types = this.plugin.relationships.catalogue(snapshot).types;
		const order = new Map(types.flatMap((type, index) => [[type.label, index * 2], [type.reverseLabel ?? '← ' + type.label, index * 2 + 1]]));
		const titles = relationshipAnchorTitles(this.plugin, snapshot.owner, entries.flatMap(entry => entry.relationship.history ? [entry.relationship] : []));
		for (const former of [false, true]) {
			const groups = new Map<string, NoteRelationship[]>();
			for (const entry of entries) if (entry.ended === former) groups.set(entry.label, [...groups.get(entry.label) ?? [], entry]);
			const rows = [...groups].sort(([a], [b]) => (order.get(a) ?? 0) - (order.get(b) ?? 0));
			for (const [label, group] of rows) this.row(host, ctx, label, group, former, titles);
		}
		if (!entries.length) host.createDiv({ cls: 'saga-lore-relationships-hint', text: 'No relationships yet.' });
		const add = host.createEl('button', { cls: 'clickable-icon saga-plot-icon-button saga-plot-quiet-icon saga-lore-add-property saga-lore-add-relationship', attr: { type: 'button', title: 'Add relationship', 'aria-label': 'Add relationship' } });
		setIcon(add, 'plus'); add.createSpan({ text: 'Add relationship' });
		add.addEventListener('click', () => { if (ctx.current()) openRelationshipDialog(ctx); });
		this.publish(host, entries);
	}
	private publish(host: HTMLElement, entries: readonly NoteRelationship[]) {
		this.shown = new Set(entries.map(entry => relationshipPathKey(entry.counterpart.path)));
		if (this.file) this.shown.add(relationshipPathKey(this.file.path));
		this.body.replaceChildren(...Array.from(host.childNodes));
	}
	/** The heading's count and quiet icons; a button inside the heading never toggles the section. */
	private heading(ctx: RelationshipContext | null, count: number | null) {
		this.count.setText(count ? String(count) : '');
		this.actions.empty();
		if (!ctx) return;
		this.icon(this.actions, 'waypoints', 'Open in Relationships', () => this.plugin.openRelationships(ctx.path));
		this.icon(this.actions, 'list', 'Relationship types', () => openRelationshipTypes(ctx));
	}
	private icon(parent: HTMLElement, icon: string, label: string, run: () => void | Promise<unknown>) {
		const button = parent.createEl('button', { cls: 'clickable-icon saga-plot-icon-button saga-plot-quiet-icon', attr: { type: 'button', title: label, 'aria-label': label } });
		setIcon(button, icon);
		button.addEventListener('click', event => { event.stopPropagation(); void Promise.resolve().then(run).catch(error => new Notice(relationshipIssue(error))); });
		return button;
	}
	/** One label row in the Plot panel's Lore row pattern: label, the connected notes as pills, a quiet `+`. A former row is
	 * labelled `Former · <label>` and adds nothing: a former relationship is resumed through Change relationship…. */
	private row(host: HTMLElement, ctx: RelationshipContext, label: string, group: NoteRelationship[], former: boolean, titles: ReadonlyMap<string, AnchorTitle>) {
		const shown = former ? 'Former · ' + label : label;
		const row = host.createDiv({ cls: 'saga-plot-row saga-plot-lore-row saga-lore-relationship-row' + (former ? ' is-former' : ''), attr: { role: 'group', 'aria-label': shown } });
		const name = row.createDiv({ cls: 'saga-plot-row-label', attr: { title: shown } });
		const type = group[0]!.type;
		if (type.color) name.createSpan({ cls: 'saga-relationship-dot', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-relationship-color': type.color });
		name.createSpan({ text: shown });
		if (type.directionality === 'directional' && group[0]!.side === 'target' && !type.reverseLabel) name.setAttribute('aria-label', (former ? 'Former · ' : '') + label.slice(2) + ' (incoming)');
		const values = row.createDiv('saga-plot-lore-values');
		const sorted = [...group].sort((a, b) => loreTitle(this.plugin, a.counterpart.path).localeCompare(loreTitle(this.plugin, b.counterpart.path)));
		for (const entry of sorted) this.pill(values, ctx, entry, titles);
		if (!former) this.icon(row, 'plus', 'Add ' + label, () => openRelationshipDialog(ctx, { label })).addClass('saga-plot-add');
	}
	private pill(parent: HTMLElement, ctx: RelationshipContext, entry: NoteRelationship, titles: ReadonlyMap<string, AnchorTitle>) {
		const { counterpart, relationship, type } = entry, path = counterpart.path;
		const resolved = !counterpart.needsRepair && this.plugin.loreIndex.get(path)?.path === path && this.plugin.app.vault.getAbstractFileByPath(path) instanceof TFile;
		const title = loreTitle(this.plugin, path);
		const item = parent.createDiv('saga-plot-lore-item saga-plot-lore-chip saga-lore-relationship-pill' + (resolved ? '' : ' is-unresolved'));
		const reason = counterpart.needsRepair ? 'Needs repair: this note was moved or renamed where Saga could not follow it. Last known path: ' + path
			: resolved ? '' : 'Not found: ' + path + '. Restoring the note to this path reconnects it.';
		const history = relationshipHistoryLine(relationship, entry.side, this.plugin.relationships.catalogue(ctx.snapshot).types, titles);
		const tooltip = [reason || path, history, relationship.description].filter(Boolean).join('\n');
		if (resolved) {
			const target = item.createEl('button', { cls: 'saga-plot-chip-target', attr: { type: 'button', title: tooltip } });
			target.createSpan({ cls: 'saga-plot-chip-label', text: title });
			const cue = applicabilityCue(this.plugin, path);
			if (cue) target.createSpan({ cls: 'saga-lore-relationship-cue ' + cue.cls, text: cue.glyph, attr: { title: cue.label, 'aria-label': cue.label } });
			target.addEventListener('click', () => { void openRelationshipNote(this.plugin, path).catch(error => new Notice(relationshipIssue(error))); });
			target.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
			target.addEventListener('auxclick', event => {
				if (event.button !== 1) return;
				event.preventDefault(); void openRelationshipNote(this.plugin, path, true).catch(error => new Notice(relationshipIssue(error)));
			});
		} else {
			item.createSpan({ cls: 'saga-plot-chip-label', text: title, attr: { title: tooltip } });
			this.icon(item, 'link', 'Reconnect ' + title + '…', () => openRelationshipDialog(ctx, { relationship, reconnect: true }));
		}
		if (resolved) this.icon(item, 'pencil', 'Edit relationship with ' + title, () => openRelationshipDialog(ctx, { relationship }));
		this.icon(item, 'trash-2', 'Delete relationship with ' + title, () => deleteRelationship(ctx, relationship, type)).addClass('saga-relationship-danger');
	}
}
