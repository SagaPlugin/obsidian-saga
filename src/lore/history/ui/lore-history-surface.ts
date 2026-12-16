import { Component, FuzzySuggestModal, MarkdownRenderer, Modal, Menu, Notice, setIcon, type MarkdownView } from 'obsidian';
import type SagaPlugin from '../../../main';
import { HistorySurfaceSession, historyError, type HistoryAnchorChoice } from './lore-history-controller';
import { HistoryOverlayHost } from './lore-history-host';
import { HistorySurfaceDrafts, type HistorySurfaceDraft } from '../editing/lore-history-drafts';
import { historyButton, historyIconButton, historySelect, historyValueControl, historyValueDraft } from './lore-history-controls';
import { historyValueLabel, type HistoryComposedUnit } from '../lore-history-composition';
import { historyActiveState, requireHistory, type HistoryItem, type HistoryState } from '../lore-history-model';
import type { HistoryCursor } from '../lore-history-chronology';
import { historyEventState, historyNavigationStops, historySceneStateGroups, historyStateNavigation, type HistoryFocus } from '../lore-history-navigation';
import type { HistoryResolution } from '../lore-history-resolver';
import type { HistoryOperation, HistoryOperationDraft } from '../editing/lore-history-operations';
import type { TimelineMode } from '../../../timeline/timeline-view-model';
import { parseHistorySections } from '../lore-history-sections';
import { historyPropertyInventory } from '../lore-history-properties';
import type { HistoryConfigurationFocus } from '../editing/lore-history-configuration';
import { sameHistoryOwner } from '../lore-history-model';
import { validateHistoryValueDraft } from './lore-history-controls';
import { commitHistoryValueDraft, type HistoryValuePayload as ValuePayload } from '../editing/lore-history-value-edit';
import { historyStateAfterDeletion } from '../editing/lore-history-restore';
import { configuredPathContains } from '../../../core/projects';
import { calendarChoiceButton, calendarExclusionBadge, showCalendarChoiceMenu } from '../../../timeline/calendar/calendar-choice-control';

interface ValueEditor { draft: HistorySurfaceDraft; payload: ValuePayload; item: HistoryItem; host: HTMLElement; dirty: boolean; trigger: HTMLElement | null; }
interface RenderedUnit { host: HTMLElement; signature: string; lifetime: Component; unit: HistoryComposedUnit; actions: HTMLElement | null; actionsSignature: string; }

export function historyStateLabel(state: HistoryState, session: HistorySurfaceSession): string {
	const anchor = state.anchor, project = anchor.kind !== 'unanchored' ? session.chronology?.projects.find(project => project.id === anchor.projectId) : null;
	const path = anchor.kind === 'event' ? project?.eventIds.get(anchor.eventId) : anchor.kind === 'scene' ? project?.sceneIds.get(anchor.sceneId) : anchor.kind === 'chapter' ? anchor.relativeFolderPath : null;
	const number = session.document?.states.filter(state => state.kind !== 'baseline').findIndex(saved => saved.id === state.id) ?? -1;
	return `${state.kind === 'baseline' ? 'Initial state' : `State ${number + 1}`}${session.document && historyActiveState(session.document)?.id === state.id ? ' · Current' : ''} · ${anchor.kind === 'unanchored' ? 'Unassigned' : `${anchor.kind === 'event' ? 'Event' : anchor.kind === 'scene' ? 'Scene' : 'Chapter'}: ${path?.split('/').at(-1)?.replace(/\.md$/u, '') ?? 'Missing target'}`}`;
}
/** Explicit record inspection is outside chronology. It cannot promote the frozen
 * copy of the live phase into an editable historical record. */
export function historyRecordResolution(session: Pick<HistorySurfaceSession, 'document'> & Partial<Pick<HistorySurfaceSession, 'resolver'>>, state: HistoryState): HistoryResolution {
	const document = session.document!;
	if (historyActiveState(document)?.id === state.id && session.resolver) {
		const latest = session.resolver.resolve('world', { kind: 'latest' });
		return { ...latest, latest: false, items: latest.items.map(item => ({ ...item, establishing: [state], provenance: [{ stateId: state.id, valueId: null, source: 'live' }] })) };
	}
	const latest = session.resolver?.resolve('world', { kind: 'latest' });
	return { latest: false, reason: 'Saved record inspection; this list does not establish story order.', unpositioned: [], items: document.items.filter(item => item.enabled || state.persistentItems !== undefined && !state.persistentItems.includes(item.id)).map(item => {
		if (state.persistentItems?.includes(item.id)) {
			const shared = latest?.items.find(value => value.itemId === item.id);
			return { itemId: item.id, value: shared?.value ?? null, certainty: shared?.certainty ?? 'unresolved', persistent: true, establishing: [state], pending: [], reason: 'Persistent at this state; reads the ordinary note.', provenance: [{ stateId: state.id, valueId: null, source: 'live' }] };
		}
		return { itemId: item.id, value: document.values.find(cell => cell.id === state.values[item.id])!.value, certainty: 'confirmed', establishing: [state], pending: [], reason: 'Saved record, outside chronology.', provenance: [{ stateId: state.id, valueId: state.values[item.id]!, source: 'frozen' }] };
	}) };
}

export class HistoryAnchorChooser extends FuzzySuggestModal<HistoryAnchorChoice> {
	private chosen = false;
	constructor(private session: HistorySurfaceSession, private selected: (choice: HistoryAnchorChoice | null) => void, private includeChapters = true) { super(session.plugin.app); this.setPlaceholder(includeChapters ? 'Search events, scenes or chapters' : 'Search events or scenes'); }
	getItems(): HistoryAnchorChoice[] { return this.session.choices().filter(choice => choice.kind !== 'unanchored' && (this.includeChapters || choice.kind !== 'chapter')); }
	getItemText(item: HistoryAnchorChoice): string { return item.label; }
	onChooseItem(item: HistoryAnchorChoice): void { this.chosen = true; this.selected(item); }
	onClose(): void { if (!this.chosen) this.selected(null); }
}

/** Production same-tab surface. Each render unit owns its Markdown children and
 * is replaced only when its composed content/provenance changes. */
