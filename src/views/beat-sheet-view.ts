import { ItemView, Menu, Modal, Notice, setIcon, setTooltip, TFile, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { sessionDrafts } from '../core/store';
import { actionButton } from '../shared/action-button';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL, DRAFT_USE_SAVED_LABEL, type DraftTarget, type SessionDraft } from '../core/session-drafts';
import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../planning/canvas/planning-canvas-adapter';
import { renderBeatAssignments, renderBeatGuidance } from '../planning/structure/beat-detail-presentation';
import type { BeatCardRef, BeatPlanningPatch } from '../planning/planning-service';
import {
	assignableTargets, beatInventory, formatBeatTarget, parseBeatTarget,
	type BeatAssignment, type BeatEntry, type BeatInventory,
} from '../planning/structure/beat-inventory';
import type { PlotPointBeat, StoryStructureDefinition } from '../planning/structure/planning-plot-structures';
import { inspectStoryStructure } from '../planning/structure/story-structure-inspector';
import {
	beatColorProps, beatSections, PLACEMENT_TOOLTIP, placementLabel, renderBeatStrip, renderBeatWheel, renderIconTile, structureIcon,
	structureLayout, type BeatStrip,
} from '../planning/structure/story-structure-presentation';
import { isCustomId } from '../planning/structure/custom-story-structures';
import { stripBinderOrderPrefix } from '../binder/binder-items';

export const VIEW_TYPE_BEAT_SHEET = 'saga-beat-sheet';

/** Coalesces Canvas, settings and metadata events; the derived signature then decides whether anything changed. */
const REFRESH_DELAY = 120;

const DEVELOPMENT_LABEL = { 'undeveloped': 'Undeveloped', 'in-development': 'In development', 'developed': 'Developed' } as const;
const STATE_HELP = 'Undeveloped and In development follow the synopsis. Developed is your own decision; it stays until you change it.';
const OMIT_HELP = 'An omitted beat keeps its card, text and connections but is left out of development and coverage counts.';
const TARGET_HELP = 'Your own intended position in the finished manuscript, by word count: a point (55) or a range (50–60). Optional.';

interface Loaded {
	key: string;
	scope: { projectId: string; manuscriptRoot: string; canvasPath: string } | null;
	structureId: string | null;
	definition: StoryStructureDefinition | null;
	snapshot: PlanningCanvasSnapshot | null;
	inventory: BeatInventory | null;
	error: string | null;
}

/** A beat card's synopsis in the session draft registry: the same target and field as Plot's beat synopsis. */
function synopsisTarget(ref: Pick<BeatCardRef, 'projectId' | 'canvasPath' | 'nodeId'>): DraftTarget {
	return { projectId: ref.projectId ?? '', kind: 'canvas', id: `${ref.canvasPath ?? ''}#${ref.nodeId}`, field: 'synopsis' };
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);

/**
 * Beat Sheet: an on-demand workspace view of the active project's story structure on the registered Planning Canvas
 * (D1). It holds view state only (the selected beat in the leaf state, collapses in memory). Every value is read from
 * the shared beat inventory over the Canvas and written back through the Planning service, which uses the live Canvas
 * when open and the closed file otherwise. Opening it never changes the Canvas.
 */
export class BeatSheetView extends ItemView {
	private selected: string | null = null;
	private data: Loaded | null = null;
	private signature = '';
	private generation = 0;
	private timer: number | null = null;
	private pendingNode: string | null = null;
	private highlightNode: string | null = null;
	/** A synopsis being saved: shown instead of the stale stored text until the Canvas reports the change. */
	private saving: { subtype: string; value: string } | null = null;
	private detailPending = false;
	/** The beat the detail pane shows; a focused field defers only a refresh of that same beat. */
	private rendered: string | null = null;
	private readonly collapsed = new Set<string>(['review', 'questions']);
	private readonly collapsedSections = new Set<string>();
	private strip: BeatStrip | null = null;
	// DOM
	private shell: HTMLElement | null = null;
	private headerActions!: HTMLElement;
	private banner!: HTMLElement;
	private summary!: HTMLElement;
	private body!: HTMLElement;
	private picker!: HTMLSelectElement;
	/** A circular structure's interactive wheel, above the beat list (the summary card keeps a compact ring). */
	private wheel!: HTMLElement;
	private list!: HTMLElement;
	private detail!: HTMLElement;
	private side!: HTMLElement;

	constructor(leaf: WorkspaceLeaf, private readonly plugin: SagaPlugin) { super(leaf); }

	getViewType(): string { return VIEW_TYPE_BEAT_SHEET; }
	getDisplayText(): string { return 'Beat sheet'; }
	getIcon(): string { return 'list-checks'; }

