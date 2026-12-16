import { setIcon, TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { isDomInstance } from '../../shared/dom-instance';
import { bindSearchDropdown, type SearchDropdownBinding } from '../../shared/search-dropdown';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import { calendarChoiceButton, calendarExclusionBadge, showCalendarChoiceMenu } from '../../timeline/calendar/calendar-choice-control';
import { acquireHistoryChronology, historyChronologyPath, positionHistoryAnchor, type HistoryChronology, type HistoryCursor } from '../history/lore-history-chronology';
import { historyNavigationStops, type HistoryEventFocus, type HistoryNavigationStop } from '../history/lore-history-navigation';
import { relationshipHistoryAnchor } from './relationship-history';
import type { RelationshipChange, RelationshipOwner } from './relationship-model';

/**
 * The Relationships workspace's point in time (docs/lore-relationships.md#exploring-through-time): what point is shown,
 * Lore History's chronology acquired on demand for it, the anchored point dialog, and where a change is placed.
 * Latest needs no chronology. Cursor steps reuse the acquired chronology: no I/O.
 */
export type WorkspacePoint = { kind: 'latest' }
	| { kind: 'at'; mode: TimelineMode; cursor: HistoryCursor; label: string };
export const LATEST: WorkspacePoint = { kind: 'latest' };

/** A saved point, as the leaf state holds it; anything else reads as Latest. */
export function parseWorkspacePoint(value: unknown): WorkspacePoint {
	if (!value || typeof value !== 'object') return LATEST;
	const point = value as { mode?: unknown; cursor?: unknown; label?: unknown };
	const cursor = point.cursor as { kind?: unknown } | null | undefined;
	const kinds = ['numeric', 'boundary', 'world-stop', 'scene-stop', 'event', 'scene'];
	if ((point.mode !== 'world' && point.mode !== 'manuscript') || !cursor || typeof cursor !== 'object' || !kinds.includes(String(cursor.kind)) || typeof point.label !== 'string') return LATEST;
	return { kind: 'at', mode: point.mode, cursor: cursor as HistoryCursor, label: point.label };
}

/**
 * Lore History's chronology for the workspace's owner, acquired through History's authoritative reader only when a point
 * is chosen, once per version. A chronology path or display-calendar change invalidates it; a monotonic version guards
 * every await, so an acquisition overtaken by a change never answers.
 */
export class RelationshipChronology {
	private version = 0;
	private state: { version: number; owner: string; task: Promise<HistoryChronology> } | null = null;
	/** The last acquired chronology, for synchronous cursor steps. `stale` while a newer version is not yet acquired:
	 * the last one keeps the presentation steady until it is replaced; it never authorizes anything. */
	value: HistoryChronology | null = null;
	stale = false;
	error = '';
	constructor(private plugin: SagaPlugin) {}
	get revision() { return this.version; }
	invalidate() { this.version++; this.state = null; this.stale = !!this.value; this.error = ''; }
	/** Forgets everything: another owner, or the view closed. */
	reset() { this.version++; this.state = null; this.value = null; this.stale = false; this.error = ''; }
	/** Whether a vault path is one of the owner's chronology sources (member manuscripts and Timeline folders). */
	concerns(owner: RelationshipOwner, path: string) { return historyChronologyPath(this.plugin, owner, path); }
	acquire(owner: RelationshipOwner): Promise<HistoryChronology> {
		const key = owner.kind + ':' + owner.id, version = this.version;
		if (!this.state || this.state.version !== version || this.state.owner !== key) {
			const { app } = this.plugin;
			const task = acquireHistoryChronology(app, this.plugin, owner, async path => {
				const file = app.vault.getAbstractFileByPath(path);
				if (!(file instanceof TFile)) throw new Error('Chronology file disappeared.');
				return (await this.plugin.loreLinker.documents.snapshot(file)).content;
			}, () => this.version === version, this.plugin.chronologyCalendar(owner));
			this.state = { version, owner: key, task };
			task.then(chronology => { if (this.version === version) { this.value = chronology; this.stale = false; this.error = ''; } },
				error => { if (this.version === version) { this.error = error instanceof Error ? error.message : String(error); if (this.state?.task === task) this.state = null; } });
		}
		return this.state.task;
	}
}

/** The stops a point steps through on its axis, and where the point is among them (-1 when between or unknown). */
export function pointStops(chronology: HistoryChronology | null, point: WorkspacePoint): { stops: HistoryNavigationStop[]; index: number } {
	if (point.kind === 'latest' || !chronology) return { stops: [], index: -1 };
	const stops = historyNavigationStops(chronology, point.mode), cursor = point.cursor;
	if (cursor.kind === 'event' && point.mode === 'world')
		return { stops, index: stops.findIndex(stop => stop.events.some(item => item.event.path === cursor.path && item.event.project?.id === cursor.projectId)) };
	if (cursor.kind === 'event') {
		// An Event in Manuscript order sits at its Scene's stop when it has one.
		const item = chronology.events.find(entry => entry.event.path === cursor.path && entry.event.project?.id === cursor.projectId);
		const project = chronology.projects.find(entry => entry.id === cursor.projectId);
		const scene = item?.manuscript && project ? project.manuscript.scenes[item.manuscript.start - project.offset] : undefined;
		return { stops, index: scene ? stops.findIndex(stop => stop.key === `${cursor.projectId}:${scene}`) : -1 };
	}
	if (cursor.kind === 'scene' || cursor.kind === 'scene-stop') return { stops, index: stops.findIndex(stop => stop.key === `${cursor.projectId}:${cursor.path}`) };
	return { stops, index: cursor.kind === 'world-stop' ? stops.findIndex(stop => stop.key === cursor.key) : -1 };
}
export function stopPoint(mode: TimelineMode, stop: HistoryNavigationStop): WorkspacePoint {
	return { kind: 'at', mode, cursor: stop.cursor, label: stop.label };
}
/** The Event a point names, when it is exactly one Event, with its ID for History (`HistoryEventFocus`), or why not. */
export function pointEvent(chronology: HistoryChronology | null, point: WorkspacePoint): { path: string; title: string; focus: HistoryEventFocus | null } | null {
	if (point.kind === 'latest' || !chronology) return null;
	const cursor = point.cursor;
	const events = cursor.kind === 'event' ? chronology.events.filter(item => item.event.path === cursor.path && item.event.project?.id === cursor.projectId)
		: cursor.kind === 'world-stop' ? pointStops(chronology, point).stops.find(stop => stop.key === cursor.key)?.events ?? [] : [];
	if (events.length !== 1) return null;
	const item = events[0]!, projectId = item.event.project?.id ?? '';
	const project = chronology.projects.find(entry => entry.id === projectId);
	const eventId = project ? [...project.eventIds].find(([, path]) => path === item.event.path)?.[0] ?? null : null;
	return { path: item.event.path, title: item.event.title, focus: eventId ? { projectId, eventId } : null };
}
/** Where a change is placed on an axis, or why it is not. */
export function changePlacement(change: RelationshipChange, chronology: HistoryChronology, mode: TimelineMode): { placed: boolean; repair: boolean; reason: string } {
	const positioned = positionHistoryAnchor(relationshipHistoryAnchor(change.anchor), chronology, mode);
	return { placed: !!positioned.boundary, repair: positioned.repair, reason: positioned.reason };
}
/** The point at a change: just after its Event (World time when dated, else its Scene in Manuscript order), or the start of its Scene. */
export function changePoint(change: RelationshipChange, chronology: HistoryChronology, preferred: TimelineMode): WorkspacePoint | null {
	const anchor = change.anchor, project = chronology.projects.find(entry => entry.id === anchor.projectId);
	if (!project) return null;
	if (anchor.kind === 'scene') {
		const path = project.sceneIds.get(anchor.sceneId);
		const stop = path ? historyNavigationStops(chronology, 'manuscript').find(entry => entry.key === `${project.id}:${path}`) : undefined;
		return stop ? stopPoint('manuscript', stop) : null;
	}
	const path = project.eventIds.get(anchor.eventId), item = chronology.events.find(entry => entry.event.path === path && entry.event.project?.id === project.id);
	if (!item || !path) return null;
	const mode: TimelineMode | null = preferred === 'manuscript' && item.manuscript ? 'manuscript' : item.world ? 'world' : item.manuscript ? 'manuscript' : null;
	return mode ? { kind: 'at', mode, cursor: { kind: 'event', projectId: project.id, path, side: 'after' }, label: 'After ' + item.event.title } : null;
}

export interface PointDialogOptions {
	plugin: SagaPlugin; anchor: HTMLElement; host: HTMLElement; owner: RelationshipOwner;
	point: () => WorkspacePoint; chronology: RelationshipChronology;
	choose: (point: WorkspacePoint) => void; close: (focus: boolean) => void;
}
/**
 * **Point in time**: the narrative lens dialog's frame, anchored under its toolbar button in the top layer, so the workspace
 * never moves. Latest, World time or Manuscript order (with the display calendar choice where alternatives exist), the
 * shared stops with Previous/Next and a slider, and an Event chooser. Choices apply at once; the chronology is acquired
 * when an axis is chosen, and a refusal says why while Latest keeps working. Returns its disposer.
 */
export function openRelationshipPointDialog(options: PointDialogOptions): () => void {
	const { anchor, host, chronology, plugin, owner } = options, doc = anchor.ownerDocument, view = doc.defaultView ?? window;
	const panel = host.createDiv({ cls: 'saga-lens-dialog saga-relationship-filter-dialog saga-relationship-point-dialog', attr: { popover: 'manual', role: 'dialog', 'aria-label': 'Point in time', tabindex: '-1' } });
	const icon = (parent: HTMLElement, name: string, cls: string) => setIcon(parent.createSpan({ cls, attr: { 'aria-hidden': 'true' } }), name);
	const head = panel.createDiv('saga-lens-head');
	icon(head, 'clock', 'saga-lens-head-icon');
	const text = head.createDiv('saga-lens-head-text');
	text.createDiv({ cls: 'saga-lens-title', text: 'Point in time' });
	text.createDiv({ cls: 'saga-lens-description', text: 'Show the relationships as they were at a point in World time or Manuscript order. Latest shows them as they are now.' });
	const closeButton = head.createEl('button', { cls: 'clickable-icon saga-lens-close', attr: { type: 'button', 'aria-label': 'Close', title: 'Close' } });
	setIcon(closeButton, 'x'); closeButton.addEventListener('click', () => options.close(true));
	const body = panel.createDiv('saga-relationship-filter-body');
	const footer = panel.createDiv('saga-lens-footer');
	const status = footer.createSpan({ cls: 'saga-lens-count', attr: { role: 'status' } });
	const done = footer.createEl('button', { cls: 'mod-cta saga-lens-apply', text: 'Done', attr: { type: 'button' } });
	done.addEventListener('click', () => options.close(true));
	let mode: TimelineMode | 'latest' = options.point().kind === 'latest' ? 'latest' : (options.point() as Extract<WorkspacePoint, { kind: 'at' }>).mode;
	let binding: SearchDropdownBinding | null = null, alive = true;
	const render = () => {
		binding?.dispose(); binding = null; body.empty(); status.empty();
		const card = body.createDiv('saga-lens-section');
		const sectionHead = card.createDiv('saga-lens-section-head');
		const heading = sectionHead.createSpan('saga-lens-section-title'); icon(heading, 'clock', 'saga-lens-section-icon'); heading.createSpan({ text: 'Show' });
		const segmented = sectionHead.createDiv({ cls: 'saga-lens-segmented', attr: { role: 'group', 'aria-label': 'Point in time' } });
		const value = chronology.value;
		for (const [key, label] of [['latest', 'Latest'], ['world', 'World time'], ['manuscript', 'Manuscript order']] as const) {
			const button = segmented.createEl('button', { text: label, attr: { type: 'button' } });
			button.toggleClass('is-active', mode === key); button.setAttribute('aria-pressed', String(mode === key));
			button.addEventListener('click', () => {
				mode = key;
				if (key === 'latest') { options.choose(LATEST); render(); return; }
				const point = options.point();
				// A new axis starts at its last stop, as History does; the same axis keeps its point.
				if (point.kind === 'latest' || point.mode !== key) void chronology.acquire(owner).then(source => {
					const stops = historyNavigationStops(source, key);
					if (alive && stops.length) options.choose(stopPoint(key, stops.at(-1)!));
				}).catch(() => {}).finally(() => { if (alive) render(); });
				render();
			});
			if (key === 'world') {
				const arrow = calendarChoiceButton(button, value?.calendar);
				if (arrow && value?.calendar) arrow.addEventListener('click', event => { event.stopPropagation(); showCalendarChoiceMenu(event, value.calendar!, choice => plugin.timelineCalendarChoices.set(owner, choice)); });
			}
		}
		if (mode === 'latest') { status.setText('Relationships as they are now.'); return; }
		if (!value) {
			if (chronology.error) { card.createDiv({ cls: 'saga-relationships-hint is-warning', text: 'The timeline cannot be read: ' + chronology.error + ' Latest keeps working.' }); return; }
			card.createDiv({ cls: 'saga-relationships-hint', text: 'Reading the timeline…' });
			void chronology.acquire(owner).then(() => { if (alive) render(); }, () => { if (alive) render(); });
			return;
		}
		if (mode === 'world') calendarExclusionBadge(card, value.calendar, 'saga-maps-badge');
		const point = options.point(), stops = historyNavigationStops(value, mode);
		let index = point.kind === 'at' && point.mode === mode ? pointStops(value, point).index : -1;
		const scrub = card.createDiv('saga-relationship-point-scrub');
		const previous = scrub.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': mode === 'world' ? 'Previous date/time' : 'Previous scene', title: mode === 'world' ? 'Previous date/time' : 'Previous scene' } });
		setIcon(previous, 'chevron-left');
		const range = scrub.createEl('input', { type: 'range', attr: { min: '0', max: String(Math.max(0, stops.length - 1)), step: '1', 'aria-label': 'Point in time' } });
		range.disabled = stops.length < 2;
		const next = scrub.createEl('button', { cls: 'clickable-icon', attr: { type: 'button', 'aria-label': mode === 'world' ? 'Next date/time' : 'Next scene', title: mode === 'world' ? 'Next date/time' : 'Next scene' } });
		setIcon(next, 'chevron-right');
		const label = card.createEl('output', { cls: 'saga-relationship-point-label' });
		// The workspace follows the slider as it moves, as History, Maps and the Timeline do; the controls update in place,
		// so a drag is never interrupted by a rebuild.
		const sync = () => {
			const current = options.point(), text = current.kind === 'at' ? current.label : 'No point chosen';
			range.value = String(Math.max(0, index)); range.setAttribute('aria-valuetext', text);
			previous.disabled = index <= 0; next.disabled = index >= stops.length - 1; label.setText(text);
		};
		const step = (target: number) => {
			const stop = stops[target];
			if (!stop || target === index) return;
			index = target; options.choose(stopPoint(mode as TimelineMode, stop)); sync();
		};
		previous.addEventListener('click', () => step(index - 1));
		next.addEventListener('click', () => step(index + 1));
		range.addEventListener('input', () => step(Number(range.value)));
		sync();
		// An Event chooser: just after the chosen Event.
		const find = card.createDiv('saga-relationship-point-find');
		const input = find.createEl('input', { type: 'search', attr: { placeholder: 'Choose an Event', 'aria-label': 'Choose an Event', autocomplete: 'off' } });
		const events = value.events.filter(item => mode === 'world' ? item.world : item.manuscript)
			.map(item => ({ title: item.event.title, path: item.event.path, detail: [item.event.dateText, item.event.project?.name].filter(Boolean).join(' · '), projectId: item.event.project?.id ?? '' }));
		binding = bindSearchDropdown(find, input, 'relationships-point-event', () => events, candidate => {
			input.value = '';
			options.choose({ kind: 'at', mode: mode as TimelineMode, cursor: { kind: 'event', projectId: candidate.projectId, path: candidate.path, side: 'after' }, label: 'After ' + candidate.title });
			render();
		}, undefined, true, false);
		status.setText(stops.length ? `${stops.length} ${mode === 'world' ? 'dates' : 'scenes'} to step through` : mode === 'world' ? 'No dated Events in this chronology.' : 'No manuscript Scenes in this chronology.');
	};
	panel.addEventListener('keydown', event => {
		if (event.key !== 'Escape' || (event.target as HTMLElement | null)?.getAttribute?.('aria-expanded') === 'true') return;
		event.preventDefault(); event.stopPropagation(); options.close(true);
	});
	const position = () => {
		const bounds = anchor.getBoundingClientRect(), width = Math.min(420, view.innerWidth - 16);
		const left = Math.max(8, Math.min(bounds.left - 12, view.innerWidth - width - 8)), top = Math.min(bounds.bottom + 6, view.innerHeight - 160);
		panel.setCssProps({ '--saga-lens-left': `${left}px`, '--saga-lens-top': `${top}px`, '--saga-lens-width': `${width}px`,
			'--saga-lens-max-height': `${Math.max(160, view.innerHeight - top - 8)}px`,
			'--saga-lens-arrow': `${Math.max(14, Math.min(width - 24, bounds.left + bounds.width / 2 - left))}px` });
	};
	const outside = (event: PointerEvent) => {
		const target = event.target;
		// The Event chooser's list floats in the top layer outside the panel; a press there belongs to the dialog.
		if (isDomInstance(target, Element) && target.closest('.saga-plot-lore-results, .menu')) return;
		if (isDomInstance(target, Node) && !panel.contains(target) && !anchor.contains(target)) options.close(false);
	};
	render();
	panel.showPopover?.();
	const shown = typeof panel.showPopover === 'function';
	position();
	panel.focus({ preventScroll: true });
	doc.addEventListener('pointerdown', outside, true);
	view.addEventListener('resize', position);
	return () => {
		alive = false; binding?.dispose();
		doc.removeEventListener('pointerdown', outside, true);
		view.removeEventListener('resize', position);
		if (shown) panel.hidePopover();
		panel.remove();
	};
}