export class LoreHistorySurface extends Component {
	readonly host: HistoryOverlayHost;
	private mode: TimelineMode = 'world';
	private cursor: HistoryCursor = { kind: 'latest' };
	private recordId: string | null = null;
	private status!: HTMLElement;
	private navigation!: HTMLElement;
	private positionLabel: HTMLElement | null = null;
	private body!: HTMLElement;
	private statesPanel!: HTMLElement;
	private statesTrigger!: HTMLButtonElement;
	private selectedState!: HTMLElement;
	private navigationKey: string | null = null;
	/** The display calendar the last chronology placed World time on (custom calendars); undefined before the first. */
	private calendarScale: string | null | undefined = undefined;
	private timeEvents: HTMLElement | null = null;
	private stopEvents: ReturnType<typeof historyNavigationStops>[number]['events'] = [];
	private sceneStates: ReturnType<typeof historySceneStateGroups> = new Map();
	private properties!: HTMLElement;
	private repair!: HTMLElement;
	private repairTrigger!: HTMLButtonElement;
	private repairPopulated = false;
	private action!: HTMLElement;
	private dirtyNavigation!: HTMLElement;
	private rendered = new Map<string, RenderedUnit>();
	private editor: ValueEditor | null = null;
	private focusItem: string | null = null;
	private busy = false;
	private closed = false;
	private frame: number | null = null;
	private generation = 0;
	private refreshTimer: number | null = null;
	private draftWrite = 0;
	private stateDraft: HistoryOperationDraft | null = null;
	private openModals = new Set<Modal>();
	/** An Event whose state the next refresh selects, as choosing it in States does; consumed by that refresh. */
	private eventFocus: HistoryFocus | null;
	constructor(private plugin: SagaPlugin, readonly session: HistorySurfaceSession, view: MarkdownView, private drafts: HistorySurfaceDrafts,
		private configure: (focus?: HistoryConfigurationFocus) => void, private finished: () => void, eventFocus: HistoryFocus | null = null) {
		super(); this.eventFocus = eventFocus; this.host = new HistoryOverlayHost(plugin.app, view, () => plugin.analysis.activeLeaf?.view === view, () => this.close(false));
	}
	private error = (error: unknown) => {
		if (this.closed) return;
		const message = `${historyError(error)} Drafts and recovery material are retained.`;
		this.status.setText(message); this.editor?.host.querySelector<HTMLElement>('[data-history-editor-status]')?.setText(message);
	};
	private button(parent: HTMLElement, label: string, action: () => void | Promise<void>) {
		return historyButton(parent, label, async () => { if (this.busy || this.closed) return; this.busy = true; const editor = this.editor; if (editor) editor.host.inert = true; try { await action(); } finally { this.busy = false; if (editor) editor.host.inert = false; } }, this.error);
	}
	private icon(parent: HTMLElement, name: string, label: string, action: () => void | Promise<void>) {
		return historyIconButton(parent, name, label, async () => { if (this.busy || this.closed) return; this.busy = true; const editor = this.editor; if (editor) editor.host.inert = true; try { await action(); } finally { this.busy = false; if (editor) editor.host.inert = false; } }, this.error);
	}
	private choice(parent: HTMLElement, label: string, action: () => void | Promise<void>) {
		const button = this.button(parent, label, action); button.removeClass('saga-maps-button'); button.addClass('saga-history-state-choice'); return button;
	}
	onload(): void {
		this.addChild(this.host);
		const root = this.host.root, header = root.createDiv('saga-history-header');
		const icon = (name: string, label: string, action: () => void | Promise<void>) => historyIconButton(header, name, label, async () => { if (this.busy || this.closed) return; this.busy = true; const editor = this.editor; if (editor) editor.host.inert = true; try { await action(); } finally { this.busy = false; if (editor) editor.host.inert = false; } }, this.error);
		icon('arrow-left', 'Back to note', () => this.navigate(() => this.close()));
		header.createEl('strong', { text: 'History' });
		this.selectedState = header.createSpan('saga-history-selected-state');
		icon('plus', 'New state', () => this.navigate(() => this.saveState()));
		icon('calendar-plus', 'Assign current state', () => this.navigate(async () => {
			await this.session.refresh(true);
			const state = this.session.document && historyActiveState(this.session.document);
			if (state) await this.assignState(state);
			else this.status.setText('Create a state before assigning it.');
		}));
		this.statesTrigger = icon('list', 'States', () => this.navigate(() => this.showStates()));
		this.statesTrigger.setAttribute('aria-haspopup', 'dialog'); this.statesTrigger.setAttribute('aria-expanded', 'false');
		// Cross-navigation (D9): the Relationships workspace at the same cursor, centred on this note.
		icon('waypoints', 'Open in Relationships at this point', () => this.navigate(() => this.plugin.openRelationships(this.session.file.path,
			this.cursor.kind === 'latest' ? { kind: 'latest' } : { kind: 'at', mode: this.mode, cursor: this.cursor, label: this.positionLabel?.textContent || 'History point' })));
		icon('settings-2', 'Configure history', () => this.navigate(() => this.configure()));
		this.repairTrigger = icon('wrench', 'Repair history', () => this.navigate(() => this.showRepair()));
		this.repairTrigger.setAttribute('aria-haspopup', 'dialog'); this.repairTrigger.setAttribute('aria-expanded', 'false');
		icon('search', 'Find event or scene', () => this.navigate(() => this.chooseAnchor(choice => {
			if (choice.kind === 'unanchored' || choice.kind === 'chapter') return;
			this.recordId = null;
			if (choice.kind === 'scene') { this.mode = 'manuscript'; this.navigationKey = `${choice.projectId}:${choice.path}`; }
			const cursor: HistoryCursor = { kind: choice.kind, projectId: choice.projectId, path: choice.path, side: choice.kind === 'event' ? 'after' : 'before' };
			this.cursor = cursor; this.fillNavigation(); this.cursor = cursor; this.paint();
		}, false)));
		this.statesPanel = header.createDiv({ cls: 'saga-history-states-popup', attr: { role: 'dialog', 'aria-label': 'Saved states' } }); this.statesPanel.hidden = true;
		this.repair = header.createDiv({ cls: 'saga-history-states-popup saga-history-repair-popup', attr: { role: 'dialog', 'aria-label': 'Repair history' } }); this.repair.hidden = true;
		this.registerDomEvent(root.ownerDocument, 'pointerdown', event => {
			if (!this.statesPanel.hidden && !this.statesPanel.contains(event.target as Node) && !this.statesTrigger.contains(event.target as Node)) this.showStates(false);
			if (!this.repair.hidden && !this.repair.contains(event.target as Node) && !this.repairTrigger.contains(event.target as Node)) this.showRepair(false);
			if (this.editor && !this.busy && !this.editor.host.contains(event.target as Node) && !this.editor.trigger?.contains(event.target as Node)) void this.navigate(() => {});
		}, true);
		this.registerDomEvent(root.ownerDocument, 'scroll', event => { if (this.editor && !this.editor.host.contains(event.target as Node)) this.positionEditor(); }, true);
		const ownerWindow = root.ownerDocument.defaultView; if (ownerWindow) this.registerDomEvent(ownerWindow, 'resize', () => this.positionEditor());
		this.status = root.createDiv({ cls: 'saga-history-status', attr: { role: 'status', 'aria-live': 'polite' } });
		this.dirtyNavigation = root.createDiv(); this.navigation = root.createDiv('saga-history-navigation');
		this.action = root.createDiv('saga-history-action');
		const reading = root.createDiv('saga-history-reading markdown-preview-view markdown-rendered');
		reading.toggleClass('is-readable-line-width', this.host.view.contentEl.hasClass('is-readable-line-width') || !!this.host.view.contentEl.querySelector('.is-readable-line-width'));
		this.body = reading.createDiv('markdown-preview-sizer markdown-preview-section');
		this.body.createDiv({ cls: 'inline-title', text: this.session.file.basename });
		// Native metadata classes are subject to Obsidian/theme/eye hiding rules.
		// Historical properties are composed content, with their own visibility.
		this.properties = this.body.createDiv('saga-history-properties');
		this.properties.createEl('h2', { text: 'Properties' });
		this.register(this.session.subscribe(rename => {
			// Presentation cursors follow proven native moves immediately, even in
			// hidden/dirty leaves. Durable anchors still resolve only by identity.
			const cursor = this.cursor;
			if (rename && (cursor.kind === 'scene' || cursor.kind === 'scene-stop' || cursor.kind === 'event') && configuredPathContains(rename.oldPath, cursor.path)) {
				this.cursor = { ...cursor, path: rename.newPath + cursor.path.slice(rename.oldPath.length) };
				if (cursor.kind !== 'event') this.navigationKey = `${cursor.projectId}:${this.cursor.path}`;
			}
			if (this.editor?.dirty) this.status.setText('The note or saved state changed. Your draft is retained; review the changed target before saving.');
			else if (!this.busy && !this.openModals.size && this.visible()) this.scheduleRefresh();
		}));
		this.registerEvent(this.plugin.app.workspace.on('active-leaf-change', () => {
			if (this.editor) { if (this.visible()) { this.editor.host.showPopover?.(); this.positionEditor(); } else this.editor.host.hidePopover?.(); }
			if (this.visible() && !this.editor) {
				if (this.session.stale || this.session.chronologyError) this.scheduleRefresh();
				else this.paint(); // Resume a render that yielded while the tab was hidden.
			}
		}));
		this.registerDomEvent(root, 'keydown', event => {
			if (event.key !== 'Escape') return;
			if (this.editor) { event.preventDefault(); event.stopPropagation(); void this.navigate(() => {}); }
			else if (!this.repair.hidden) { event.preventDefault(); this.showRepair(false); this.repairTrigger.focus(); }
			else if (!(event.target as Element)?.closest('input, textarea, select')) { event.preventDefault(); if (!this.statesPanel.hidden) { this.showStates(false); this.statesTrigger.focus(); } else void this.navigate(() => this.close()); }
		});
		this.register(() => {
			this.closed = true; this.generation++;
			if (this.frame !== null) window.cancelAnimationFrame(this.frame);
			if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer);
			for (const modal of this.openModals) modal.close(); this.openModals.clear();
			this.rendered.clear(); this.editor = null; this.stateDraft = null;
		});
		void this.refresh(true).catch(this.error);
		header.querySelector('button')?.focus();
	}
	private visible(): boolean { return !this.closed && (typeof this.host.root.isShown !== 'function' || this.host.root.isShown()); }
	private scheduleRefresh(): void { if (this.refreshTimer !== null) window.clearTimeout(this.refreshTimer); this.refreshTimer = window.setTimeout(() => { this.refreshTimer = null; if (this.visible() && !this.editor && !this.busy) void this.refresh().catch(this.error); }, 150); }
	private async refresh(initial = false): Promise<void> {
		await this.session.refresh(true, () => this.visible()); if (this.closed) return;
		this.sceneStates = historySceneStateGroups(this.session.document, this.session.chronology);
		if (this.session.chronology) {
			// World positions on another display calendar mean other numbers: never reinterpret them, start from the last stop.
			const scale = this.session.chronology.calendar?.scale ?? null;
			if (this.calendarScale !== undefined && scale !== this.calendarScale && (this.cursor.kind === 'world-stop' || this.cursor.kind === 'numeric')) { this.navigationKey = null; this.cursor = { kind: 'latest' }; }
			this.calendarScale = scale;
		}
		if (initial) {
			const last = historyNavigationStops(this.session.chronology, this.mode).at(-1);
			if (last) { this.navigationKey = last.key; this.cursor = last.cursor; this.recordId = null; }
			else this.recordId = this.session.document?.states.filter(state => state.kind !== 'baseline').at(-1)?.id ?? null;
		}
		const focus = this.eventFocus, focused = focus && historyEventState(this.session.document, focus); this.eventFocus = null;
		if (focused) this.recordId = focused.id;
		const record = this.session.document?.states.find(state => state.id === this.recordId);
		const position = record && historyStateNavigation(record, this.session.chronology, this.mode);
		if (position) { this.mode = position.mode; this.navigationKey = position.stop.key; this.cursor = position.stop.cursor; }
		this.fillNavigation(); this.drawRepair();
		if (!this.statesPanel.hidden) this.showStates(true);
		try { await this.drawRetainedDrafts(); } catch (error) { this.repair.createEl('p', { cls: 'saga-history-warning', text: historyError(error) }); }
		this.paint();
		this.status.setText(this.session.pending.length ? 'An unfinished operation needs attention in Repair history.' : this.editor ? 'Review the saved target before saving your draft.' : this.session.chronologyError ? 'Timeline browsing is unavailable. Saved states and New state remain available.' : '');
		if (this.editor) this.drawDraftRebase();
		if (focus && !focused) this.status.setText('stateId' in focus ? 'That state no longer exists in this note’s History.' : 'This note has no state at that event any more.');
		else if (focused && !position) this.status.setText('This state has no position on the timeline. Showing its saved content.');
	}
	/** Selects the note's state at one Event, or one named state, in an already open History (Event Details' Lore state pills, Lore explorer). */
	focusEventState(focus: HistoryFocus): void | Promise<void> {
		return this.navigate(async () => { this.eventFocus = focus; this.showStates(false); this.showRepair(false); await this.refresh(); });
	}
	private navigate(action: () => void | Promise<void>): void | Promise<void> {
		if (!this.editor || !this.editor.dirty) { this.dismissEditor(); return action(); }
		this.editor.host.appendChild(this.dirtyNavigation);
		this.dirtyNavigation.empty(); this.dirtyNavigation.createEl('p', { text: 'Finish the historical draft before navigating. Its recovery copy is retained.' });
		this.button(this.dirtyNavigation, 'Save and continue', async () => { await this.saveEditor(); this.dirtyNavigation.empty(); await action(); });
		this.button(this.dirtyNavigation, 'Discard and continue', async () => { await this.discardEditor(); this.dirtyNavigation.empty(); await action(); });
		this.button(this.dirtyNavigation, 'Keep editing', () => this.dirtyNavigation.empty());
		this.dirtyNavigation.querySelector('button')?.focus();
	}
	private fillNavigation(): void {
		this.navigation.empty(); this.navigation.addClass('saga-maps-timeline');
		const row = this.navigation.createDiv('saga-history-timeline-row');
		const controls = row.createDiv('saga-maps-timeline-controls'); controls.createSpan({ cls: 'saga-maps-section-label', text: 'Timeline' });
		const modes = controls.createDiv({ cls: 'saga-maps-segmented', attr: { role: 'group', 'aria-label': 'History chronology' } });
		for (const [mode, label] of [['world', 'World time'], ['manuscript', 'Manuscript order']] as const) {
			const button = this.button(modes, label, () => this.navigate(() => { this.mode = mode; this.navigationKey = null; this.recordId = null; this.fillNavigation(); this.paint(); }));
			button.setText(''); setIcon(button.createSpan('saga-maps-icon'), mode === 'world' ? 'calendar-range' : 'book-open'); button.createSpan({ text: label });
			button.toggleClass('is-active', this.mode === mode); button.setAttribute('aria-pressed', String(this.mode === mode));
			const calendar = this.session.chronology?.calendar;
			const arrow = mode === 'world' ? calendarChoiceButton(button, calendar) : null;
			if (arrow && calendar) arrow.addEventListener('click', event => showCalendarChoiceMenu(event, calendar, key => void this.navigate(() => this.plugin.timelineCalendarChoices.set(this.session.owner, key))));
		}
		if (this.mode === 'world') calendarExclusionBadge(controls, this.session.chronology?.calendar, 'saga-maps-badge');
		const steps = historyNavigationStops(this.session.chronology, this.mode);
		const cursor = this.cursor;
		let index = cursor.kind === 'event' && this.mode === 'world' ? steps.findIndex(step => step.events.some(item => item.event.path === cursor.path && item.event.project?.id === cursor.projectId)) : steps.findIndex(step => step.key === this.navigationKey);
		if (index < 0) { index = Math.max(0, steps.length - 1); if (!this.recordId && steps[index]) this.cursor = steps[index]!.cursor; }
		if (steps[index]) this.navigationKey = steps[index]!.key;
		const scrub = row.createDiv('saga-maps-timeline-scrub');
		const choose = (next: number) => this.navigate(() => { const step = steps[next]; if (!step) return; index = next; this.navigationKey = step.key; this.cursor = step.cursor; this.recordId = null; update(); this.paint(); });
		const previousText = this.mode === 'world' ? 'Previous date/time' : 'Previous scene';
		const previous = this.button(scrub, previousText, () => choose(index - 1));
		previous.setText(''); setIcon(previous.createSpan('saga-maps-icon'), 'chevron-left'); previous.createSpan({ text: previousText });
		const slider = scrub.createDiv('saga-maps-timeline-slider');
		const range = slider.createEl('input', { type: 'range', attr: { min: '0', max: String(Math.max(0, steps.length - 1)), step: '1', 'aria-label': 'History position' } }); range.disabled = steps.length < 2;
		range.addEventListener('input', () => { const next = Number(range.value); range.value = String(index); void choose(next); });
		const nextText = this.mode === 'world' ? 'Next date/time' : 'Next scene';
		const next = this.button(scrub, nextText, () => choose(index + 1)); next.addClass('saga-maps-step-next');
		next.setText(''); setIcon(next.createSpan('saga-maps-icon'), 'chevron-right'); next.createSpan({ text: nextText });
		this.positionLabel = this.navigation.createEl('output', { cls: 'saga-maps-timeline-anchor' });
		const events = this.navigation.createDiv('saga-history-time-events'); this.timeEvents = events;
		const update = () => {
			const step = steps[index]; range.value = String(index); range.setAttribute('aria-valuetext', step?.label ?? 'No story positions');
			previous.disabled = index <= 0; next.disabled = index >= steps.length - 1;
			this.positionLabel!.setText(step?.label ?? 'No story positions'); events.empty();
			this.stopEvents = this.mode === 'world' ? step?.events ?? [] : [];

		}; update();
	}
	private paint(): void {
		if (this.frame !== null || this.closed || !this.visible()) return;
		const state = this.session.document?.states.find(state => state.id === this.recordId);
		this.selectedState.setText(state ? historyStateLabel(state, this.session) : 'Current selection');
		this.frame = window.requestAnimationFrame(() => { this.frame = null; void this.renderComposition().catch(this.error); });
	}
	private async renderComposition(): Promise<void> {
		if (!this.visible() || this.session.stale || this.editor) return;
		const generation = ++this.generation, doc = this.session.document;
		if (this.session.pending.length || !this.session.compose) {
			this.clearUnits(); this.body.querySelector('[data-history-empty]')?.remove(); this.properties.hidden = true;
			this.body.createEl('p', { text: this.session.pending.length ? 'History is unavailable until the retained operation is repaired.' : 'Choose Historical fields in Configure history, or create your first state.', attr: { 'data-history-empty': '' } }); return;
		}
		const record = doc?.states.find(state => state.id === this.recordId);
		const result = record ? historyRecordResolution(this.session, record) : this.session.resolver?.resolve(this.mode, this.cursor) ?? { items: [], unpositioned: [], latest: true, reason: '' };
		if (!record && this.cursor.kind !== 'latest') {
			const establishing = [...new Map(result.items.flatMap(item => item.establishing).map(state => [state.id, state])).values()];
			this.selectedState.setText(establishing.map(state => historyStateLabel(state, this.session)).join(' ? ') || 'No confirmed state');
		}
		this.drawPositionChoices(result, record);
		this.body.querySelector('[data-history-empty]')?.remove();
		const units = this.session.compose(result), keys = new Set(units.map(unit => unit.key));
		this.properties.hidden = !units.some(unit => unit.key.startsWith('property:') || unit.item?.kind === 'property');
		for (const [key, unit] of this.rendered) if (!keys.has(key)) { this.removeChild(unit.lifetime); unit.host.remove(); this.rendered.delete(key); }
		let count = 0;
		for (const unit of units) {
			if (this.closed || generation !== this.generation || this.session.stale || !this.visible()) return;
			// Markdown children depend on displayed bytes/source context, not the
			// establishing state's complete map. Equal prose can have new provenance.
			const signature = JSON.stringify([unit.heading, unit.markdown, unit.sourcePath, unit.detached, unit.value, !!unit.item]), old = this.rendered.get(unit.key);
			const property = unit.item?.kind === 'property' || unit.key.startsWith('property:');
			const parent = property ? this.properties : this.body;
			if (old?.signature === signature) { old.unit = unit; this.updateFieldActions(old); parent.appendChild(old.host); continue; }
			if (old) { this.removeChild(old.lifetime); old.host.remove(); }
			const host = parent.createDiv(property ? 'saga-history-unit saga-history-property' : 'saga-history-unit saga-history-section'), lifetime = this.addChild(new Component());
			const rendered: RenderedUnit = { host, lifetime, signature: '', unit, actions: null, actionsSignature: '' }; this.rendered.set(unit.key, rendered);
			this.bindFieldMenu(rendered);
			if (unit.detached) host.createEl('p', { cls: 'saga-history-warning', text: 'Detached historical section · not placed in the current note. Use explicit reattachment in the repair controls.' });
			if (property) {
				host.createDiv({ cls: 'saga-history-property-key', text: unit.heading });
				const valueHost = host.createDiv('saga-history-property-value');
				if (unit.value) {
					if (unit.value.presence === 'present' && (typeof unit.value.value === 'string' || Array.isArray(unit.value.value)) && historyValueLabel(unit.value) !== 'Empty text' && historyValueLabel(unit.value) !== 'Empty list') {
						const markdown = Array.isArray(unit.value.value) ? unit.value.value.join(', ') : unit.value.value;
						await MarkdownRenderer.render(this.plugin.app, markdown, valueHost, unit.sourcePath, lifetime);
					} else if (unit.value.presence === 'present' && typeof unit.value.value === 'boolean') { const checkbox = valueHost.createEl('input', { type: 'checkbox', attr: { 'aria-label': unit.heading } }); checkbox.checked = unit.value.value; checkbox.disabled = true; }
					else valueHost.setText(historyValueLabel(unit.value));
				} else valueHost.setText(unit.item ? 'No confirmed value' : unit.markdown);
			} else {
				if (unit.heading || unit.markdown) await MarkdownRenderer.render(this.plugin.app, [unit.heading, unit.markdown].filter(Boolean).join('\n\n'), host, unit.sourcePath, lifetime);
				if (!unit.markdown && unit.item) host.createDiv({ text: historyValueLabel(unit.value) });
			}
			if (this.closed || generation !== this.generation || this.session.stale || !this.visible()) return;
			this.updateFieldActions(rendered);
			if (generation === this.generation && !this.session.stale) rendered.signature = signature;
			if (++count % 24 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
		}
		// Certainty belongs to its field; normal reading needs no repeated tutorial.
		if (this.focusItem && !this.editor) { this.body.querySelector<HTMLElement>(`[data-history-edit="${this.focusItem}"]`)?.focus(); this.focusItem = null; }
	}
	private drawPositionChoices(result: HistoryResolution, record?: HistoryState): void {
		if (!this.timeEvents) return; this.timeEvents.empty();
		const establishing = record ? [record] : [...new Map(result.items.flatMap(item => item.establishing).map(state => [state.id, state])).values()];
		if (this.mode === 'manuscript') {
			const states = this.sceneStates.get(this.navigationKey ?? '') ?? [];
			if (states.length < 2 || record && !states.some(state => state.id === record.id)) return;
			const selected = establishing.length === 1 ? establishing[0] : null, others = selected ? states.filter(state => state.id !== selected.id) : states;
			const group = this.timeEvents.createEl('details'); group.createEl('summary', { text: `Other states (${others.length})` });
			for (const state of others) this.choice(group, historyStateLabel(state, this.session), () => this.navigate(() => { this.recordId = state.id; this.paint(); }));
			return;
		}
		const paths = new Set(establishing.flatMap(state => state.anchor.kind === 'event' ? [this.session.chronology?.projects.find(project => project.id === (state.anchor.kind === 'event' ? state.anchor.projectId : ''))?.eventIds.get(state.anchor.eventId)] : []));
		const current = this.stopEvents.filter(item => paths.has(item.event.path));
		if (record && !current.length) return;
		if (current.length) this.timeEvents.createDiv({ text: `State from: ${current.map(item => item.event.title).join(', ')}` });
		const others = current.length > 1 ? this.stopEvents : this.stopEvents.filter(item => !paths.has(item.event.path));
		if (others.length && this.stopEvents.length > 1) {
			const group = this.timeEvents.createEl('details'); group.createEl('summary', { text: `Other events (${others.length})` });
			for (const item of others) this.choice(group, item.event.title, () => this.navigate(() => { this.recordId = null; this.cursor = { kind: 'event', projectId: item.event.project!.id, path: item.event.path, side: 'after' }; this.paint(); }));
		}
	}
	private clearUnits(): void { for (const unit of this.rendered.values()) { this.removeChild(unit.lifetime); unit.host.remove(); } this.rendered.clear(); }
	private bindFieldMenu(rendered: RenderedUnit): void {
		rendered.host.addEventListener('contextmenu', event => {
			const unit = rendered.unit;
			if (!unit.heading) return;
			if ((event.target as Element | null)?.closest('a, input, textarea, button, select, summary')) return;
			event.preventDefault(); event.stopPropagation(); const menu = new Menu();
			menu.addItem(item => item.setTitle(unit.item ? 'Make this field persistent' : 'Make this field historical').setIcon('history').onClick(() => this.navigate(() => this.configure({ expectedSource: this.session.source, from: unit.from,
				...(unit.key.startsWith('property:') ? { propertyKey: unit.heading } : {}), historical: !unit.item }))));
			menu.showAtMouseEvent(event);
		});
	}
	private updateFieldActions(rendered: RenderedUnit): void {
		const unit = rendered.unit, resolution = unit.resolution;
		const signature = JSON.stringify([unit.item, unit.heading, resolution?.persistent, resolution?.certainty, resolution?.reason, resolution?.provenance, this.session.document?.revision]);
		if (rendered.actionsSignature === signature) return;
		rendered.actions?.remove(); rendered.actions = this.drawFieldActions(rendered.host, unit); rendered.actionsSignature = signature;
	}
	private drawFieldActions(host: HTMLElement, unit: HistoryComposedUnit): HTMLElement | null {
		if (!unit.item || unit.resolution?.persistent) return null;
		const resolution = unit.resolution;
		const source = resolution?.value && resolution.provenance.length === 1 ? resolution.provenance[0] : null;
		const saved = source?.source === 'frozen' ? this.session.document!.states.find(state => state.id === source.stateId && state.id !== this.session.document!.livePhase.stateId) : null;
		const parent = unit.item.kind === 'property' ? host.createSpan('saga-history-heading-actions saga-history-property-actions') : (host.querySelector('h1, h2, h3, h4, h5, h6') ?? host).createSpan('saga-history-heading-actions');
		const edit = this.icon(parent, 'pencil', `${source?.source === 'live' ? 'Edit current' : 'Edit historical'} ${unit.heading.replace(/^#+\s*|\r?\n[=-]+$/gu, '').trim()}${source?.source === 'live' ? ' in note' : ''}`, () => this.navigate(() => { if (source?.source === 'live') this.close(); else if (saved) this.editValue(saved, unit.item!, undefined, edit); }));
		edit.addClass('saga-history-edit'); edit.setAttribute('data-history-edit', unit.item.id); edit.setAttribute('aria-haspopup', 'dialog'); edit.setAttribute('aria-expanded', 'false');
		edit.disabled = !saved && source?.source !== 'live';
		if (edit.disabled) edit.title = 'Select a saved state to edit this value.';
		if (resolution && resolution.certainty !== 'confirmed') {
			const warning = parent.createSpan({ cls: 'saga-history-certainty', attr: { role: 'img', 'aria-label': resolution.reason, title: resolution.reason } }); setIcon(warning, 'circle-alert');
		}
		return parent;
	}

	private chooseAnchor(selected: (choice: HistoryAnchorChoice) => void | Promise<void>, includeChapters = true): void {
		requireHistory(!this.session.stale, 'Refresh before choosing an anchor.');
		const chooser = new HistoryAnchorChooser(this.session, choice => { if (choice) void Promise.resolve().then(async () => {
			if (this.busy) return; this.busy = true;
			try { await selected(choice); } finally { this.busy = false; if (this.session.stale && !this.editor) this.scheduleRefresh(); }
		}).catch(this.error); }, includeChapters);
		const close = chooser.onClose.bind(chooser); chooser.onClose = () => { this.openModals.delete(chooser); close(); if (this.session.stale && !this.editor) this.scheduleRefresh(); }; this.openModals.add(chooser); chooser.open();
	}
	private async saveState(): Promise<void> {
		if (!this.stateDraft) { await this.session.refresh(false); this.stateDraft = await this.session.prepare({ kind: 'save-state' }); }
		const draft = this.stateDraft, result = await draft.commit(); requireHistory(result && draft.proposal?.stateId, 'The state was not saved.'); this.stateDraft = null;
		this.recordId = result?.document.states.find(state => state.id === draft.proposal?.stateId)?.id ?? null;
		this.action.empty(); await this.refresh(); this.status.setText('State saved.'); this.showStates(false); new Notice('State saved.');
	}
	private showStates(open = this.statesPanel.hidden): void {
		this.statesPanel.hidden = !open; this.statesTrigger.setAttribute('aria-expanded', String(open));
		if (!open) return;
		this.showRepair(false);
		const parent = this.statesPanel; parent.empty(); parent.createEl('h3', { text: 'Saved states' });
		const records = this.session.document?.states ?? [];
		const states = [...records.filter(state => state.kind !== 'baseline').reverse(), ...records.filter(state => state.kind === 'baseline')];
		if (!states.length) parent.createEl('p', { text: 'No states saved yet.' });
		for (const state of states) {
			const row = parent.createDiv('saga-history-record saga-history-state-row');
			const view = this.choice(row, historyStateLabel(state, this.session), () => this.navigate(() => this.selectState(state)));
			view.setAttribute('aria-current', String(this.recordId === state.id));
			if (state.kind !== 'baseline') {
				this.icon(row, state.anchor.kind === 'unanchored' ? 'calendar-plus' : 'calendar-check', state.anchor.kind === 'unanchored' ? 'Assign event, scene or chapter' : 'Change assignment', () => this.navigate(() => this.assignState(state)));
				this.icon(row, 'trash-2', `Delete ${historyStateLabel(state, this.session)}`, () => this.navigate(() => this.confirmDeleteState(state)));
			} else {
				const reset = this.button(row, 'Reset', () => this.navigate(() => this.confirmResetInitial(state)));
				reset.addClass('saga-history-state-reset');
				reset.setAttribute('aria-label', 'Reset initial state'); reset.title = 'Reset initial state to current note data';
			}

		}
	}
	private selectState(state: HistoryState): void {
		const position = historyStateNavigation(state, this.session.chronology, this.mode);
		this.recordId = state.id;
		if (position) { this.mode = position.mode; this.navigationKey = position.stop.key; this.cursor = position.stop.cursor; this.fillNavigation(); }
		this.showStates(false); this.showRepair(false); this.paint();
		this.status.setText(position ? '' : 'This state has no position on the timeline. Showing its saved content.');
	}
	private async assignState(state: HistoryState): Promise<void> {
		await this.session.refresh(true);
		const expected = this.session.document?.states.find(saved => saved.id === state.id);
		requireHistory(expected && JSON.stringify(expected) === JSON.stringify(state), 'This state changed. Open States to review it.');
		this.chooseAnchor(async choice => {
			if (choice.kind === 'unanchored') return;
			const anchor = await this.session.anchor(choice, choice.kind === 'event' ? 'after' : 'before', true);
			const draft = await this.session.prepare({ kind: 'reassign', stateId: state.id, expectedAnchor: state.anchor, anchor });
			await draft.commit(); this.recordId = state.id; await this.refresh(); if (!this.statesPanel.hidden) this.showStates(true); this.status.setText("Assignment saved. The state's values are unchanged.");
		});
	}
	private confirmResetInitial(state: HistoryState): void {
		const document = this.session.document!;
		const revision = document.revision;
		this.showStates(false);
		let draft: HistoryOperationDraft | null = null;
		class ResetInitialModal extends Modal {
			constructor(private ownerSurface: LoreHistorySurface) { super(ownerSurface.plugin.app); }
			onOpen(): void {
				this.setTitle('Reset initial state?');
				this.contentEl.createEl('p', { text: 'Replace the initial state with the current lore note’s historical values?' });
				if (document.states.some(saved => saved.kind !== 'baseline')) this.contentEl.createEl('p', { text: 'There are newer saved states. Resetting changes the starting point of this history. The newer states will be kept.' });
				const status = this.contentEl.createDiv({ attr: { role: 'alert' } });
				historyButton(this.contentEl, 'Cancel', () => this.close(), this.ownerSurface.error);
				const reset = historyButton(this.contentEl, 'Reset initial state', async () => {
					if (!draft) { await this.ownerSurface.session.refresh(false); draft = await this.ownerSurface.session.prepare({ kind: 'reset-initial', expectedState: state, expectedRevision: revision }); }
					await draft.commit(); await this.ownerSurface.refresh(); this.close(); new Notice('Initial state reset.');
				}, error => status.setText(historyError(error))); reset.addClass('mod-warning');
			}
			onClose(): void { this.ownerSurface.openModals.delete(this); }
		}
		const modal = new ResetInitialModal(this); this.openModals.add(modal); modal.open();
	}
	private confirmDeleteState(state: HistoryState): void {
		const document = this.session.document!, revision = document.revision, source = this.session.source;
		const current = state.id === historyActiveState(document)?.id;
		this.showStates(false);
		let draft: HistoryOperationDraft | null = null;
		class DeleteStateModal extends Modal {
			constructor(private ownerSurface: LoreHistorySurface) { super(ownerSurface.plugin.app); }
			onOpen(): void {
				this.setTitle(current ? 'Delete current state?' : 'Delete saved state?');
				this.contentEl.createEl('p', { text: `Delete ${historyStateLabel(state, this.ownerSurface.session)} from History?` });
				this.contentEl.createEl('p', { text: current ? `The lore note’s Historical fields will revert to ${historyStateLabel(historyStateAfterDeletion(document, state.id), this.ownerSurface.session)}. Persistent content will be kept.` : 'The current note and other states stay unchanged.' });
				this.contentEl.createEl('p', { text: 'To change values instead, select the state and use the edit buttons. Current values are edited in the note.' });
				const status = this.contentEl.createDiv({ attr: { role: 'alert' } });
				historyButton(this.contentEl, 'Cancel', () => this.close(), this.ownerSurface.error);
				const remove = historyButton(this.contentEl, 'Delete state', async () => {
					if (!draft) { await this.ownerSurface.session.refresh(false); draft = await this.ownerSurface.session.prepare({ kind: 'delete-state', expectedState: state, expectedRevision: revision, expectedSource: source }); }
					await draft.commit(); if (this.ownerSurface.recordId === state.id) this.ownerSurface.recordId = null;
					await this.ownerSurface.refresh(); this.close(); new Notice('State deleted.');
				}, error => status.setText(historyError(error))); remove.addClass('mod-warning');
			}
			onClose(): void { this.ownerSurface.openModals.delete(this); }
		}
		const modal = new DeleteStateModal(this); this.openModals.add(modal); modal.open();
	}
	private editValue(state: HistoryState, item: HistoryItem, restored?: HistorySurfaceDraft, trigger?: HTMLElement): void {
		requireHistory(!this.session.stale && state.id !== this.session.document!.livePhase.stateId && state.id !== historyActiveState(this.session.document!)?.id, 'Edit the current state in the ordinary note.');
		const cell = this.session.document!.values.find(cell => cell.id === state.values[item.id])!;
		const draft = restored ?? this.drafts.create(this.session.owner, this.session.path, this.session.source, this.session.document!.revision, this.session.document!.historyId, 'value');
		const payload: ValuePayload = restored ? JSON.parse(restored.payload) as ValuePayload : { stateId: state.id, itemId: item.id, expectedValueId: cell.id, value: historyValueDraft(cell.value) };
		validateHistoryValueDraft(payload.value);
		requireHistory(payload.stateId === state.id && payload.itemId === item.id && (!restored || sameHistoryOwner(restored.owner, this.session.owner)), 'Retained editor draft belongs to another target/owner.');
		this.dismissEditor(); this.showStates(false);
		const host = this.host.root.createDiv({ cls: 'saga-history-editor', attr: { role: 'dialog', 'aria-label': `Edit ${item.kind === 'section' ? item.lastHeading : item.storedKey}`, popover: 'manual' } });
		this.editor = { draft, payload, item, host, dirty: !!restored, trigger: trigger ?? null }; trigger?.setAttribute('aria-expanded', 'true');
		host.id = `saga-history-edit-${draft.id}`; trigger?.setAttribute('aria-controls', host.id);
		host.createEl('h3', { text: `Edit ${item.kind === 'section' ? item.lastHeading.replace(/\r?\n/gu, ' ') : item.storedKey}` }); host.createEl('p', { cls: 'saga-history-preview-text', text: historyStateLabel(state, this.session) });
		host.createDiv({ cls: 'saga-history-editor-status', attr: { role: 'alert', 'data-history-editor-status': '' } });
		historyValueControl(host, item, payload.value, () => { if (this.editor) this.editor.dirty = true; void this.persistEditor().catch(this.error); }, false);
		this.button(host, 'Save historical value', () => this.saveEditor()); this.button(host, 'Discard draft', () => this.discardEditor());
		host.showPopover?.(); this.positionEditor(); host.querySelector<HTMLElement>('textarea, input, select')?.focus();
		if (restored) this.status.setText('Retained draft restored. Review its addressed record before saving.');
	}
	private persistEditor(): Promise<void> {
		const write = ++this.draftWrite;
		const editor = this.editor; requireHistory(editor, 'No historical editor.'); editor.draft.payload = JSON.stringify(editor.payload);
		this.status.setText('Saving recovery draft…');
		return this.drafts.write(this.session.owner, editor.draft).then(() => { if (!this.closed && this.editor === editor && write === this.draftWrite) this.status.setText(this.session.stale ? 'Draft retained. Saving will check the changed target.' : 'Draft retained. Save changes only this addressed historical value.'); });
	}
	private dismissEditor(): void {
		const editor = this.editor; if (!editor) return;
		this.editor = null; editor.host.remove(); this.dirtyNavigation.empty(); this.host.root.appendChild(this.dirtyNavigation);
		editor.trigger?.setAttribute('aria-expanded', 'false');
		editor.trigger?.removeAttribute('aria-controls'); if (editor.trigger) this.focusItem = editor.item.id;
		if (editor.trigger && this.host.root.contains(editor.trigger)) editor.trigger.focus();
		if (this.session.stale) this.scheduleRefresh(); else this.paint();
	}
	private positionEditor(): void {
		const editor = this.editor; if (!editor || !this.visible()) return;
		const view = editor.host.ownerDocument.defaultView, width = view?.innerWidth ?? 1000, height = view?.innerHeight ?? 800;
		const anchor = (editor.trigger ?? this.statesTrigger).getBoundingClientRect();
		const box = editor.host.getBoundingClientRect(), below = anchor.top + anchor.height + 4;
		editor.host.setCssProps({ left: `${Math.max(8, Math.min(anchor.left, width - box.width - 8))}px`, top: `${below + box.height < height - 8 ? below : Math.max(8, anchor.top - box.height - 4)}px` });
	}
	private async saveEditor(): Promise<void> {
		const editor = this.editor; requireHistory(editor, 'The draft is retained.');
		let warning: string | null;
		try { warning = await commitHistoryValueDraft(this.session, this.drafts, editor.draft, editor.item, editor.payload); }
		catch (error) { if (this.session.document?.states.find(state => state.id === editor.payload.stateId)?.values[editor.item.id] !== editor.payload.expectedValueId) this.drawDraftRebase(); throw error; }

		this.dismissEditor(); await this.refresh();
		if (warning && !this.closed) this.status.setText(warning);
	}
	private async discardEditor(): Promise<void> { if (this.editor) await this.drafts.remove(this.session.owner, this.editor.draft); this.dismissEditor(); this.paint(); }
	private drawDraftRebase(): void {
		const editor = this.editor, document = this.session.document; if (!editor || !document) return;
		editor.host.querySelector('[data-history-rebase]')?.remove();
		const state = document.states.find(state => state.id === editor.payload.stateId), item = document.items.find(item => item.id === editor.payload.itemId);
		if (!state || !item || state.id === document.livePhase.stateId || document.historyId !== editor.draft.historyId) { editor.host.createEl('p', { text: 'Original target is unavailable. Draft remains recovery material and cannot be redirected.' }); return; }
		const review = editor.host.createDiv({ attr: { 'data-history-rebase': '' } }); review.createEl('p', { text: `Saved value now: ${historyValueLabel(document.values.find(cell => cell.id === state.values[item.id])!.value)}. Your draft remains in the editor. Review before replacing this saved value.` });
		this.button(review, 'Use this refreshed record as save target', async () => { requireHistory(!this.session.stale && this.session.current() && this.session.document === document, 'Refresh changed inputs first.'); editor.payload.expectedValueId = state.values[item.id]!; editor.draft.path = this.session.path; editor.draft.source = this.session.source; editor.draft.revision = document.revision; editor.dirty = true; await this.persistEditor(); review.remove(); });
	}
	private async drawRetainedDrafts(): Promise<void> {
		const drafts = (await this.drafts.list(this.session.owner, this.session.path, this.session.document?.historyId)).filter(draft => draft.editor === 'value' && draft.id !== this.editor?.draft.id);
		if (this.closed || !drafts.length) return;
		const group = this.repair.createEl('details'); group.createEl('summary', { text: `Retained historical drafts (${drafts.length})` });
		for (const draft of drafts) {
			const payload = JSON.parse(draft.payload) as ValuePayload, doc = this.session.document;
			const state = doc?.states.find(state => state.id === payload.stateId), item = doc?.items.find(item => item.id === payload.itemId);
			const row = group.createEl('details'); row.createEl('summary', { text: `${item?.kind === 'section' ? item.lastHeading : item?.kind === 'property' ? item.storedKey : 'Retained value'} · revision ${draft.revision}` });
			row.createEl('pre', { text: payload.value ? payload.value.presence === 'present' ? [payload.value.text, ...payload.value.entries, String(payload.value.checked)].join('\n') : payload.value.presence : draft.payload, attr: { tabindex: '0' } });
			if (state && item && sameHistoryOwner(draft.owner, this.session.owner) && state.id !== doc!.livePhase.stateId && doc!.historyId === draft.historyId) this.choice(row, 'Resume draft', () => this.navigate(() => { this.showRepair(false); this.editValue(state, item, draft); this.drawDraftRebase(); }));
			else row.createEl('p', { text: 'The original target or owner is unavailable. This recovery copy cannot write to another record.' });
			this.choice(row, 'Discard retained draft', async () => { await this.drafts.remove(this.session.owner, draft); row.remove(); });
		}
	}
	private showRepair(open = this.repair.hidden): void {
		this.repair.hidden = !open; this.repairTrigger.setAttribute('aria-expanded', String(open));
		if (!open) return;
		this.showStates(false);
		if (!this.repairPopulated) { this.repairPopulated = true; this.populateRecords(this.repair); }
	}
	private drawRepair(): void {
		this.repair.empty(); this.repairPopulated = false; const group = this.repair; group.createEl('h3', { text: 'Repair history' });
		this.repairTrigger.toggleClass('is-active', !!this.session.pending.length || !!this.session.retained.length);
		for (const retained of this.session.retained) {
			group.createEl('p', { text: `Retained archive: ${retained.path}. Last known note: ${retained.lorePath}. Status: ${retained.status}. A missing note association never authorizes a new archive.` });
			this.choice(group, 'Reconnect this retained history', async () => { await this.plugin.loreHistory.reconnect(this.session.owner, retained.historyId, this.session.file, this.session.source, this.session.current); await this.refresh(); });
		}
		for (const entry of this.session.pending) {
			const block = group.createEl('fieldset'); block.createEl('legend', { text: `${entry.record.action} · ${entry.record.status}` });
			if ('participants' in entry.record) for (const participant of entry.record.participants) block.createEl('p', { text: `${participant.path} · ${participant.outcome}` });
			const bytes = block.createEl('details'); bytes.createEl('summary', { text: 'Exact retained before/after material' }); bytes.createEl('pre', { text: entry.content, attr: { tabindex: '0' } });
			block.createEl('p', { text: 'Complete applies only unchanged planned participants. Roll back reverses only exact operation-owned changes. Conflicts keep this journal for repair; no retry creates another state.' });
			for (const choice of ['complete', 'rollback'] as const) this.choice(block, choice === 'complete' ? 'Complete this operation' : 'Roll back this operation', async () => { await this.session.recover(entry, choice); this.stateDraft = null; await this.refresh(); });
		}
		if (!this.repair.hidden) this.showRepair(true);
	}
	private populateRecords(group: HTMLElement): void {
		const doc = this.session.document; if (!doc) return;
		group.createEl('p', { text: 'Retained fields and original recovery material. Assignment never changes saved values.' });
		const records = group.createEl('details'); records.createEl('summary', { text: 'Inspect retained states' });
		let loaded = false; records.addEventListener('toggle', () => { if (records.open && !loaded) { loaded = true; this.populateSavedRecords(records); } });
		const captures = group.createEl('details'); captures.createEl('summary', { text: `Complete recovery captures (${doc.recoveryCaptures.length})` });
		for (const capture of doc.recoveryCaptures) { const details = captures.createEl('details'); details.createEl('summary', { text: `${capture.purpose} · ${capture.capturedAt} · ${capture.sourcePath}` }); let populated = false; details.addEventListener('toggle', () => { if (details.open && !populated) { populated = true; details.createEl('pre', { text: capture.exactFullMarkdown, attr: { tabindex: '0' } }); } }); }
		const sections = parseHistorySections(this.session.source, doc.items);
		for (const issue of sections.issues) group.createEl('p', { cls: 'saga-history-warning', text: `${issue.reason} · ${issue.markerId ?? 'section structure'} · Repair native structure or explicitly reattach a retained section.` });
		for (const item of doc.items) {
			if (item.kind === 'section' && sections.sections.some(section => section.markerId === item.markerId)) continue;
			const block = group.createEl('details'); block.createEl('summary', { text: `Rebind ${item.kind === 'section' ? item.lastHeading : item.storedKey}` });
			block.createEl('p', { text: 'Choose the exact current field that represents this retained identity. All saved values stay unchanged. No title matching, value conversion or automatic reinsertion is performed.' });
			const options = item.kind === 'section' ? sections.sections.filter(section => !section.markerId).map(section => ({ label: `Line ${this.session.source.slice(0, section.headingFrom).split('\n').length} · ${section.heading.replace(/\r?\n/gu, ' ')}`, value: { kind: 'repair-item' as const, itemId: item.id, section: { headingFrom: section.headingFrom, expectedHeading: section.heading } } }))
				: historyPropertyInventory(this.session.source, this.session.catalog(), this.session.registry).filter(property => property.eligible && property.type === item.valueType && property.eligibilityKind === item.eligibilityKind).map(property => ({ label: property.key, value: { kind: 'repair-item' as const, itemId: item.id, propertyKey: property.key } }));
			if (options.length) { const selected = historySelect<HistoryOperation | null>(block, 'Current field', [{ label: 'Choose a field…', value: null }, ...options]); this.choice(block, 'Apply explicit rebind', async () => { const operation = selected.value(); requireHistory(operation, 'Select the current field explicitly.'); const draft = await this.session.prepare(operation); await draft.commit(); await this.refresh(); }); }
		}
	}
	private populateSavedRecords(group: HTMLElement): void {
		const doc = this.session.document; if (!doc) return;
		for (const state of doc.states) {
			const row = group.createDiv('saga-history-record'); row.createDiv({ text: historyStateLabel(state, this.session) });
			this.choice(row, 'Read saved record', () => this.navigate(() => this.selectState(state)));
			if (state.kind !== 'baseline') this.icon(row, 'calendar-plus', 'Change assignment', () => this.navigate(() => this.assignState(state)));
			if (state.id !== doc.livePhase.stateId && state.id !== historyActiveState(doc)?.id) {
				const values = row.createEl('details'); values.createEl('summary', { text: 'Retained fields (including disabled)' });
				let populated = false; values.addEventListener('toggle', () => { if (!values.open || populated) return; populated = true; for (const item of doc.items) { values.createEl('p', { text: `${item.kind === 'section' ? item.lastHeading.replace(/\r?\n/gu, ' ') : item.storedKey}${item.enabled ? '' : ' · disabled'}: ${state.persistentItems?.includes(item.id) ? 'Persistent at this state' : historyValueLabel(doc.values.find(cell => cell.id === state.values[item.id])!.value)}` }); if (!state.persistentItems?.includes(item.id)) this.choice(values, `Edit ${item.kind === 'section' ? item.lastHeading.replace(/\r?\n/gu, ' ') : item.storedKey}`, () => this.navigate(() => this.editValue(state, item))); } });
			}
		}
	}

	requestClose(): void | Promise<void> { return this.navigate(() => this.close()); }
	runAfterDraft(action: () => Promise<void>): void | Promise<void> { return this.navigate(action); }
	close(focus = true): void { if (this.closed) return; this.closed = true; this.host.close(focus); this.unload(); this.finished(); }
}