	getState(): Record<string, unknown> { return { beat: this.selected }; }
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const beat = state && typeof state === 'object' ? (state as Record<string, unknown>).beat : undefined;
		if (typeof beat === 'string') { this.selected = beat; if (this.shell) this.renderAll(); }
		await super.setState(state, result);
	}

	/** Select a canonical card's beat (from a Canvas card menu or Plot); an inactive card is highlighted in its list. */
	showNode(nodeId: string): void {
		this.pendingNode = nodeId;
		this.schedule(0);
	}

	/** A missing or conflicting card still has a definition identity in the Pacing table. */
	showDefinitionBeat(beat: PlotPointBeat): void {
		if (this.plugin.planning.activeStoryStructure() !== beat.structure) return;
		this.pendingNode = null;
		if (this.data?.definition?.id === beat.structure) this.select(beat.subtype);
		else { this.selected = beat.subtype; this.schedule(0, true); }
	}

	async onOpen(): Promise<void> {
		this.contentEl.empty();
		this.contentEl.addClass('saga-beat-sheet-container');
		const shell = this.shell = this.contentEl.createDiv({ cls: 'saga-beat-sheet' });
		const header = shell.createDiv('saga-bs-header');
		renderIconTile(header, 'layers', 'is-title');
		header.createEl('h2', { text: 'Beat sheet' });
		this.headerActions = header.createDiv('saga-bs-header-actions');
		this.banner = shell.createDiv({ cls: 'saga-bs-banner', attr: { role: 'status' } });
		this.summary = shell.createDiv('saga-bs-summary');
		this.body = shell.createDiv('saga-bs-body');
		const listPane = this.body.createDiv('saga-bs-list-pane');
		this.wheel = listPane.createDiv('saga-bs-wheel-panel');
		this.picker = listPane.createEl('select', { cls: 'dropdown saga-bs-picker', attr: { 'aria-label': 'Beat' } });
		this.picker.addEventListener('change', () => this.select(this.picker.value));
		this.list = listPane.createDiv({ cls: 'saga-bs-list', attr: { role: 'list', 'aria-label': 'Beats' } });
		this.list.addEventListener('keydown', event => this.listKey(event));
		this.detail = this.body.createDiv({ cls: 'saga-bs-detail', attr: { 'aria-live': 'polite' } });
		this.side = this.body.createDiv('saga-bs-side');
		// A passive refresh never rebuilds a focused field; it waits until focus leaves the beat detail.
		this.detail.addEventListener('focusout', () => window.setTimeout(() => {
			if (this.detailPending && !this.detail.contains(this.detail.ownerDocument.activeElement)) { this.detailPending = false; this.renderDetail(); }
		}, 0));
		this.subscribe();
		this.schedule(0);
	}

	async onClose(): Promise<void> {
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = null;
		this.generation++;
		this.flushSynopsis();
		this.shell = null;
		this.contentEl.empty();
	}

	private subscribe(): void {
		const planning = this.plugin.planning;
		this.register(planning.subscribe(() => this.schedule()));
		this.register(this.plugin.subscribeProjectSettings(() => this.schedule()));
		// A closed Canvas changes only through its file; summaries and renames arrive as metadata/vault events.
		this.registerEvent(this.app.vault.on('modify', file => {
			if (file instanceof TFile && file.path === this.data?.scope?.canvasPath) this.schedule();
		}));
		this.registerEvent(this.app.metadataCache.on('changed', file => {
			if (this.data?.inventory?.beats.some(entry => entry.assignments.some(item => item.path === file.path))) this.schedule(REFRESH_DELAY, true);
		}));
		this.registerEvent(this.app.vault.on('rename', () => this.schedule()));
		// A synopsis refused or resolved in Plot (the same beat card) shows here too.
		this.register(sessionDrafts.subscribe(() => this.schedule(0, true)));
	}

	private schedule(delay = REFRESH_DELAY, force = false): void {
		if (!this.shell) return;
		if (force) this.signature = '';
		if (this.timer !== null) window.clearTimeout(this.timer);
		this.timer = window.setTimeout(() => { this.timer = null; void this.reload(); }, delay);
	}

	private async reload(): Promise<void> {
		const generation = ++this.generation, planning = this.plugin.planning;
		const scope = planning.activeScope;
		const structureId = scope ? planning.activeStoryStructure() : null;
		const resolve = planning.projectStoryCatalogue();
		const definition = structureId ? resolve(structureId) ?? null : null;
		let snapshot: PlanningCanvasSnapshot | null = null, error: string | null = null;
		if (scope) {
			try { snapshot = await planning.snapshotForPlot(); if (!snapshot) error = 'The Planning Canvas is unavailable.'; }
			catch (failure) { error = errorText(failure); }
		}
		if (generation !== this.generation || !this.shell) return;
		const inventory = scope && definition && snapshot ? beatInventory(snapshot, definition, scope.manuscriptRoot, resolve) : null;
		const key = scope ? `${scope.projectId}\u0000${scope.canvasPath}` : '';
		this.data = { key, scope: scope && { projectId: scope.projectId, manuscriptRoot: scope.manuscriptRoot, canvasPath: scope.canvasPath },
			structureId, definition, snapshot, inventory, error };
		const signature = JSON.stringify([key, structureId, definition, error, inventory && {
			beats: inventory.beats.map(entry => [entry.status, entry.node?.id, entry.conflictNodeIds, entry.text, entry.planning,
				entry.development, entry.assignments, entry.inherited, entry.ideas, entry.primary?.status, cardId(entry)]),
			inactive: inventory.inactive.map(item => [item.node.id, item.beat.label, item.beat.structureName]),
			unresolved: inventory.unresolved,
		}]);
		const node = this.pendingNode;
		if (node) {
			this.pendingNode = null;
			const entry = inventory?.beats.find(item => item.node?.id === node || item.conflictNodeIds.includes(node));
			if (entry) this.selected = entry.beat.subtype;
			else this.highlightNode = node;
		}
		if (signature === this.signature && !node) return;
		this.signature = signature;
		this.renderAll();
	}

	// -------------------------------------------------------------------------------------------------------------
	// Rendering

	private renderAll(): void {
		if (!this.shell || !this.data) return;
		const { scope, definition, inventory, error } = this.data;
		const beats = definition?.points ?? [];
		if (!this.selected || !beats.some(beat => beat.subtype === this.selected)) this.selected = beats[0]?.subtype ?? null;
		this.renderHeaderActions();
		this.banner.empty();
		this.banner.toggle(!!(scope && definition && error));
		if (scope && definition && error) {
			setIcon(this.banner.createSpan({ attr: { 'aria-hidden': 'true' } }), 'alert-triangle');
			this.banner.createSpan({ text: `The Planning Canvas could not be read: ${error} Guidance stays available; beat states and editing return when the Canvas can be read.` });
		}
		this.body.toggle(!!definition);
		if (!scope || !definition) { this.renderEmpty(); return; }
		this.renderSummary(definition, inventory);
		const listFocused = this.list.contains(this.list.ownerDocument.activeElement);
		this.renderList(definition, inventory);
		if (listFocused) this.list.querySelector<HTMLElement>('.saga-bs-beat.is-selected')?.focus();
		if (this.rendered === this.selected && this.detail.contains(this.detail.ownerDocument.activeElement)) this.detailPending = true;
		else this.renderDetail();
		this.renderSide();
	}

	private renderEmpty(): void {
		this.summary.empty();
		const box = this.summary.createDiv('saga-bs-empty');
		const { scope, structureId } = this.data ?? { scope: null, structureId: null };
		if (!scope) { box.createEl('p', { text: 'Choose an active Saga project with a Planning Canvas to use the Beat Sheet.' }); return; }
		box.createEl('p', { text: structureId ? 'This project\'s story structure definition is unavailable. Choose a structure again in the Story Structure Library.'
			: 'This project has no story structure yet. Choose one to plan its beats here and on the Planning Canvas.' });
		button(box, 'layers', 'Open Story Structure Library', () => this.plugin.planning.openStoryStructurePicker(undefined, { openCanvas: true }), true);
	}

	private renderHeaderActions(): void {
		this.headerActions.empty();
		const entry = this.entry();
		if (this.data?.definition) {
			const show = button(this.headerActions, 'locate', 'Show on Canvas', () => entry?.node ? this.plugin.planning.showPlanningObject(entry.node.id) : undefined);
			show.disabled = !entry?.node;
			if (!entry?.node) setTooltip(show, 'This beat has no card on the Planning Canvas.');
		}
		button(this.headerActions, 'layers', 'Structure library', () => this.plugin.planning.openStoryStructurePicker(undefined, { openCanvas: true }), true);
		const more = this.headerActions.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': 'More actions' } });
		setIcon(more, 'more-horizontal');
		setTooltip(more, 'More actions');
		more.addEventListener('click', () => {
			const menu = new Menu(), inventory = this.data?.inventory, definition = this.data?.definition;
			if (inventory?.counts.missing) menu.addItem(item => item.setTitle(`Create missing cards (${inventory.counts.missing})`).setIcon('list-plus')
				.onClick(() => run(() => this.plugin.planning.createBeatCards())));
			if (definition) menu.addItem(item => item.setTitle('Inspect structure').setIcon('book-open').onClick(() => inspectStoryStructure(this.app, definition)));
			menu.addItem(item => item.setTitle('Open Planning Canvas').setIcon('layout-dashboard').onClick(() => run(() => this.plugin.planning.openPlanningCanvas())));
			const rect = more.getBoundingClientRect();
			menu.showAtPosition({ x: rect.right, y: rect.bottom + 4 });
		});
	}

	private renderSummary(definition: StoryStructureDefinition, inventory: BeatInventory | null): void {
		this.summary.empty();
		const card = this.summary.createDiv('saga-bs-summary-card');
		renderIconTile(card, structureIcon(definition));
		const text = card.createDiv('saga-bs-summary-text');
		const name = text.createDiv('saga-bs-summary-name');
		name.createSpan({ cls: 'saga-bs-summary-title', text: definition.name });
		name.createSpan({ cls: 'saga-story-pill', text: `${definition.points.length} beat${definition.points.length === 1 ? '' : 's'}` });
		name.createSpan({ cls: 'saga-story-pill is-active', text: isCustomId(definition.id) ? 'Custom' : 'Built-in' });
		if (definition.description) text.createDiv({ cls: 'saga-bs-summary-description', text: definition.description });
		const stats = card.createDiv('saga-bs-stats');
		const stat = (value: string, label: string, help?: string) => {
			const item = stats.createDiv('saga-bs-stat');
			item.createDiv({ cls: 'saga-bs-stat-label', text: label });
			item.createDiv({ cls: 'saga-bs-stat-value', text: value });
			if (help) setTooltip(item, help);
		};
		if (inventory) {
			const { counts } = inventory;
			stat(`${counts.developed}/${counts.expected}`, 'Developed', 'Beats you marked as developed, out of the beats not omitted.');
			stat(`${counts.assigned}/${counts.expected}`, 'Assigned', 'Beats with a direct scene or chapter assignment, out of the beats not omitted.');
			if (counts.inDevelopment) stat(String(counts.inDevelopment), 'In development', 'Beats with a synopsis that are not marked as developed.');
			if (counts.omitted) stat(String(counts.omitted), 'Omitted');
			if (counts.missing) stat(String(counts.missing), counts.missing === 1 ? 'Missing card' : 'Missing cards', 'Beats without a card on the Planning Canvas.');
			if (counts.conflicts) stat(String(counts.conflicts), counts.conflicts === 1 ? 'Conflict' : 'Conflicts', 'Beats claimed by more than one card, or by a malformed card.');
		}
		const preview = card.createDiv('saga-bs-summary-preview');
		const pick = (beat: PlotPointBeat) => this.select(beat.subtype);
		const circular = structureLayout(definition) === 'circle';
		this.body.toggleClass('is-circular', circular);
		preview.toggleClass('is-circular', circular);
		this.wheel.empty();
		this.wheel.toggle(circular);
		if (circular) renderBeatWheel(preview, definition);
		this.strip = circular ? renderBeatWheel(this.wheel, definition, { interactive: pick })
			: renderBeatStrip(preview, definition, { interactive: pick });
		const index = definition.points.findIndex(beat => beat.subtype === this.selected);
		if (index >= 0) this.strip.select(index);
	}

	private renderList(definition: StoryStructureDefinition, inventory: BeatInventory | null): void {
		const scroll = this.list.scrollTop;
		this.list.empty();
		this.picker.empty();
		const entries = new Map(inventory?.beats.map(entry => [entry.beat.subtype, entry] as const));
		const header = this.list.createDiv('saga-bs-pane-header');
		header.createEl('h3', { text: `Beats (${definition.points.length})` });
		for (const section of beatSections(definition)) {
			const key = section.name ?? '';
			const group = this.list.createDiv('saga-bs-group');
			const options = section.name ? this.picker.createEl('optgroup', { attr: { label: section.name } }) : this.picker;
			if (section.name) {
				const toggle = group.createEl('button', { cls: 'saga-bs-group-header', attr: { type: 'button', 'aria-expanded': String(!this.collapsedSections.has(key)) } });
				setIcon(toggle.createSpan({ cls: 'saga-bs-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
				toggle.createSpan({ cls: 'saga-bs-group-name', text: section.name });
				toggle.createSpan({ cls: 'saga-bs-group-count', text: `(${section.beats.length})` });
				toggle.addEventListener('click', () => {
					if (this.collapsedSections.has(key)) this.collapsedSections.delete(key); else this.collapsedSections.add(key);
					this.renderList(definition, this.data?.inventory ?? null);
				});
			}
			const collapsed = this.collapsedSections.has(key) && !section.beats.some(beat => beat.subtype === this.selected);
			group.toggleClass('is-collapsed', collapsed);
			const rows = group.createDiv('saga-bs-group-beats');
			for (const beat of section.beats) {
				const entry = entries.get(beat.subtype);
				options.createEl('option', { value: beat.subtype, text: `${beat.index + 1}. ${beat.label}${entry ? ` · ${statusText(entry)}` : ''}` });
				if (collapsed) continue;
				const row = rows.createEl('button', { cls: 'saga-bs-beat', attr: { type: 'button', role: 'listitem' } });
				row.toggleClass('is-selected', beat.subtype === this.selected);
				row.setAttr('aria-current', String(beat.subtype === this.selected));
				row.createSpan({ cls: 'saga-bs-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps(beatColorProps(beat));
				row.createSpan({ cls: 'saga-bs-beat-number', text: `${beat.index + 1}.` });
				row.createSpan({ cls: 'saga-bs-beat-label', text: beat.label });
				if (entry?.assignments.length && entry.status === 'card') {
					const assigned = row.createSpan({ cls: 'saga-bs-beat-assigned', attr: { 'aria-label': `${entry.assignments.length} assigned` } });
					setIcon(assigned, 'file-text');
					setTooltip(assigned, `Assigned to ${entry.assignments.length} scene${entry.assignments.length === 1 ? '' : 's'} or chapter${entry.assignments.length === 1 ? '' : 's'}`);
				}
				if (entry) statusIcon(row, entry);
				row.addEventListener('click', () => this.select(beat.subtype));
			}
		}
		this.picker.value = this.selected ?? '';
		if (inventory?.inactive.length) {
			const group = this.list.createDiv('saga-bs-group is-inactive');
			group.createDiv({ cls: 'saga-bs-group-title', text: `Inactive beat cards (${inventory.inactive.length})` });
			for (const { node, beat } of inventory.inactive) {
				const row = group.createEl('button', { cls: 'saga-bs-beat is-inactive', attr: { type: 'button' } });
				row.toggleClass('is-highlighted', node.id === this.highlightNode);
				row.createSpan({ cls: 'saga-bs-diamond', attr: { 'aria-hidden': 'true' } }).setCssProps(beatColorProps(beat));
				row.createSpan({ cls: 'saga-bs-beat-label', text: beat.label });
				row.createSpan({ cls: 'saga-bs-beat-structure', text: beat.structureName ?? this.structureName(beat.structure) });
				setTooltip(row, 'Kept from another structure or an earlier revision. Show it on the Canvas.');
				row.addEventListener('click', () => run(() => this.plugin.planning.showPlanningObject(node.id)));
			}
		}
		if (inventory?.unresolved.length) {
			const group = this.list.createDiv('saga-bs-group is-inactive');
			group.createDiv({ cls: 'saga-bs-group-title', text: `Unresolved beat cards (${inventory.unresolved.length})` });
			for (const id of inventory.unresolved) {
				const row = group.createEl('button', { cls: 'saga-bs-beat is-conflict', attr: { type: 'button' } });
				setIcon(row.createSpan({ cls: 'saga-bs-status', attr: { 'aria-hidden': 'true' } }), 'alert-triangle');
				row.createSpan({ cls: 'saga-bs-beat-label', text: 'Malformed beat identity' });
				setTooltip(row, 'Check this card\'s beat identity on the Planning Canvas.');
				row.addEventListener('click', () => run(() => this.plugin.planning.showPlanningObject(id)));
			}
		}
		this.list.scrollTop = scroll;
		if (this.highlightNode) this.list.querySelector('.is-highlighted')?.scrollIntoView({ block: 'nearest' });
		this.highlightNode = null;
	}

	private renderDetail(): void {
		const definition = this.data?.definition, beat = definition?.points.find(point => point.subtype === this.selected);
		this.detail.empty();
		this.rendered = beat?.subtype ?? null;
		if (!definition || !beat) return;
		const entry = this.entry();
		const head = this.detail.createDiv('saga-bs-detail-header');
		head.createDiv({ cls: 'saga-story-icon-tile is-small saga-bs-detail-tile', attr: { 'aria-hidden': 'true' } })
			.createSpan('saga-bs-diamond is-large').setCssProps(beatColorProps(beat));
		const heading = head.createDiv('saga-bs-detail-heading');
		heading.createEl('h3', { text: beat.label });
		heading.createDiv({ cls: 'saga-bs-muted', text: [`Beat ${beat.index + 1} of ${beat.count}`, beat.section].filter(Boolean).join(' · ') });
		const nav = head.createDiv('saga-bs-nav');
		const previous = button(nav, 'chevron-left', 'Previous', () => this.step(-1));
		previous.disabled = beat.index === 0;
		const next = button(nav, 'chevron-right', 'Next', () => this.step(1), false, true);
		next.disabled = beat.index === beat.count - 1;

		const controls = this.detail.createDiv('saga-bs-controls');
		const field = (label: string, help?: string) => {
			const box = controls.createDiv('saga-bs-control');
			const title = box.createDiv({ cls: 'saga-bs-control-label', text: label });
			if (help) { const icon = title.createSpan({ cls: 'saga-bs-help', attr: { 'aria-label': help } }); setIcon(icon, 'help-circle'); setTooltip(icon, help); }
			return box;
		};
		field('Type').createSpan({ cls: 'saga-story-pill', text: beat.kind });
		const suggested = field('Suggested placement', PLACEMENT_TOOLTIP);
		suggested.createDiv({ cls: 'saga-bs-control-value', text: placementLabel(beat) ?? (beat.placementNote ? 'See note' : '—') });
		const card = entry?.status === 'card' ? entry : null;
		const ref = card && this.ref(card);
		const target = field('Personal target', TARGET_HELP).createEl('input', { type: 'text', attr: { placeholder: 'e.g. 55 or 50–60', 'aria-label': 'Personal target (%)' } });
		target.value = formatBeatTarget(card?.planning.target);
		target.disabled = !ref;
		target.addEventListener('change', () => {
			const parsed = parseBeatTarget(target.value);
			target.toggleClass('is-invalid', parsed === 'invalid');
			if (parsed === 'invalid') { new Notice('Enter a percentage from 0 to 100, or a range such as 45–55.'); return; }
			if (card && ref) this.savePlanning(card, ref, { target: parsed });
		});
		const state = field('State', STATE_HELP).createEl('select', { cls: 'dropdown', attr: { 'aria-label': 'Development state' } });
		// The automatic state follows the synopsis; Developed is the author's own decision.
		state.createEl('option', { value: 'auto', text: card?.synopsis.trim() ? 'In development' : 'Undeveloped' });
		state.createEl('option', { value: 'developed', text: 'Developed' });
		state.value = card?.planning.developed ? 'developed' : 'auto';
		state.disabled = !ref;
		state.addEventListener('change', () => { if (card && ref) this.savePlanning(card, ref, { developed: state.value === 'developed' }); });
		const omit = field('Omitted', OMIT_HELP).createEl('label', { cls: 'saga-bs-check' });
		const omitBox = omit.createEl('input', { type: 'checkbox', attr: { 'aria-label': 'Intentionally omitted' } });
		omit.appendText('Intentionally omitted');
		omitBox.checked = !!card?.planning.omitted;
		omitBox.disabled = !ref;
		omitBox.addEventListener('change', () => { if (card && ref) this.savePlanning(card, ref, { omitted: omitBox.checked }); });
		if (beat.placementNote) this.detail.createDiv({ cls: 'saga-bs-note', text: `Placement: ${beat.placementNote}` });
		if (card?.planning.omitted) this.detail.createDiv({ cls: 'saga-bs-note', text: 'Intentionally omitted. Its card, text and connections stay; it is left out of development and coverage counts.' });

		this.renderSynopsis(beat, entry ?? null);
		renderBeatGuidance(this.detail, beat, definition, this.data?.inventory ?? null, this.collapsed, other => this.select(other.subtype));
	}

	private renderSynopsis(beat: PlotPointBeat, entry: BeatEntry | null): void {
		const section = this.detail.createDiv('saga-bs-synopsis');
		section.createEl('h4', { text: 'Synopsis' });
		const ref = entry?.status === 'card' ? this.ref(entry) : null;
		const target = ref ? synopsisTarget(ref) : null;
		const draft = target ? sessionDrafts.get(target) : undefined;
		// Drafts of this beat whose card is missing, contested or was replaced: readable, never saved to another card.
		const projectId = this.data?.scope?.projectId, structure = this.data?.definition?.id;
		const stranded = projectId && structure ? sessionDrafts.find(projectId, item => item.field === 'synopsis' && item !== draft
			&& item.context?.structure === structure && item.context.subtype === beat.subtype) : [];
		if (!entry || entry.status !== 'card') {
			const notice = section.createDiv('saga-bs-notice');
			if (!entry) notice.setText('Beat states and the synopsis appear when the Planning Canvas can be read.');
			else if (entry.status === 'missing') {
				notice.setText('This beat has no card on the Planning Canvas. Creating it opens the Canvas.');
				cardAction(notice, 'plus', 'Create card', () => this.plugin.planning.createBeatCards(beat.subtype), true);
			} else {
				notice.setText(`${entry.conflictNodeIds.length > 1 ? `${entry.conflictNodeIds.length} cards claim` : 'A card with a malformed identity claims'} this beat. Resolve this on the Planning Canvas before editing it here.`);
				const cards = notice.createDiv('saga-bs-inline-actions');
				entry.conflictNodeIds.forEach((id, index) => cardAction(cards, 'locate', `Show card ${index + 1}`, () => this.plugin.planning.showPlanningObject(id)));
			}
			for (const kept of stranded) this.strandedDraft(section, kept, 'Your unsaved synopsis is kept here until the card can be edited again.');
			return;
		}
		for (const kept of stranded) this.strandedDraft(section, kept, 'Your unsaved synopsis was written for an earlier card of this beat, so it cannot be saved to this one.');
		const input = section.createEl('textarea', { cls: 'saga-bs-synopsis-input', attr: { rows: '5', 'aria-label': 'Beat synopsis',
			placeholder: 'What happens in this beat? The same text as the card on the Planning Canvas, below its name.' } });
		input.value = draft ? draft.value : this.saving?.subtype === beat.subtype ? this.saving.value : entry.synopsis;
		input.dataset.base = entry.text;
		if (draft && target) {
			const notice = section.createDiv('saga-bs-notice is-warning', el => el.setText(`Not saved: ${draft.message}`));
			notice.createDiv({ cls: 'saga-bs-draft-saved', text: `Saved value: ${entry.synopsis || '(empty)'}` });
			const actions = notice.createDiv('saga-bs-inline-actions');
			cardAction(actions, 'save', DRAFT_SAVE_LABEL, () => this.saveSynopsis(entry, ref, input.value, true), true);
			cardAction(actions, 'rotate-ccw', DRAFT_USE_SAVED_LABEL, () => { sessionDrafts.discard(target); this.renderDetail(); });
		}
		input.disabled = !ref;
		// A kept draft follows the author's edits but is written only by Save my text.
		input.addEventListener('input', () => { if (target) sessionDrafts.edit(target, input.value); });
		input.addEventListener('change', () => { if (ref && target && !sessionDrafts.get(target)) this.saveSynopsis(entry, ref, input.value); });
		input.addEventListener('keydown', event => { if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); input.blur(); } });
	}

	private strandedDraft(section: HTMLElement, draft: SessionDraft, text: string): void {
		section.createDiv({ cls: 'saga-bs-notice is-warning', text });
		const kept = section.createEl('textarea', { cls: 'saga-bs-synopsis-input', attr: { rows: '5', readonly: '', 'aria-label': 'Unsaved synopsis' } });
		kept.value = draft.value;
		cardAction(section.createDiv('saga-bs-inline-actions'), 'x', DRAFT_DISCARD_LABEL, () => { sessionDrafts.discard(draft); this.renderDetail(); });
	}

	private renderSide(): void {
		this.side.empty();
		const entry = this.entry();
		if (!entry || entry.status !== 'card') { this.side.hide(); return; }
		this.side.show();
		const ref = this.ref(entry);
		// Connected ideas: a long list scrolls inside its panel so Manuscript stays in reach.
		const [ideaHead, ideaBody] = this.panel('ideas', 'lightbulb', `Connected ideas (${entry.ideas.length})`);
		if (ref) cardAction(ideaHead.createDiv('saga-bs-inline-actions saga-bs-panel-actions'), 'plus', 'Add idea on Canvas', () => this.plugin.planning.addBeatIdea(ref), true);
		if (!entry.ideas.length) ideaBody.createDiv({ cls: 'saga-bs-muted', text: 'No Idea cards are connected to this beat. Connect ideas to its card on the Canvas, or add one here.' });
		const ideaList = ideaBody.createDiv('saga-bs-idea-list');
		for (const idea of entry.ideas) {
			const row = ideaList.createEl('button', { cls: 'saga-bs-idea', attr: { type: 'button' } });
			setIcon(row.createSpan({ cls: 'saga-bs-row-icon', attr: { 'aria-hidden': 'true' } }), 'sticky-note');
			const text = row.createDiv('saga-bs-idea-text');
			text.createDiv({ cls: 'saga-bs-idea-title', text: idea.title });
			if (idea.preview) text.createDiv({ cls: 'saga-bs-idea-preview', text: idea.preview });
			setTooltip(row, 'Show on the Planning Canvas');
			row.addEventListener('click', () => run(() => this.plugin.planning.showPlanningObject(idea.nodeId)));
		}
		// Manuscript assignments
		const [head, manuscript] = this.panel('manuscript', 'book-open', `Manuscript (${entry.assignments.length})`);
		if (ref) {
			const actions = head.createDiv('saga-bs-inline-actions saga-bs-panel-actions');
			cardAction(actions, 'link', 'Assign existing', () => this.assign(entry, ref));
			cardAction(actions, 'file-plus', 'Create scene', () => this.plugin.planning.createBeatScene(ref, entry.beat.label, this.initialFolder(entry)), true);
		}
		manuscript.createDiv({ cls: 'saga-bs-muted', text: 'Scenes and chapters assigned to this beat, in manuscript order. An assigned chapter lists its scenes.' });
		if (entry.planning.omitted && entry.assignments.length)
			manuscript.createDiv({ cls: 'saga-bs-notice', text: 'This beat is omitted, so these retained assignments do not count toward coverage.' });
		if (entry.primary && entry.primary.status !== 'valid' && ref) {
			const notice = manuscript.createDiv('saga-bs-notice is-warning', el => el.setText(entry.primary!.status === 'not-moment'
				? 'A primary scene applies to Moment beats; this beat is a Phase.' : 'The primary scene is no longer assigned to this beat or held by an assigned chapter.'));
			cardAction(notice, 'x', 'Clear primary scene', () => this.savePlanning(entry, ref, { primaryScene: null }));
		}
		renderBeatAssignments(manuscript, entry, {
			app: this.app, root: this.data?.scope?.manuscriptRoot ?? '', snapshot: this.data?.snapshot ?? null,
			openScene: path => this.plugin.planning.openScene(path),
			menu: ref ? (row, item, primary) => this.assignmentMenu(row, item, primary, entry, ref) : undefined,
		});
	}

	/** A collapsible side panel (state kept in view memory): its header row for actions, and its body. */
	private panel(key: string, icon: string, title: string): [HTMLElement, HTMLElement] {
		const panel = this.side.createDiv('saga-bs-panel');
		panel.toggleClass('is-collapsed', this.collapsed.has(key));
		const head = panel.createDiv('saga-bs-pane-header');
		const toggle = head.createEl('button', { cls: 'saga-bs-panel-toggle', attr: { type: 'button', 'aria-expanded': String(!this.collapsed.has(key)) } });
		setIcon(toggle.createSpan({ cls: 'saga-bs-chevron', attr: { 'aria-hidden': 'true' } }), 'chevron-down');
		setIcon(toggle.createSpan({ cls: 'saga-bs-guidance-icon', attr: { 'aria-hidden': 'true' } }), icon);
		toggle.createEl('h3', { text: title });
		toggle.addEventListener('click', () => {
			if (this.collapsed.has(key)) this.collapsed.delete(key); else this.collapsed.add(key);
			panel.toggleClass('is-collapsed', this.collapsed.has(key));
			toggle.setAttr('aria-expanded', String(!this.collapsed.has(key)));
		});
		return [head, panel.createDiv('saga-bs-panel-body')];
	}

	private assignmentMenu(row: HTMLElement, item: BeatAssignment, primary: boolean, entry: BeatEntry, ref: BeatCardRef): void {
		const items: [string, string, () => unknown][] = [];
		if (item.kind === 'scene') items.push(['file-text', 'Open scene', () => this.plugin.planning.openScene(item.path)]);
		items.push(['locate', 'Show on Canvas', () => this.plugin.planning.showPlanningObject(item.nodeId)]);
		if (item.kind === 'scene' && entry.beat.kind === 'Moment' && item.sceneId) items.push(primary
			? ['star-off', 'Clear primary scene', () => this.savePlanning(entry, ref, { primaryScene: null })]
			: ['star', 'Set as primary scene', () => this.savePlanning(entry, ref, { primaryScene: item.sceneId! })]);
		// An inherited scene has no edge of its own; its Chapter's assignment is removed from the Chapter row.
		if (!item.via) items.push(['unlink', 'Remove assignment', () => this.plugin.planning.unassignBeat(ref, item.nodeId, item.edgeIds)]);
		this.rowMenu(row, items);
	}

	private rowMenu(parent: HTMLElement, items: readonly [string, string, () => unknown][]): void {
		const more = parent.createEl('button', { cls: 'clickable-icon saga-bs-row-more', attr: { type: 'button', 'aria-label': 'Actions' } });
		setIcon(more, 'more-horizontal');
		more.addEventListener('click', () => {
			const menu = new Menu();
			for (const [icon, title, action] of items) menu.addItem(item => item.setTitle(title).setIcon(icon).setWarning(title === 'Remove assignment')
				.onClick(() => run(action)));
			const rect = more.getBoundingClientRect();
			menu.showAtPosition({ x: rect.right, y: rect.bottom + 4 });
		});
	}

	// -------------------------------------------------------------------------------------------------------------
	// Actions

	private entry(): BeatEntry | undefined {
		return this.data?.inventory?.beats.find(entry => entry.beat.subtype === this.selected);
	}

	private ref(entry: BeatEntry): BeatCardRef | null {
		const id = cardId(entry), structure = this.data?.definition?.id, snapshot = this.data?.snapshot;
		if (!entry.node || !id || !structure || !snapshot) return null;
		return { projectId: snapshot.projectId, canvasPath: snapshot.canvasPath, nodeId: entry.node.id,
			cardId: id, structure, subtype: entry.beat.subtype };
	}

	private structureName(id: string): string {
		return this.plugin.planning.projectStoryCatalogue()(id)?.name ?? 'Another structure';
	}

	private select(subtype: string): void {
		if (!this.data?.definition?.points.some(beat => beat.subtype === subtype)) return;
		this.selected = subtype;
		this.detailPending = false;
		this.app.workspace.requestSaveLayout();
		this.renderHeaderActions();
		const index = this.data.definition.points.findIndex(beat => beat.subtype === subtype);
		this.strip?.select(index);
		this.renderList(this.data.definition, this.data.inventory);
		this.renderDetail();
		this.renderSide();
	}

	private step(offset: number): void {
		const points = this.data?.definition?.points ?? [];
		const index = points.findIndex(beat => beat.subtype === this.selected);
		const next = points[index + offset];
		if (next) this.select(next.subtype);
	}

	private listKey(event: KeyboardEvent): void {
		const offset = event.key === 'ArrowDown' ? 1 : event.key === 'ArrowUp' ? -1 : 0;
		const target = event.target as Node | null;
		if (!offset || !target?.instanceOf(HTMLElement) || !target.hasClass('saga-bs-beat') || target.hasClass('is-inactive')) return;
		event.preventDefault();
		this.step(offset);
		this.list.querySelector<HTMLElement>('.saga-bs-beat.is-selected')?.focus();
	}

	private saveSynopsis(entry: BeatEntry, ref: BeatCardRef | null, value: string, replace = false): void {
		if (!ref) return;
		const subtype = entry.beat.subtype, target = synopsisTarget(ref);
		// The revision this retry writes; a later edit of the draft keeps it unresolved.
		const attempt = replace ? sessionDrafts.edit(target, value) ?? undefined : undefined;
		// "Save my text" replaces whatever the card holds now; an ordinary save requires the text it was edited from.
		const expected = replace ? this.data?.inventory?.beats.find(item => item.beat.subtype === subtype)?.text ?? entry.text : entry.text;
		if (!replace && value === entry.synopsis) return;
		const saving = this.saving = { subtype, value };
		const settle = () => { if (this.saving === saving) this.saving = null; };
		void this.plugin.planning.updateBeatSynopsis(ref, value, expected).then(() => {
			settle();
			if (attempt !== undefined) sessionDrafts.resolve(target, attempt);
			if (replace) this.schedule(0, true);
		}, error => {
			settle();
			sessionDrafts.refuse(target, value, entry.synopsis, errorText(error), { attempt, context: { structure: ref.structure, subtype } });
			new Notice(errorText(error));
			this.schedule(0, true);
		});
	}

	/** On close, a focused synopsis with unsaved text is saved once (its change event may not fire). */
	private flushSynopsis(): void {
		const input = this.detail?.querySelector<HTMLTextAreaElement>('.saga-bs-synopsis-input:not([readonly])');
		const entry = this.entry();
		if (!input || !entry || entry.status !== 'card' || input.value === entry.synopsis) return;
		const ref = this.ref(entry);
		if (!ref || sessionDrafts.get(synopsisTarget(ref))) return;
		const value = input.value;
		// A refusal after the view has closed is kept for the session, so the text returns with the beat.
		void this.plugin.planning.updateBeatSynopsis(ref, value, entry.text).catch(error => {
			sessionDrafts.refuse(synopsisTarget(ref), value, entry.synopsis, errorText(error), { context: { structure: ref.structure, subtype: ref.subtype } });
			new Notice(`Beat sheet: the synopsis was not saved. ${errorText(error)}`);
		});
	}

	private savePlanning(entry: BeatEntry, ref: BeatCardRef, patch: BeatPlanningPatch): void {
		void this.plugin.planning.updateBeatPlanning(ref, entry.planning, patch).catch(error => {
			new Notice(errorText(error));
			this.schedule(0, true);
		});
	}

	private assign(entry: BeatEntry, ref: BeatCardRef): void {
		const snapshot = this.data?.snapshot, root = this.data?.scope?.manuscriptRoot;
		if (!snapshot || !root) return;
		new AssignModal(this.app, entry, assignableTargets(snapshot, root), root, ids => this.plugin.planning.assignBeat(ref, ids).then(count => {
			new Notice(count ? `Assigned ${count} item${count === 1 ? '' : 's'} to ${entry.beat.label}.` : 'Those items were already assigned.');
		})).open();
	}

	/** The folder of the beat's last assignment, so a new scene lands beside its existing material. */
	private initialFolder(entry: BeatEntry): string {
		const last = entry.assignments[entry.assignments.length - 1];
		return !last ? this.data?.scope?.manuscriptRoot ?? '' : last.kind === 'chapter' ? last.path : last.path.split('/').slice(0, -1).join('/');
	}

}

function cardId(entry: BeatEntry): string | null {
	const marker = entry.node ? readSagaCanvasMetadata(entry.node.data) : null;
	return marker?.kind === 'planning-card' ? marker.cardId : null;
}

function statusText(entry: BeatEntry): string {
	if (entry.status === 'missing') return 'Missing card';
	if (entry.status === 'conflict') return 'Conflict';
	if (entry.planning.omitted) return 'Omitted';
	return DEVELOPMENT_LABEL[entry.development!];
}

function statusIcon(parent: HTMLElement, entry: BeatEntry): void {
	const [icon, cls] = entry.status === 'missing' ? ['circle-dashed', 'is-missing'] : entry.status === 'conflict' ? ['alert-triangle', 'is-conflict']
		: entry.planning.omitted ? ['circle-slash', 'is-omitted'] : entry.development === 'developed' ? ['circle-check', 'is-developed']
			: entry.development === 'in-development' ? ['circle-dot', 'is-progress'] : ['circle', 'is-undeveloped'];
	const status = parent.createSpan({ cls: `saga-bs-status ${cls}`, attr: { 'aria-label': statusText(entry) } });
	setIcon(status, icon);
	setTooltip(status, statusText(entry));
}

function run(action: () => unknown): void {
	void Promise.resolve().then(action).catch(error => new Notice(errorText(error)));
}

/**
 * A card's contextual, repair or recovery action in Saga's flat action family (D-04): `accent` marks the card's one
 * contextual primary, such as Add idea on Canvas or Create scene. Structure library keeps the native accent of the
 * surface primary, and navigation keeps `button`.
 */
function cardAction(parent: HTMLElement, icon: string, label: string, action: () => unknown, accent = false): HTMLButtonElement {
	const element = actionButton(parent, { text: label, icon, accent });
	element.addEventListener('click', () => run(action));
	return element;
}

function button(parent: HTMLElement, icon: string, label: string, action: () => unknown, cta = false, iconLast = false): HTMLButtonElement {
	const element = parent.createEl('button', { cls: `saga-bs-button${cta ? ' mod-cta' : ''}`, attr: { type: 'button' } });
	const glyph = () => setIcon(element.createSpan({ cls: 'saga-bs-button-icon', attr: { 'aria-hidden': 'true' } }), icon);
	if (!iconLast) glyph();
	element.createSpan({ text: label });
	if (iconLast) glyph();
	element.addEventListener('click', () => run(action));
	return element;
}

/** Searchable, manuscript-ordered multi-select of the scenes and Chapters on the Planning Canvas. */
class AssignModal extends Modal {
	private readonly chosen = new Set<string>();
	private busy = false;
	constructor(app: import('obsidian').App, private readonly entry: BeatEntry, private readonly targets: readonly BeatAssignment[],
		private readonly root: string, private readonly apply: (ids: string[]) => Promise<void>) { super(app); }

	onOpen(): void {
		this.modalEl.addClass('saga-bs-assign-modal');
		this.titleEl.setText(`Assign to ${this.entry.beat.label}`);
		const { contentEl } = this;
		contentEl.createEl('p', { cls: 'saga-bs-muted', text: 'Choose scenes or whole chapters. A chapter is assigned as a whole, not scene by scene. Only items with a card on the Planning Canvas are listed.' });
		const search = contentEl.createEl('input', { type: 'search', attr: { placeholder: 'Search scenes and chapters', 'aria-label': 'Search scenes and chapters' } });
		const list = contentEl.createDiv({ cls: 'saga-bs-assign-list', attr: { role: 'list' } });
		const assigned = new Set(this.entry.assignments.map(item => item.nodeId));
		const footer = contentEl.createDiv('modal-button-container');
		const cancel = footer.createEl('button', { text: 'Cancel', attr: { type: 'button' } });
		cancel.addEventListener('click', () => this.close());
		const submit = footer.createEl('button', { cls: 'mod-cta', text: 'Assign', attr: { type: 'button' } });
		const update = () => { submit.setText(this.chosen.size ? `Assign (${this.chosen.size})` : 'Assign'); submit.disabled = !this.chosen.size || this.busy; };
		const draw = () => {
			list.empty();
			const query = search.value.trim().toLocaleLowerCase();
			const shown = this.targets.filter(target => !query || target.path.toLocaleLowerCase().includes(query));
			if (!shown.length) list.createDiv({ cls: 'saga-bs-muted', text: this.targets.length ? 'Nothing matches.' : 'No scenes or chapters have cards on the Planning Canvas yet.' });
			for (const target of shown) {
				const row = list.createEl('label', { cls: 'saga-bs-assign-row', attr: { role: 'listitem' } });
				const depth = target.path.slice(this.root.length).split('/').filter(Boolean).length - 1;
				row.setCssProps({ '--saga-bs-depth': String(Math.max(0, depth)) });
				const box = row.createEl('input', { type: 'checkbox' });
				box.checked = assigned.has(target.nodeId) || this.chosen.has(target.nodeId);
				box.disabled = assigned.has(target.nodeId);
				setIcon(row.createSpan({ cls: `node-icon${target.kind === 'chapter' ? ' is-folder-icon' : ''}`, attr: { 'aria-hidden': 'true' } }),
					target.kind === 'chapter' ? 'folder' : 'file-text');
				row.createSpan({ text: stripBinderOrderPrefix(target.name) });
				if (assigned.has(target.nodeId)) row.createSpan({ cls: 'saga-story-pill', text: 'Assigned' });
				else if (target.kind === 'chapter') row.createSpan({ cls: 'saga-bs-muted', text: 'Whole chapter' });
				box.addEventListener('change', () => { if (box.checked) this.chosen.add(target.nodeId); else this.chosen.delete(target.nodeId); update(); });
			}
		};
		search.addEventListener('input', draw);
		submit.addEventListener('click', () => {
			if (this.busy || !this.chosen.size) return;
			this.busy = true; update();
			const ids = this.targets.filter(target => this.chosen.has(target.nodeId)).map(target => target.nodeId);
			void this.apply(ids).then(() => this.close(), error => { this.busy = false; update(); new Notice(errorText(error)); });
		});
		draw(); update();
		search.focus();
	}

	onClose(): void { this.contentEl.empty(); }
}

/** Opens the Beat Sheet (reusing an existing leaf, like the Scene overview), optionally at a canonical card's beat. */
export async function openBeatSheet(workspace: { getLeavesOfType(type: string): WorkspaceLeaf[]; getLeaf(kind: 'tab'): WorkspaceLeaf; revealLeaf(leaf: WorkspaceLeaf): Promise<void> },
	nodeId?: string, beat?: PlotPointBeat): Promise<void> {
	const existing = workspace.getLeavesOfType(VIEW_TYPE_BEAT_SHEET)[0];
	const leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_BEAT_SHEET, active: true });
	await workspace.revealLeaf(leaf);
	if (leaf.view instanceof BeatSheetView) {
		if (nodeId) leaf.view.showNode(nodeId);
		else if (beat) leaf.view.showDefinitionBeat(beat);
	}
}
