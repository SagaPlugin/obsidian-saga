import { ItemView, Menu, Notice, setIcon, TFile, TFolder, type EventRef, type ViewStateResult, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { KnowledgePanel } from '../planning/knowledge/knowledge-panel';
import { chooseRelationshipStartNote, chooseRelationshipToChange, loreTitle } from '../lore/relationships/relationship-dialogs';
import { periodLabel } from '../lore/relationships/relationship-history-ui';
import type { RelationshipEventChange } from '../lore/relationships/relationship-history';
import type { RelationshipSnapshot } from '../lore/relationships/relationship-storage';
import { inspectEventId } from '../timeline/events/timeline-event-identity';
import { sessionDrafts } from '../core/store';
import { actionButton } from '../shared/action-button';
import { DRAFT_DISCARD_LABEL, DRAFT_SAVE_LABEL, DRAFT_USE_SAVED_LABEL, type DraftTarget } from '../core/session-drafts';
import { binderCoreTitle } from '../binder/binder-items';
import { PLANNING_COLORS } from '../planning/canvas/planning-colors';
import type { LoreCandidate } from '../lore/lore-index';
import { eventHistoryOwner } from '../lore/history/editing/lore-history-events';
import { HISTORY_EVENT_PROPERTY } from '../lore/history/lore-history-model';
import type { HistoryEventFocus } from '../lore/history/lore-history-navigation';
import { inspectHistoryAssociation } from '../lore/history/storage/lore-history-storage';
import { filterPlotLoreCandidates, rankMentionedCandidates, sceneMentionedLore } from '../planning/plot-panel-model';
import {
	configuredPathContains,
	configuredPathKey,
	effectiveTimelineCategories,
	normalizeConfiguredRoot,
	orderedSeriesProjects,
	resolveEffectiveLoreScope,
	timelineCategoryOwner,
	type SagaProject,
} from '../core/projects';
import { TimelineEventLoreStateIndex, type EventLoreStates } from '../timeline/events/timeline-event-lore-states';
import { bindSearchDropdown } from '../shared/search-dropdown';
import { TIMELINE_EVENTS_FOLDER } from '../timeline/timeline-base';
import { DEFAULT_TIMELINE_CATEGORY_ICON, type TimelineCategory } from '../timeline/timeline-categories';
import { TimelineCategoryModal } from '../timeline/timeline-category-modal';
import { manuscriptSceneDetail, manuscriptScenePaths, timelineChapterFolders, timelineLoreLink } from '../timeline/events/timeline-event';
import {
	readTimelineEventNote,
	renameTimelineEvent,
	timelineEventCharacters,
	timelineEventValue,
	updateTimelineEventBody,
	updateTimelineEventProperties,
	type TimelineEventChanges,
	type TimelineEventNote,
} from '../timeline/events/timeline-event-edit';
import {
	formatTimelineDate,
	parseTimelineDate,
	parseTimelineLink,
	parseTimelineTime,
	timelineEventItem,
	timelineEventItems,
	timelineManuscript,
	timelineSeriesEventItems,
	timelineWorldNeighbors,
	type TimelineEventInput,
	type TimelineEventItem,
	type TimelineManuscript,
	type TimelineScope,
} from '../timeline/timeline-view-model';
import { timelineProjectFromPaths } from './timeline-view';
import { timelineCalendarsRelevant, timelineCalendarView } from '../timeline/calendar/calendar-chronology';
import { calendarRefKey } from '../timeline/calendar/calendar-model';
import { formatCalendarDate, parseCalendarDateTokens } from '../timeline/calendar/calendar-arithmetic';
import { customCalendarScale } from '../timeline/calendar/calendar-conversion';
import { calendarDefinitionIndex, projectCalendarTransform, projectEventCalendars } from '../timeline/calendar/calendar-settings';
import { calendarIdentity, calendarRangeIssue, eventCalendarState, eventDateSpan, eventEndDateSpan, type CustomDateFacts, type EventCalendarState } from '../timeline/calendar/calendar-event-facts';
import { timelineDateRangeIssue } from '../timeline/events/timeline-event';
import { calendarHasTime, renderCalendarDateFields, renderTimeField } from '../timeline/calendar/calendar-date-fields';
import { CalendarEventDateModal } from '../timeline/calendar/calendar-event-date-modal';
import { subscribeManuscriptExclusion } from '../manuscript/manuscript-exclusion';

export const VIEW_TYPE_TIMELINE_EVENT = 'saga-timeline-event-panel';

const MISSING_ICON = 'circle-help';
const NONE_ICON = 'circle-dashed';

/** A resolved event: the note, its project, and that project's manuscript (for Scene/Chapter). */
interface EventContext {
	file: TFile;
	project: SagaProject;
	manuscriptRoot: string | null;
	scenePaths: string[];
	manuscript: TimelineManuscript;
	categories: TimelineCategory[];
}

interface StorylineChip { name: string; path: string; color: string | null }

/** The shown event's World-order neighbours in its Timeline scope; null when it has no World position (undated). */
type WorldNeighbors = ReturnType<typeof timelineWorldNeighbors>;

const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const lf = (text: string) => text.replace(/\r\n?/gu, '\n');
const rawText = (value: unknown): string => value === undefined || value === null ? ''
	: typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean' ? String(value) : JSON.stringify(value);

/**
 * The Timeline Event Details panel: an editing surface for one Timeline event note, opened by selecting an event in
 * a Timeline Base. It holds only which note it shows (its leaf's view state) and transient input; every value is
 * read from the note and every edit is written straight back to it through `timeline-event-edit.ts`, so the
 * Timeline (a derived view) repositions the event from the note's own change. It is a participating right-side
 * panel: opening it closes Plot, Comments and the others, and closing it never touches the Timeline Base.
 */
export class TimelineEventView extends ItemView {
	private knowledgePanel = new KnowledgePanel();
	private path: string | null = null;
	/** Pinned (view memory only, as in Plot and Lore Details): selections elsewhere leave the panel on its event. */
	private pinned = false;
	/** The Timeline that selected the event (project or Series): Previous/Next step through its events. */
	private timelineScope: TimelineScope = 'project';
	private closed = true;
	private frame: number | undefined;
	private generation = 0;
	private forced = false;
	private pendingRender = false;
	private renderedKey = '';
	/** Edits run one at a time, so each snapshot sees the previous write. */
	private writes: Promise<void> = Promise.resolve();
	/** The event whose Duration checkbox was checked before it had an End date, so re-renders keep its End date row. */
	private durationOpen: string | null = null;
	/** Notes text that couldn't be saved because the note changed meanwhile; kept so it isn't lost. */
	/** The shown event's Scene and the storylines last rendered for it, so frequent Planning emits re-render only on a real change. */
	private storylineScene: { projectId: string; scene: string | null } | null = null;
	private storylineKey = '';
	/** Events folders of the last render's scope and its History folder: a change inside them can move the neighbours or the Lore states. */
	private eventFolders = new Set<string>();
	private historyFolder: string | null = null;
	/** Ordered manuscript scene paths per root; a root is dropped on any create/delete/rename inside it. */
	private scenes = new Map<string, string[]>();
	private loreStates: TimelineEventLoreStateIndex | null = null;
	private refs: { source: { offref(ref: EventRef): void }; ref: EventRef }[] = [];
	private unsubscribers: (() => void)[] = [];
	/** Why the shown event has no World neighbours on the display calendar (custom calendars), else null. */
	private worldNote: string | null = null;
	private readonly focusOut = (): void => { if (this.pendingRender) { this.pendingRender = false; this.schedule(); } };

	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType(): string { return VIEW_TYPE_TIMELINE_EVENT; }
	getDisplayText(): string { return 'Event details'; }
	getIcon(): string { return 'calendar-range'; }
	getState(): Record<string, unknown> { return this.path ? { path: this.path, ...(this.timelineScope === 'series' ? { scope: this.timelineScope } : {}) } : {}; }
	async setState(state: unknown, _result: ViewStateResult): Promise<void> {
		const record = state && typeof state === 'object' ? state as Record<string, unknown> : {};
		if (typeof record.path === 'string' && record.path) this.show(record.path, record.scope === 'series' ? 'series' : 'project');
	}
	/** The event note shown, or null. */
	get eventPath(): string | null { return this.path; }
	get isPinned(): boolean { return !this.closed && this.pinned; }

	/**
	 * Shows another event (or refreshes the same one), keeping the Timeline scope unless one is given. The previous
	 * event's pending input was already committed on blur.
	 */
	show(path: string | null, scope: TimelineScope = this.timelineScope): void {
		this.timelineScope = scope;
		if (path !== this.path) {
			this.knowledgePanel.close();
			this.path = path;
			this.renderedKey = '';
			this.plugin.timelineEventSelectionChanged();
		}
		this.schedule(true);
	}

	async onOpen(): Promise<void> {
		this.closed = false;
		this.plugin.participatingPanelOpened('timelineEvent');
		this.contentEl.addClass('wa-sidebar-panel-container', 'saga-timeline-event-panel');
		const { vault, metadataCache } = this.app;
		this.loreStates = new TimelineEventLoreStateIndex(this.app, (owner, id) => this.plugin.loreHistory.read(owner, id));
		this.refs.push({ source: vault, ref: vault.on('rename', (file, oldPath) => {
			// The event note moved or was renamed (its title edited here or elsewhere): follow it, then revalidate.
			if (oldPath === this.path) { this.path = file.path; this.plugin.timelineEventSelectionChanged(); this.schedule(); }
			this.touched(oldPath, true); this.touched(file.path, true);
		}) });
		this.refs.push({ source: vault, ref: vault.on('delete', file => { if (file.path === this.path) this.schedule(true); this.touched(file.path, true); }) });
		this.refs.push({ source: vault, ref: vault.on('create', file => this.touched(file.path, true)) });
		// History companions are JSON (no metadata event); a state created, reassigned or removed rewrites one.
		this.refs.push({ source: vault, ref: vault.on('modify', file => this.touched(file.path, false)) });
		this.refs.push({ source: metadataCache, ref: metadataCache.on('changed', file => { if (file.path === this.path) this.schedule(); else this.touched(file.path, false); }) });
		this.unsubscribers.push(this.plugin.subscribeProjectSettings(() => this.schedule()));
		// Cut marks change Chapter numbers and the cut marker.
		this.unsubscribers.push(subscribeManuscriptExclusion(() => this.schedule()));
		// The Timeline's display calendar decides World neighbours (custom calendars).
		this.unsubscribers.push(this.plugin.timelineCalendarChoices.subscribe(() => this.schedule()));
		this.unsubscribers.push(this.plugin.loreIndex.subscribe(() => this.schedule()));
		// Relationship changes at this Event read the owner's cached collection; its saves re-render the row.
		if (this.plugin.relationships) this.unsubscribers.push(this.plugin.relationships.subscribe(() => this.schedule()));
		this.unsubscribers.push(this.plugin.planning.subscribe(() => {
			const shown = this.storylineScene;
			if (shown && JSON.stringify(this.storylines(shown.projectId, shown.scene)) !== this.storylineKey) this.schedule();
		}));
		this.contentEl.addEventListener('focusout', this.focusOut);
		this.schedule(true);
	}

	async onClose(): Promise<void> {
		this.knowledgePanel.close();
		this.closed = true;
		for (const { source, ref } of this.refs.splice(0)) source.offref(ref);
		for (const unsubscribe of this.unsubscribers.splice(0)) unsubscribe();
		this.contentEl.removeEventListener('focusout', this.focusOut);
		if (this.frame !== undefined) window.cancelAnimationFrame(this.frame);
		this.frame = undefined; this.generation++;
		this.eventFolders.clear(); this.historyFolder = null; this.scenes.clear();
		this.loreStates?.clear(); this.loreStates = null;
		this.pinned = false;
		// Cleared first: the closing leaf still exists while Timeline views re-read the selection.
		this.path = null;
		this.plugin.participatingPanelClosed('timelineEvent');
		this.plugin.timelineEventSelectionChanged();
	}

	/**
	 * Another scope event (its Date, Time, order or title can move the neighbours) or a History companion changed:
	 * re-render. Structural changes also drop the cached scene list of a manuscript they fall in, and re-render: they
	 * can move the Scene to another Chapter or renumber Chapters.
	 */
	private touched(path: string, structural: boolean): void {
		if (structural) for (const root of [...this.scenes.keys()]) if (configuredPathContains(root, path) || configuredPathContains(path, root)) {
			this.scenes.delete(root);
			this.schedule();
		}
		const folder = path.slice(0, Math.max(path.lastIndexOf('/'), 0)).toLocaleLowerCase();
		if (this.eventFolders.has(folder) || (this.historyFolder && configuredPathContains(this.historyFolder, path))) this.schedule();
	}

	private scenePaths(root: string): string[] {
		let paths = this.scenes.get(root);
		if (!paths) { paths = manuscriptScenePaths(this.app, root); this.scenes.set(root, paths); }
		return paths;
	}

	private schedule(force = false): void {
		if (this.closed) return;
		if (force) this.forced = true;
		this.generation++;
		if (this.frame !== undefined) return;
		this.frame = window.requestAnimationFrame(() => { this.frame = undefined; void this.renderView(); });
	}

	/** A focused control holding unsaved input (or an open result list) must not be replaced under the user. */
	private busy(): boolean {
		const active = this.contentEl.ownerDocument.activeElement as (HTMLElement & { value?: unknown }) | null;
		if (!active || !this.contentEl.contains(active)) return false;
		if (active.getAttribute('aria-expanded') === 'true') return true;
		return typeof active.value === 'string' && active.value !== (active.dataset.value ?? '');
	}

	private async renderView(): Promise<void> {
		const generation = ++this.generation;
		const force = this.forced;
		const container = this.contentEl.ownerDocument.createElement('div');
		try { await this.renderContent(container, generation); }
		catch (error) { container.createEl('p', { cls: 'wa-panel-empty', text: message(error) }); }
		if (this.closed || generation !== this.generation) return;
		if (!force && this.busy()) { this.pendingRender = true; return; }
		this.forced = false;
		this.pendingRender = false;
		const key = container.innerHTML + JSON.stringify(Array.from(container.querySelectorAll('input, textarea, select'))
			.map(input => (input as HTMLInputElement).value));
		if (key === this.renderedKey) return;
		this.renderedKey = key;
		// Keep the focused field (e.g. tabbing between fields while an earlier edit lands) and the scroll position.
		const active = this.contentEl.ownerDocument.activeElement as HTMLInputElement | null;
		const field = active && this.contentEl.contains(active) && active.getAttribute('role') !== 'combobox' ? active.dataset.field : undefined;
		const selection = field && typeof active?.selectionStart === 'number' ? [active.selectionStart, active.selectionEnd ?? active.selectionStart] as const : null;
		const scroll = this.contentEl.scrollTop;
		this.contentEl.replaceChildren(...Array.from(container.childNodes));
		// Knowledge reads attach only to the tree that won; an unchanged Event keeps its live section.
		if (this.plugin.knowledge) this.knowledgePanel.bind(this.plugin, this.contentEl);
		this.contentEl.scrollTop = scroll;
		if (field) {
			const next = this.contentEl.querySelector<HTMLInputElement>(`[data-field="${field}"]`);
			next?.focus();
			if (next && selection) try { next.setSelectionRange(selection[0], selection[1]); } catch { /* not a text control */ }
		}
	}

	/**
	 * The shown note must still be a Markdown note directly in a project's `<project folder>/Timeline/Events` (the
	 * folder its Timeline Base shows). Anything else (deleted, moved out, project removed) clears the panel.
	 */
	private resolve(): EventContext | null {
		if (!this.path) return null;
		const file = this.app.vault.getAbstractFileByPath(this.path);
		if (!(file instanceof TFile) || file.extension.toLocaleLowerCase() !== 'md') return null;
		const settings = this.plugin.settings;
		const projectId = timelineProjectFromPaths([file.path], settings);
		const project = projectId ? settings.projects.find(record => record.id === projectId) : undefined;
		if (!project) return null;
		const scope = this.plugin.getEffectiveTimelineScope(project.id);
		if (scope.status !== 'ready' || !scope.folder) return null;
		const events = `${configuredPathKey(scope.folder)}/${TIMELINE_EVENTS_FOLDER}`.toLocaleLowerCase();
		if ((file.parent?.path ?? '').toLocaleLowerCase() !== events) return null;
		const manuscriptRoot = normalizeConfiguredRoot(project.manuscriptRoot) ?? null;
		const scenePaths = manuscriptRoot ? this.scenePaths(manuscriptRoot) : [];
		return { file, project, manuscriptRoot, scenePaths, manuscript: timelineManuscript(manuscriptRoot, scenePaths),
			categories: effectiveTimelineCategories(settings, project.id) };
	}

	private async renderContent(container: HTMLElement, generation: number): Promise<void> {
		const context = this.resolve();
		if (!context) {
			this.pinned = false;
			if (this.path) { this.path = null; this.plugin.timelineEventSelectionChanged(); }
			this.eventFolders.clear(); this.historyFolder = null;
			container.createEl('p', { cls: 'wa-panel-empty', text: 'Select an event in a timeline to see and edit its details.' });
			return;
		}
		const { file } = context;
		let note: TimelineEventNote, source: string;
		try { source = (await this.plugin.loreLinker.documents.snapshot(file)).content; note = readTimelineEventNote(source); }
		catch (error) {
			if (generation !== this.generation) return;
			this.header(container, file, context.project, this.worldNeighbors(context, null));
			container.createEl('p', { cls: 'saga-ted-warning', text: `This event can't be edited here: ${message(error)}` });
			return;
		}
		if (generation !== this.generation) return;
		const item = timelineEventItem({ path: file.path, title: file.basename, frontmatter: note.values }, {
			categories: context.categories, manuscript: context.manuscript,
			resolveLink: (target, source) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null,
			// Cut markers (manuscript content exclusion); the regression harness's plugin fixture has none.
			cut: typeof this.plugin.timelineCutContext === 'function' ? this.plugin.timelineCutContext() : null,
		});
		this.header(container, file, context.project, this.worldNeighbors(context, note.values));
		this.hero(container, context, item);
		const rows = container.createDiv('saga-ted-rows');
		this.categoryRow(rows, context, note, item);
		// Custom calendar dates; a Standard note reads as `standard` and keeps the Standard rows.
		const calendar = eventCalendarState(note.values, calendarDefinitionIndex(this.plugin.settings));
		this.dateRow(rows, context, note, item, calendar);
		const reading = rows.querySelector<HTMLElement>('.saga-ted-date-reading');
		const endRow = this.endDateRow(rows, context, note, calendar);
		if (reading && endRow) this.durationChoice(reading, endRow, context, note, calendar);
		this.timeRow(rows, context, note, item, calendar);
		this.orderRow(rows, context, note, item);
		this.chapterRow(rows, context, note, item);
		this.sceneRow(rows, context, item);
		rows.createDiv({ cls: 'saga-ted-divider', attr: { 'aria-hidden': 'true' } });
		const lore = this.loreAvailable(context.project);
		this.locationRow(rows, context, item, lore);
		this.charactersRow(rows, context, note, item, lore);
		if (!lore) {
			await this.loreStatesRow(rows, context, source); if (generation !== this.generation) return;
			await this.relationshipChangesRow(rows, context, source, item); if (generation !== this.generation) return;
		}
		else { this.historyFolder = null; rows.createDiv({ cls: 'saga-ted-note is-muted', text: lore }); }
		this.storylineRows(container, context, item);
		if (this.plugin.knowledge) {
			// Knowledge: a full-width section before Notes, independent of New lore states. The Event's existing ID, never
			// assigned on open.
			let eventId: string | null = null, issue: string | undefined;
			try { eventId = inspectEventId(source); } catch (error) { issue = message(error); }
			this.knowledgePanel.place(container.createDiv('saga-ted-knowledge'), { kind: 'event', projectId: context.project.id, file, eventId, issue,
				linkedScene: item.scene?.path && context.manuscript.sceneIndex.has(item.scene.path) ? item.scene.path : undefined,
				suggested: item.characters.flatMap(character => character.path ? [character.path] : []), current: () => !this.closed && this.path === file.path });
		}
		this.notes(container, context, note);
		this.footer(container, file);
	}

	// ── Writes ───────────────────────────────────────────────────────────────

	/** Queues one write; a refusal reports why and restores the control to the note's value. */
	private write(action: () => Promise<unknown>, control?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): void {
		if (control) control.disabled = true;
		this.writes = this.writes.then(async () => {
			try {
				await action();
				if (control) control.dataset.value = control.value;
			} catch (error) {
				new Notice(message(error));
				if (control) control.value = control.dataset.value ?? '';
				this.forced = true;
			} finally {
				if (control) control.disabled = false;
				this.schedule();
			}
		});
	}

	private setProperties(context: EventContext, changes: (note: TimelineEventNote) => TimelineEventChanges | null,
		control?: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement): void {
		this.write(() => updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, context.file, changes), control);
	}

	// ── Sections ─────────────────────────────────────────────────────────────

	/**
	 * The event's World-order neighbours among the events its Timeline shows: its project's Events folder, or every
	 * current Series member's when a Series Timeline selected it. Ordered exactly like the Timeline (the same items
	 * from the metadata cache; the shown note from its own snapshot). Also records the folders whose changes move them.
	 */
	private worldNeighbors(context: EventContext, values: Record<string, unknown> | null): WorldNeighbors {
		const settings = this.plugin.settings;
		const series = this.timelineScope === 'series' && context.project.seriesId ? settings.series.find(record => record.id === context.project.seriesId) : undefined;
		const members = series ? orderedSeriesProjects(settings.projects, series.id) : [context.project];
		const resolveLink = (target: string, source: string) => this.app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null;
		this.eventFolders = new Set();
		const parts = members.flatMap((project, order) => {
			const own = project.id === context.project.id;
			const scope = this.plugin.getEffectiveTimelineScope(project.id);
			if (!own && (scope.status !== 'ready' || !scope.folder)) return [];
			const folder = own ? context.file.parent : this.app.vault.getAbstractFileByPath(`${configuredPathKey(scope.folder!)}/${TIMELINE_EVENTS_FOLDER}`);
			if (!(folder instanceof TFolder)) return [];
			this.eventFolders.add(folder.path.toLocaleLowerCase());
			const inputs: TimelineEventInput[] = folder.children
				.filter((child): child is TFile => child instanceof TFile && child.extension.toLocaleLowerCase() === 'md')
				.map(file => ({ path: file.path, title: file.basename,
					frontmatter: own && values && file.path === context.file.path ? values : this.app.metadataCache.getFileCache(file)?.frontmatter }));
			const root = own ? context.manuscriptRoot : normalizeConfiguredRoot(project.manuscriptRoot) ?? null;
			const manuscript = own ? context.manuscript : timelineManuscript(root, root ? this.scenePaths(root) : []);
			return [{ project: { id: project.id, name: project.name, order }, inputs, manuscript }];
		});
		// On the display calendar its Timeline shows: events no conversion brings onto it have no World neighbours.
		const owner = series ? { kind: 'series' as const, id: series.id } : { kind: 'project' as const, id: context.project.id };
		const frontmatters = parts.flatMap(part => part.inputs.map(input => input.frontmatter));
		const view = timelineCalendarsRelevant(settings, owner, frontmatters)
			? timelineCalendarView(settings, owner, frontmatters, this.plugin.timelineCalendarChoices.get(owner)) : null;
		const calendar = view ? { calendar: view.placer } : {};
		const events = series ? timelineSeriesEventItems(parts, { categories: context.categories, resolveLink, ...calendar }).events
			: timelineEventItems(parts[0]?.inputs ?? [], { categories: context.categories, manuscript: context.manuscript, resolveLink, ...calendar });
		const excluded = view ? events.find(event => event.path === context.file.path)?.calendarExclusion : undefined;
		this.worldNote = excluded && view ? `Not on ${view.selected.name}, the calendar its timeline shows: ${excluded}` : null;
		return timelineWorldNeighbors(events, context.file.path);
	}

	private header(parent: HTMLElement, file: TFile, project?: SagaProject, neighbors?: WorldNeighbors): void {
		const header = parent.createDiv('saga-ted-header');
		header.createDiv({ cls: 'saga-ted-kind', text: 'Event details' });
		const actions = header.createDiv('saga-ted-actions');
		if (neighbors !== undefined) {
			const steps = [['arrow-left', 'Previous event', neighbors?.previous, 'No earlier event in World time'],
				['arrow-right', 'Next event', neighbors?.next, 'No later event in World time']] as const;
			for (const [icon, label, target, none] of steps) {
				// Retargets this panel; `show` re-announces the selection, so the Timeline highlight follows.
				const button = this.iconButton(actions, icon, label, target ? () => this.show(target.path) : undefined);
				if (target) { button.setAttribute('title', `${label}: ${target.title}`); continue; }
				button.disabled = true;
				button.setAttribute('title', neighbors ? none : this.worldNote ?? 'Without a Timeline date this event has no place in World time');
			}
		}
		this.openButton(this.iconButton(actions, 'file-text', 'Open note'), file.path);
		this.pinButton(actions);
		// In a Series, events of every member meet on one Timeline: name the project that owns this note.
		const series = project?.seriesId ? this.plugin.settings.series.find(record => record.id === project.seriesId) : undefined;
		if (project && series) {
			const owner = parent.createDiv({ cls: 'saga-ted-project', attr: { title: `${project.name} in ${series.name}` } });
			setIcon(owner.createSpan({ cls: 'saga-ted-row-icon', attr: { 'aria-hidden': 'true' } }), 'book');
			owner.createSpan({ text: project.name });
			owner.createSpan({ cls: 'saga-ted-project-series', text: series.name });
		}
	}

	/** Last in the header. Toggled in place, so an unsaved field and the button's focus stay as they are. */
	private pinButton(parent: HTMLElement): void {
		const button = this.iconButton(parent, 'pin', '', () => {
			this.pinned = !this.pinned;
			sync();
			// As with the other pinned panels, an open Lore note's details may now take the panel's place.
			if (!this.pinned) this.plugin.refreshLoreDetailsPanel(true);
		});
		button.addClass('saga-ted-pin');
		const sync = () => {
			const label = this.pinned ? 'Unpin this event' : 'Pin this event';
			button.setAttribute('aria-label', label); button.setAttribute('title', label); button.setAttribute('aria-pressed', String(this.pinned));
		};
		sync();
	}

	/** Category tile (the category's icon and color) and the editable title, which is the note's filename. */
	private hero(parent: HTMLElement, context: EventContext, item: TimelineEventItem): void {
		const hero = parent.createDiv('saga-ted-hero');
		const tile = hero.createDiv('saga-ted-category-tile');
		this.paintTile(tile, item.category.status === 'resolved' ? item.category.category : null, item.category.status === 'unresolved');
		const title = hero.createEl('textarea', { cls: 'saga-ted-title', attr: { rows: '2', 'aria-label': 'Event title', spellcheck: 'true', 'data-field': 'title' } });
		title.value = item.title;
		title.dataset.value = item.title;
		title.addEventListener('keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Enter') { event.preventDefault(); title.blur(); }
			else if (event.key === 'Escape') { event.preventDefault(); title.value = title.dataset.value ?? ''; title.blur(); }
		});
		title.addEventListener('change', () => {
			const value = title.value.replace(/[\r\n]+/gu, ' ').trim();
			if (value === title.dataset.value) { title.value = value; return; }
			this.write(() => renameTimelineEvent(this.app, context.file, value), title);
		});
	}

	/** The category's icon, tinted by its optional color; a missing or absent category stays neutral. */
	private paintTile(tile: HTMLElement, category: TimelineCategory | null, missing: boolean): void {
		tile.empty();
		tile.removeClass('has-color');
		const icon = tile.createSpan({ cls: 'saga-ted-category-glyph', attr: { 'aria-hidden': 'true' } });
		setIcon(icon, category ? category.icon || DEFAULT_TIMELINE_CATEGORY_ICON : missing ? MISSING_ICON : NONE_ICON);
		if (category?.color) { tile.addClass('has-color'); tile.setCssProps({ '--saga-ted-color': category.color }); }
		tile.setAttribute('title', category ? category.name : missing ? 'Missing category' : 'No category');
	}

	/** One three-column row: label, a leading icon, and the control area. */
	private row(parent: HTMLElement, label: string, icon: string | null, secondary = false): HTMLElement {
		return this.rowParts(parent, label, icon, secondary).value;
	}

	private rowParts(parent: HTMLElement, label: string, icon: string | null, secondary = false): { glyph: HTMLElement; value: HTMLElement } {
		const row = parent.createDiv({ cls: `saga-ted-row${secondary ? ' is-secondary' : ''}`, attr: { role: 'group', 'aria-label': label } });
		row.createDiv({ cls: 'saga-ted-label', text: label });
		const glyph = row.createSpan({ cls: 'saga-ted-row-icon', attr: { 'aria-hidden': 'true' } });
		if (icon) setIcon(glyph, icon);
		return { glyph, value: row.createDiv('saga-ted-value') };
	}

	/** Searchable single-select over the project's effective catalog, ending with **+ New category**. */
	private categoryRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem): void {
		// The category icon takes the row's shared leading-icon column, so the field lines up with the rows below.
		const { glyph: icon, value } = this.rowParts(parent, 'Category', null);
		icon.addClass('saga-ted-field-icon');
		const control = value.createDiv('saga-ted-single');
		const field = control.createDiv('saga-ted-single-field');
		const resolved = item.category.status === 'resolved' ? item.category.category : null;
		const stored = rawText(timelineEventValue(note.values, 'category'));
		const shown = resolved?.name ?? (item.category.status === 'unresolved' ? stored : '');
		this.paintFieldIcon(icon, resolved, item.category.status === 'unresolved');
		const input = this.searchInput(field, 'Search categories', 'category');
		input.value = shown; input.dataset.value = shown;
		const choose = (category: TimelineCategory | null): void => {
			input.value = category?.name ?? ''; input.dataset.value = input.value;
			// The new icon/color shows at once; the note write follows.
			this.paintFieldIcon(icon, category, false);
			const tile = parent.parentElement?.querySelector<HTMLElement>('.saga-ted-category-tile');
			if (tile) this.paintTile(tile, category, false);
			this.setProperties(context, () => ({ category: category?.id ?? '' }));
		};
		input.addEventListener('change', () => { if (input.getAttribute('aria-expanded') !== 'true') input.value = input.dataset.value ?? ''; });
		bindSearchDropdown(control, input, 'ted-category', () => effectiveTimelineCategories(this.plugin.settings, context.project.id).map(category => ({
			title: category.name, path: category.name, category, icon: { icon: category.icon, ...(category.color ? { color: category.color } : {}) },
		})), candidate => choose(candidate.category), { label: 'New category', action: () => this.newCategory(context, input.value, choose) });
		if (stored) this.iconButton(field, 'x', 'Clear category', () => choose(null));
		if (item.category.status === 'unresolved')
			value.createDiv({ cls: 'saga-ted-note', text: `"${stored}" isn't in this project's Timeline categories; choosing one replaces it.` });
	}

	private paintFieldIcon(icon: HTMLElement, category: TimelineCategory | null, missing: boolean): void {
		icon.empty();
		icon.removeClass('has-color');
		setIcon(icon, category ? category.icon || DEFAULT_TIMELINE_CATEGORY_ICON : missing ? MISSING_ICON : NONE_ICON);
		if (category?.color) { icon.addClass('has-color'); icon.setCssProps({ '--saga-ted-color': category.color }); }
	}

	private newCategory(context: EventContext, entered: string, choose: (category: TimelineCategory) => void): void {
		const owner = timelineCategoryOwner(this.plugin.settings, context.project.id);
		if (!owner) { new Notice('Timeline categories are unavailable for this project.'); return; }
		const taken = effectiveTimelineCategories(this.plugin.settings, context.project.id)
			.some(category => category.name.toLocaleLowerCase() === entered.trim().toLocaleLowerCase());
		new TimelineCategoryModal(this.app, 'create', { name: taken ? '' : entered.trim() }, async input => {
			choose(await this.plugin.addTimelineCategory(owner, input));
		}).open();
	}

	/**
	 * Date at its stated precision: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`; or a custom calendar date. Its reading line under
	 * the field (`saga-ted-date-reading`) also holds the Duration checkbox; unreadable custom facts have none.
	 */
	private dateRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem, calendar: EventCalendarState | null = null): void {
		if (calendar && calendar.kind !== 'standard') { this.calendarDateRow(parent, context, note, calendar); return; }
		const value = this.row(parent, 'Date', 'calendar');
		const raw = timelineEventValue(note.values, 'date');
		const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
		const input = this.textInput(value, 'Date', 'date', text, 'YYYY, YYYY-MM or YYYY-MM-DD');
		input.addEventListener('change', () => this.setProperties(context, () => ({ date: input.value }), input));
		// The Date's own reading: a duration's Date row names its start (the range needing repair is the End date row's).
		const reading = value.createDiv('saga-ted-date-reading');
		const own = parseTimelineDate(raw);
		if (own) reading.createDiv({ cls: 'saga-ted-note', text: formatTimelineDate(own) });
		else if (rawText(raw)) reading.createDiv({ cls: 'saga-ted-note is-warning', text: `Stored value ${rawText(raw)} isn't a Timeline date; entering one replaces it.` });
		if (calendar && projectEventCalendars(this.plugin.settings, context.project.id).length) this.changeCalendarButton(value, context, note, calendar);
	}

	/**
	 * The Duration checkbox at the end of the Date's reading line. A moment's End date row stays hidden until it is
	 * checked (owner decision: no empty row on moments); checking only reveals the row, and nothing is written until an
	 * End date is entered. Clearing it on a duration clears the End date, which makes the event a moment.
	 */
	private durationChoice(reading: HTMLElement, endRow: HTMLElement, context: EventContext, note: TimelineEventNote, calendar: EventCalendarState | null): void {
		const path = context.file.path;
		if (this.durationOpen !== path) this.durationOpen = null;
		const custom = calendar?.kind === 'custom' ? calendar : null;
		const stated = custom ? !!custom.facts.endTokens?.length : !!rawText(timelineEventValue(note.values, 'endDate')).trim();
		const label = reading.createEl('label', { cls: 'saga-ted-duration' });
		const box = label.createEl('input', { type: 'checkbox' });
		label.createSpan({ text: 'Duration' });
		box.checked = stated || this.durationOpen === path;
		endRow.toggle(box.checked);
		box.addEventListener('change', () => {
			if (box.checked) {
				this.durationOpen = path;
				endRow.toggle(true);
				endRow.querySelector<HTMLElement>('input, select')?.focus();
				return;
			}
			this.durationOpen = null;
			if (!stated) { endRow.toggle(false); return; }
			if (!custom) { this.setProperties(context, () => ({ endDate: '' }), box); return; }
			const key = calendarRefKey(custom.facts.ref), shown = JSON.stringify(custom.facts.endTokens ?? []);
			this.setProperties(context, current => {
				const now = eventCalendarState(current.values, calendarDefinitionIndex(this.plugin.settings));
				if (now.kind !== 'custom' || calendarRefKey(now.facts.ref) !== key || JSON.stringify(now.facts.endTokens ?? []) !== shown)
					throw new Error('The event date changed elsewhere; your change was not saved.');
				return { calendarFacts: { ref: now.facts.ref, tokens: now.facts.tokens } };
			}, box);
		});
	}

	/**
	 * A custom calendar date (edited per division, written when focus leaves the fields), or the facts that need
	 * repair: a native Date alongside a complete custom date offers keeping either; anything else is repaired by
	 * Change calendar, which writes one complete date. Nothing is reinterpreted or guessed.
	 */
	private calendarDateRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, state: Exclude<EventCalendarState, { kind: 'standard' }>): void {
		const value = this.row(parent, 'Date', 'calendar');
		if (state.kind === 'custom') {
			value.createDiv({ cls: 'saga-ted-note is-muted', text: `${state.calendar.name} · revision ${state.calendar.ref.revision}${state.archived ? ' (removed calendar, kept so this date stays readable)' : ''}` });
			const fields = value.createDiv('saga-ted-calendar-date'), shown = [...state.facts.tokens], key = calendarRefKey(state.facts.ref);
			let pending = shown;
			renderCalendarDateFields(fields, customCalendarScale(state.calendar), shown, tokens => { pending = tokens; });
			// Written once focus has left the fields: choosing a larger division rebuilds the smaller ones and moves focus.
			fields.addEventListener('focusout', () => window.setTimeout(() => {
				if (!fields.isConnected || fields.contains(activeDocument.activeElement)) return;
				if (JSON.stringify(pending) === JSON.stringify(shown)) return;
				const tokens = pending;
				this.setProperties(context, current => {
					const now = eventCalendarState(current.values, calendarDefinitionIndex(this.plugin.settings));
					if (now.kind !== 'custom' || calendarRefKey(now.facts.ref) !== key || JSON.stringify(now.facts.tokens) !== JSON.stringify(shown))
						throw new Error('The event date changed elsewhere; your change was not saved.');
					const date = parseCalendarDateTokens(now.calendar, tokens);
					if (!date.ok) throw new Error(date.issue.message);
					// The End date stays; a change that would leave it before the date (or without one) is refused.
					if (now.end && !now.rangeIssue) {
						const issue = calendarRangeIssue(date.interval, now.end);
						if (issue) throw new Error(`${issue} ${date.interval ? 'Change the End date first.' : 'Clear the End date first.'}`);
					}
					return { calendarFacts: { ref: now.facts.ref, tokens, ...now.facts.endTokens ? { endTokens: now.facts.endTokens } : {} } };
				});
			}, 0));
			value.createDiv('saga-ted-date-reading').createDiv({ cls: 'saga-ted-note', text: state.label });
		} else {
			for (const message of state.messages) value.createDiv({ cls: 'saga-ted-note is-warning', text: message });
			const nativeDate = rawText(timelineEventValue(note.values, 'date'));
			if (state.conflict && state.facts && state.calendar) {
				const custom = parseCalendarDateTokens(state.calendar, state.facts.tokens);
				const customLabel = custom.ok ? custom.interval ? formatCalendarDate(state.calendar, custom.interval.parts) : 'no date' : 'unreadable';
				const actions = value.createDiv('saga-ted-actions-row');
				const keep = (label: string, changes: TimelineEventChanges) => {
					// A per-object repair in the flat action family (D-04).
					const button = actionButton(actions, { text: label });
					button.addEventListener('click', () => this.setProperties(context, current => {
						const now = eventCalendarState(current.values, calendarDefinitionIndex(this.plugin.settings));
						if (now.kind !== 'invalid' || !now.conflict || rawText(timelineEventValue(current.values, 'date')) !== nativeDate)
							throw new Error('The event date changed elsewhere; nothing was changed.');
						return changes;
					}));
				};
				// Keeping the custom date clears a native End date too (only where the note has one; nothing is added).
				if (custom.ok) keep(`Keep ${state.calendar.name} date (${customLabel})`, { date: '', ...timelineEventValue(note.values, 'endDate') !== undefined ? { endDate: '' } : {} });
				keep(`Keep Date ${nativeDate}`, { calendarFacts: null });
			}
		}
		this.changeCalendarButton(value, context, note, state);
	}

	/** Opens the explicit per-Event calendar change (also the repair for unreadable dates). */
	private changeCalendarButton(parent: HTMLElement, context: EventContext, note: TimelineEventNote, state: EventCalendarState): void {
		// The repair of an unreadable date is that row's main action; changing a readable one is a supporting action.
		const button = actionButton(parent.createDiv('saga-ted-actions-row'), { text: state.kind === 'invalid' ? 'Repair date…' : 'Change calendar…',
			icon: 'calendar', accent: state.kind === 'invalid' });
		button.addEventListener('click', () => {
			const settings = this.plugin.settings, index = () => calendarDefinitionIndex(this.plugin.settings);
			const nativeDate = timelineEventValue(note.values, 'date'), nativeEnd = timelineEventValue(note.values, 'endDate');
			const span = eventDateSpan(state, nativeDate);
			// A duration converts both ends; its End date is read like its Date.
			const endSpan = eventEndDateSpan(state, nativeEnd);
			const stated = state.kind === 'custom' ? !!state.facts.endTokens?.length : state.kind === 'standard' && !!rawText(nativeEnd).trim();
			const endLabel = state.kind === 'custom' ? state.endLabel ?? '' : endSpan?.label ?? rawText(nativeEnd);
			const hasEndKey = (values: Record<string, unknown>) => timelineEventValue(values, 'endDate') !== undefined;
			const targets = projectEventCalendars(settings, context.project.id);
			if (state.kind !== 'standard' && state.calendar && !targets.some(calendar => calendarRefKey(calendar.ref) === calendarRefKey(state.calendar!.ref))) targets.unshift(state.calendar);
			const captured = JSON.stringify([state.kind, state.kind !== 'standard' ? state.facts : null, rawText(nativeDate), rawText(nativeEnd)]);
			new CalendarEventDateModal(this.app, {
				eventTitle: context.file.basename,
				current: { ref: state.kind === 'custom' ? state.facts.ref : null,
					calendarName: state.kind === 'custom' ? state.calendar.name : state.kind === 'standard' ? 'Standard dates' : 'needs repair',
					label: state.kind === 'custom' ? state.label : state.kind === 'standard' ? span?.label ?? (rawText(nativeDate) || 'No date') : 'Unreadable date',
					span: span && state.kind !== 'invalid' ? { start: span.start, end: span.end } : null,
					...stated && state.kind !== 'invalid' ? { end: { label: endLabel, span: endSpan ? { start: endSpan.start, end: endSpan.end } : null } } : {} },
				targets, time: rawText(timelineEventValue(note.values, 'time')),
				transform: (from, to) => projectCalendarTransform(this.plugin.settings, context.project.id, from, to),
				save: target => updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, context.file, current => {
					const now = eventCalendarState(current.values, index());
					if (JSON.stringify([now.kind, now.kind !== 'standard' ? now.facts : null, rawText(timelineEventValue(current.values, 'date')),
						rawText(timelineEventValue(current.values, 'endDate'))]) !== captured)
						throw new Error('The event date changed elsewhere; nothing was changed.');
					// The native End date is written only where the note has the property or a duration needs it; nothing is added to a moment.
					const endDate = (value: string) => value || hasEndKey(current.values) ? { endDate: value } : {};
					if (target.kind === 'standard') return { date: target.date, ...endDate(target.endDate), calendarFacts: null };
					const fresh = index().resolve(target.calendar.ref);
					if (!fresh.ok || calendarIdentity(fresh.entry.calendar) !== calendarIdentity(target.calendar)) throw new Error('That calendar changed; reopen Change calendar.');
					return { date: '', ...endDate(''), calendarFacts: { ref: target.calendar.ref, tokens: target.tokens, ...target.endTokens.length ? { endTokens: target.endTokens } : {} } };
				}).then(() => { this.forced = true; this.schedule(); }),
			}).open();
		});
	}

	/**
	 * A duration's End date, directly after Date: Standard partial-date text, or the custom date fields on the event's
	 * calendar (written when focus leaves them). Empty means a moment; clearing it makes the event one. A range that
	 * needs repair (an End date before the Date, or without one) is named here, and the write that would cause one is
	 * refused. Nothing for unreadable custom facts: their repair is the Date row's.
	 */
	private endDateRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, calendar: EventCalendarState | null): HTMLElement | null {
		if (calendar?.kind === 'invalid') return null;
		if (calendar?.kind === 'custom') return this.calendarEndDateRow(parent, context, calendar);
		const value = this.row(parent, 'End date', 'calendar-range');
		const raw = timelineEventValue(note.values, 'endDate');
		const text = typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '';
		const input = this.textInput(value, 'End date', 'end-date', text, 'Empty for a moment');
		input.addEventListener('change', () => this.setProperties(context, () => ({ endDate: input.value }), input));
		const own = parseTimelineDate(raw);
		const issue = timelineDateRangeIssue(rawText(timelineEventValue(note.values, 'date')), text);
		if (rawText(raw) && !own) value.createDiv({ cls: 'saga-ted-note is-warning', text: `Stored value ${rawText(raw)} isn't a Timeline date; entering one replaces it.` });
		else if (own && issue) value.createDiv({ cls: 'saga-ted-note is-warning', text: `${issue} The date range needs repair.` });
		else if (own) value.createDiv({ cls: 'saga-ted-note', text: formatTimelineDate(own) });
		return value.parentElement;
	}

	/** A custom End date on the event's own calendar and revision, written when focus leaves the fields. */
	private calendarEndDateRow(parent: HTMLElement, context: EventContext, state: Extract<EventCalendarState, { kind: 'custom' }>): HTMLElement | null {
		const value = this.row(parent, 'End date', 'calendar-range');
		const fields = value.createDiv('saga-ted-calendar-date'), shown = [...state.facts.endTokens ?? []], key = calendarRefKey(state.facts.ref);
		let pending = shown;
		renderCalendarDateFields(fields, customCalendarScale(state.calendar), shown, tokens => { pending = tokens; });
		fields.addEventListener('focusout', () => window.setTimeout(() => {
			if (!fields.isConnected || fields.contains(activeDocument.activeElement)) return;
			if (JSON.stringify(pending) === JSON.stringify(shown)) return;
			const endTokens = pending;
			this.setProperties(context, current => {
				const now = eventCalendarState(current.values, calendarDefinitionIndex(this.plugin.settings));
				if (now.kind !== 'custom' || calendarRefKey(now.facts.ref) !== key || JSON.stringify(now.facts.endTokens ?? []) !== JSON.stringify(shown))
					throw new Error('The event date changed elsewhere; your change was not saved.');
				const end = parseCalendarDateTokens(now.calendar, endTokens);
				if (!end.ok) throw new Error(end.issue.message);
				const issue = calendarRangeIssue(now.interval, end.interval);
				if (issue && !now.rangeIssue) throw new Error(issue);
				const facts: CustomDateFacts = { ref: now.facts.ref, tokens: now.facts.tokens, ...endTokens.length ? { endTokens } : {} };
				return { calendarFacts: facts };
			});
		}, 0));
		if (state.rangeIssue) value.createDiv({ cls: 'saga-ted-note is-warning', text: `${state.rangeIssue} The date range needs repair.` });
		else if (state.end) value.createDiv({ cls: 'saga-ted-note', text: state.endLabel ?? '' });
		return value.parentElement;
	}

	/**
	 * Time names a part of the day (Morning, Evening…); other text is kept and shown but not ordered by. A duration has
	 * no Time, so no row (owner decision): a stored one stays in the note, unused, and returns if it becomes a moment.
	 */
	private timeRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem, calendar: EventCalendarState | null = null): void {
		if (item.date?.period) return;
		if (calendar?.kind === 'custom') {
			// Time belongs to the event's calendar: an exact clock time, a phase (stored by its stable token) or text.
			const stored = rawText(timelineEventValue(note.values, 'time'));
			if (!calendarHasTime(calendar.calendar)) {
				// No times in this calendar: no Time row, unless the note already holds one (shown, never dropped).
				if (stored) this.row(parent, 'Time', 'clock').createDiv({ cls: 'saga-ted-note', text: `${stored} (${calendar.calendar.name} has no times; kept as written)` });
				return;
			}
			const value = this.row(parent, 'Time', 'clock');
			renderTimeField(value, calendar.calendar, stored, time => { if (time !== stored) this.setProperties(context, () => ({ time })); }, 'ted');
			return;
		}
		const value = this.row(parent, 'Time', 'clock');
		const raw = timelineEventValue(note.values, 'time');
		const input = this.textInput(value, 'Time', 'time', typeof raw === 'string' || typeof raw === 'number' ? String(raw) : '', 'e.g. Evening');
		input.addEventListener('change', () => this.setProperties(context, () => ({ time: input.value.trim() }), input));
		if (item.timeText && item.dayPart === null && parseTimelineTime(item.timeText).dayPart === null)
			value.createDiv({ cls: 'saga-ted-note', text: 'Not a time of day, so it doesn\'t order the event within its date.' });
	}

	/** Event order (persisted as `Group order`): the tie-breaker for events sharing a Date and Time. */
	private orderRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem): void {
		const value = this.row(parent, 'Event order', 'list-ordered');
		const raw = timelineEventValue(note.values, 'groupOrder');
		const input = this.textInput(value, 'Event order', 'groupOrder', item.groupOrder === null ? '' : String(item.groupOrder), 'Same-time order');
		input.type = 'number'; input.step = 'any';
		input.addEventListener('change', () => {
			const text = input.value.trim();
			const number = text ? Number(text) : null;
			if (number !== null && !Number.isFinite(number)) { new Notice('Event order must be a valid number.'); input.value = input.dataset.value ?? ''; return; }
			this.setProperties(context, () => ({ groupOrder: number }), input);
		});
		if (item.groupOrder === null && rawText(raw))
			value.createDiv({ cls: 'saga-ted-note is-warning', text: `Stored value ${rawText(raw)} isn't a number; entering one replaces it.` });
	}

	/**
	 * Chapter stays a number: the position among the manuscript's Chapter folders. Unknown stored values are kept. An
	 * event with a Scene is in that Scene's Chapter, so the field shows it and can't be changed until the Scene is cleared.
	 */
	private chapterRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem): void {
		const value = this.row(parent, 'Chapter', 'book-open');
		const fromScene = item.scene !== null;
		const raw = fromScene ? item.chapter : timelineEventValue(note.values, 'chapter');
		const stored = rawText(raw);
		const number = typeof raw === 'number' ? raw : stored.trim() ? Number(stored) : NaN;
		const valid = Number.isInteger(number) && number > 0;
		const select = value.createEl('select', { cls: 'dropdown saga-ted-select', attr: { 'aria-label': 'Chapter', 'data-field': 'chapter' } });
		select.createEl('option', { value: '', text: 'No chapter' });
		const folders = context.manuscriptRoot ? timelineChapterFolders(context.manuscriptRoot, context.scenePaths) : [];
		folders.forEach((folder, index) => select.createEl('option', { value: String(index + 1),
			text: `${index + 1} · ${binderCoreTitle(folder.slice(folder.lastIndexOf('/') + 1), true)}` }));
		if (valid && number > folders.length) select.createEl('option', { value: String(number), text: `Chapter ${number} (no folder)` });
		if (stored && !valid) select.createEl('option', { value: '__stored__', text: `Stored: ${stored}`, attr: { disabled: '' } });
		select.value = valid ? String(number) : stored ? '__stored__' : '';
		select.dataset.value = select.value;
		if (fromScene) {
			select.disabled = true;
			select.setAttribute('title', 'Set by the Scene. Clear the Scene to choose a Chapter.');
		}
		if (valid && context.manuscriptRoot && number > folders.length) value.createDiv({ cls: 'saga-ted-note is-warning', text: `This book has no Chapter ${number}.` });
		// Choosing a Chapter, or No chapter, replaces a Chapter remembered while it is cut (manuscript content exclusion).
		select.addEventListener('change', () => this.write(async () => {
			await this.plugin.eventChapters?.settle();
			await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, context.file, () => ({ chapter: select.value ? Number(select.value) : null }));
			await this.forgetCutChapter(context);
		}, select));
		// A cut Chapter has no number: the Event stays connected and names it, with the cut marker.
		if (item.cut?.kind === 'chapter' && item.chapter === null) this.cutNote(value, `In a cut Chapter${item.cut.chapter ? `: ${item.cut.chapter}` : ''}. It has no number while it is cut.`);
		// The same for a Chapter that lost its scenes or left the manuscript (Trash).
		else if (!fromScene && item.chapter === null) {
			const waiting = this.plugin.eventChapterWaiting?.(context.file.path, context.manuscriptRoot);
			if (waiting) value.createDiv({ cls: 'saga-ted-note', text: waiting });
		}
	}

	private async forgetCutChapter(context: EventContext): Promise<void> {
		if (typeof this.plugin.forgetCutChapterEvent === 'function') await this.plugin.forgetCutChapterEvent(context.file.path);
	}

	/** A muted note with the scissors marker: the Event's Scene or Chapter is cut from the manuscript. */
	private cutNote(parent: HTMLElement, text: string): void {
		const note = parent.createDiv({ cls: 'saga-ted-note saga-ted-cut' });
		setIcon(note.createSpan({ cls: 'saga-ted-cut-icon', attr: { 'aria-hidden': 'true' } }), 'scissors');
		note.createSpan({ text });
	}

	/**
	 * Scene: a manuscript note of the event's project, written as a wikilink. The stored Chapter always follows it.
	 * Without a Scene, a chosen Chapter narrows the list to its own scenes; **No chapter** lists them all again.
	 * Clearing a Scene keeps the Chapter it gave; one that isn't in this manuscript gave none, so the stored number stays.
	 */
	private sceneRow(parent: HTMLElement, context: EventContext, item: TimelineEventItem): void {
		const value = this.row(parent, 'Scene', 'file-text');
		const control = value.createDiv('saga-ted-single');
		const field = control.createDiv('saga-ted-single-field');
		const sceneName = (path: string) => binderCoreTitle(path.slice(path.lastIndexOf('/') + 1), false, 'md');
		const shown = item.scene ? item.scene.path ? sceneName(item.scene.path) : item.scene.name : '';
		const { scenePaths, manuscript } = context;
		const within = !item.scene && item.chapter !== null && item.chapter <= manuscript.chapters.length ? item.chapter : null;
		const input = this.searchInput(field, !context.manuscriptRoot ? 'No manuscript folder' : within === null ? 'Search scenes' : `Search chapter ${within}`, 'scene');
		input.value = shown; input.dataset.value = shown;
		input.disabled = !context.manuscriptRoot;
		input.addEventListener('change', () => { if (input.getAttribute('aria-expanded') !== 'true') input.value = input.dataset.value ?? ''; });
		const previous = item.scene?.path ?? null, inManuscript = previous !== null && manuscript.sceneIndex.has(previous);
		const commit = (scenePath: string | null): void => {
			input.value = scenePath ? sceneName(scenePath) : '';
			input.dataset.value = input.value;
			this.write(async () => {
				const changes: TimelineEventChanges = { scene: scenePath ? timelineLoreLink(this.app, scenePath, context.file.path, 'scene') : '' };
				if (scenePath) changes.chapter = manuscript.sceneChapter.get(scenePath) ?? null;
				else if (inManuscript) changes.chapter = item.chapter;
				await this.plugin.eventChapters?.settle();
				await updateTimelineEventProperties(this.app, this.plugin.loreLinker.documents, context.file, () => changes);
				// The Scene's Chapter replaces one remembered while it is cut (manuscript content exclusion).
				if (scenePath) await this.forgetCutChapter(context);
			});
		};
		const root = context.manuscriptRoot;
		if (root) bindSearchDropdown(control, input, 'ted-scene', () => (within === null ? scenePaths : scenePaths.filter(path => manuscript.sceneChapter.get(path) === within)).map(path => ({ title: sceneName(path), path, detail: manuscriptSceneDetail(root, path) })),
			candidate => commit(candidate.path));
		if (item.scene?.path) this.openButton(this.iconButton(field, 'arrow-up-right', 'Open scene'), item.scene.path, context.file.path);
		if (item.scene) this.iconButton(field, 'x', 'Clear scene', () => commit(null));
		if (item.scene && !item.scene.path) value.createDiv({ cls: 'saga-ted-note is-warning', text: 'This link doesn\'t resolve to a note, so the event has no Chapter.' });
		else if (item.scene && root && !inManuscript) value.createDiv({ cls: 'saga-ted-note is-warning', text: 'This scene isn\'t in this book, so the event has no Chapter.' });
		if (item.scene && item.cut?.kind === 'scene') this.cutNote(value, 'In a cut scene. It does not count as manuscript.');
	}

	/**
	 * Lore selectors read the effective lore index, which covers the active project (and its Series). For another
	 * project's event they show its values but can't offer candidates; the reason is returned.
	 */
	private loreAvailable(project: SagaProject): string {
		const index = this.plugin.loreIndex.effectiveScope;
		const scope = resolveEffectiveLoreScope(this.plugin.settings, project.id);
		return index.status === 'ready' && scope.status === 'ready' && index.root && index.root === scope.root ? ''
			: 'Switch to this event\'s project to choose Characters and Location.';
	}

	/** Lore of one type, ranked by mentions in the event's Scene (the Plot and Add timeline event relevance). */
	private loreChoices(item: TimelineEventItem, type: 'character' | 'location', exclude: ReadonlySet<string> = new Set()) {
		const candidates = filterPlotLoreCandidates(this.plugin.loreIndex.all(), type, this.plugin.getActiveLoreCatalog?.())
			.filter(candidate => !exclude.has(candidate.path))
			.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
		return item.scene?.path
			? rankMentionedCandidates(candidates, sceneMentionedLore(this.app.metadataCache, item.scene.path, this.plugin.getActiveLoreTypeProperties()))
			: candidates;
	}

	private locationRow(parent: HTMLElement, context: EventContext, item: TimelineEventItem, unavailable: string): void {
		const value = this.row(parent, 'Location', 'map-pin', true);
		const control = value.createDiv('saga-ted-single');
		const field = control.createDiv('saga-ted-single-field');
		const shown = item.location?.name ?? '';
		const input = this.searchInput(field, 'Search locations', 'location');
		input.value = shown; input.dataset.value = shown;
		input.disabled = !!unavailable;
		input.addEventListener('change', () => { if (input.getAttribute('aria-expanded') !== 'true') input.value = input.dataset.value ?? ''; });
		const commit = (candidate: LoreCandidate | null): void => {
			input.value = candidate?.title ?? ''; input.dataset.value = input.value;
			this.setProperties(context, () => ({ location: candidate ? timelineLoreLink(this.app, candidate.path, context.file.path) : '' }));
		};
		if (!unavailable) bindSearchDropdown(control, input, 'ted-location', () => this.loreChoices(item, 'location'), candidate => commit(candidate));
		if (item.location?.path) this.openButton(this.iconButton(field, 'arrow-up-right', `Open ${item.location.name}`), item.location.path, context.file.path);
		if (item.location) this.iconButton(field, 'x', 'Clear location', () => commit(null));
		if (item.location && !item.location.path) value.createDiv({ cls: 'saga-ted-note is-warning', text: 'This link doesn\'t resolve to a note.' });
	}

	/** Removable pills (each opens its note) and a dashed **Add character** that opens the shared search dropdown. */
	private charactersRow(parent: HTMLElement, context: EventContext, note: TimelineEventNote, item: TimelineEventItem, unavailable: string): void {
		const value = this.row(parent, 'Characters', 'users', true);
		let entries: string[];
		try { entries = timelineEventCharacters(note.values); }
		catch (error) { value.createDiv({ cls: 'saga-ted-note is-warning', text: message(error) }); return; }
		const pills = value.createDiv('saga-ted-pills');
		const resolve = (entry: string) => {
			const link = parseTimelineLink(entry);
			const path = link ? this.app.metadataCache.getFirstLinkpathDest(link.target, context.file.path)?.path ?? null : null;
			return { path, name: link?.alias ?? (path ? path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '') : link?.target ?? entry) };
		};
		const selected = new Set<string>();
		for (const entry of entries) {
			const ref = resolve(entry);
			if (ref.path) selected.add(ref.path);
			const pill = pills.createDiv({ cls: `saga-ted-pill${ref.path ? '' : ' is-unresolved'}`, attr: { title: ref.path ?? `Unresolved: ${entry}` } });
			const target = pill.createEl('button', { cls: 'saga-ted-pill-target', text: ref.name, attr: { type: 'button' } });
			if (ref.path) this.openButton(target, ref.path, context.file.path);
			this.iconButton(pill, 'x', `Remove ${ref.name}`, () => this.setProperties(context, current => {
				const list = timelineEventCharacters(current.values);
				const index = list.indexOf(entry);
				return index < 0 ? null : { characters: list.filter((_, position) => position !== index) };
			}));
		}
		if (unavailable) return;
		const picker = value.createDiv('saga-ted-picker');
		const add = value.createEl('button', { cls: 'saga-ted-add', attr: { type: 'button' } });
		setIcon(add.createSpan({ attr: { 'aria-hidden': 'true' } }), 'plus');
		add.createSpan({ text: 'Add character' });
		add.addEventListener('click', () => {
			const existing = picker.querySelector<HTMLInputElement>('input');
			if (existing) { existing.focus(); return; }
			const input = this.searchInput(picker, 'Search characters');
			bindSearchDropdown(picker, input, 'ted-characters', () => this.loreChoices(item, 'character', selected), candidate => {
				input.remove();
				const link = timelineLoreLink(this.app, candidate.path, context.file.path);
				this.setProperties(context, current => {
					const list = timelineEventCharacters(current.values);
					return list.some(entry => resolve(entry).path === candidate.path) ? null : { characters: [...list, link] };
				});
			});
			input.addEventListener('keydown', event => { if (event.key === 'Escape') input.remove(); });
			input.focus();
		});
	}

	/**
	 * Character and Location Lore with a History state assigned to this Event (its project plus
	 * `saga-timeline-event-id`), whether or not they are participants; each pill opens the note's History. **+** opens
	 * the existing selective state dialog for the active project's Event.
	 */
	private async loreStatesRow(parent: HTMLElement, context: EventContext, source: string): Promise<void> {
		const value = this.row(parent, 'Lore states', 'history', true);
		const line = value.createDiv('saga-ted-lore-states');
		let found: EventLoreStates | null = null, focus: HistoryEventFocus | null = null, problem = '';
		this.historyFolder = null;
		try {
			const owner = eventHistoryOwner(this.plugin);
			this.historyFolder = owner.folder;
			const all = this.plugin.loreIndex.all(), catalog = this.plugin.getActiveLoreCatalog?.();
			const eventId = inspectHistoryAssociation(source, HISTORY_EVENT_PROPERTY);
			if (eventId) focus = { projectId: context.project.id, eventId };
			found = await this.loreStates?.collect(owner, { character: filterPlotLoreCandidates(all, 'character', catalog), location: filterPlotLoreCandidates(all, 'location', catalog) },
				context.project.id, eventId) ?? null;
		} catch (error) { problem = message(error); }
		if (found?.notes.length) {
			const pills = line.createDiv('saga-ted-pills');
			for (const note of found.notes) {
				const pill = pills.createEl('button', { cls: 'saga-ted-pill saga-ted-lore-state', attr: { type: 'button', title: `Open ${note.title}'s state at this event` } });
				setIcon(pill.createSpan({ cls: 'saga-ted-pill-icon', attr: { 'aria-hidden': 'true' } }), note.type === 'character' ? 'user' : 'map-pin');
				pill.createSpan({ cls: 'saga-ted-pill-label', text: note.title });
				this.bindOpen(pill, newTab => void this.openHistory(note.path, context.file.path, newTab, focus));
			}
		} else if (!problem) line.createDiv({ cls: 'saga-ted-empty', text: 'None' });
		if (this.plugin.getActiveProject()?.id === context.project.id) this.iconButton(line, 'plus', 'New lore states', () => { this.writes = this.writes.then(async () => {
			try { const source = (await this.plugin.loreLinker.documents.snapshot(context.file)).content; this.plugin.historyUI.eventStates(context.file, context.project.id, source, () => !this.closed && this.path === context.file.path); }
			catch (error) { new Notice(message(error)); }
		}); });
		if (problem) value.createDiv({ cls: 'saga-ted-note', text: `Lore history is unavailable: ${problem}` });
		else if (found?.unreadable) value.createDiv({ cls: 'saga-ted-note is-warning',
			text: `Some lore histories can't be read, so states may be missing here.${found.error ? ` ${found.error}` : ''}` });
	}

	/**
	 * Every relationship change anchored to this Event, read-only, from the owner's cached collection and its per-Event
	 * index (docs/lore-relationships.md#relationship-history): no chronology, and the Event's existing ID only, never
	 * assigned on open. A quiet **+** offers recording a change here or a new relationship starting here, with the Event
	 * fixed; recording assigns an ID through the guarded identity path.
	 */
	private async relationshipChangesRow(parent: HTMLElement, context: EventContext, source: string, item: TimelineEventItem): Promise<void> {
		const relationships = this.plugin.relationships;
		if (!relationships) return;
		const value = this.row(parent, 'Relationship changes', 'waypoints', true);
		const line = value.createDiv('saga-ted-lore-states saga-ted-relationship-changes');
		let eventId: string | null = null, snapshot: RelationshipSnapshot | null = null, problem = '';
		try { eventId = inspectEventId(source); } catch (error) { problem = message(error); }
		try { snapshot = await relationships.snapshot(context.project.id); } catch (error) { problem ||= message(error); }
		const changes = snapshot && eventId ? relationships.eventChanges(snapshot, context.project.id, eventId) : [];
		if (changes.length && snapshot) {
			const types = relationships.catalogue(snapshot).types;
			const list = line.createDiv('saga-ted-relationship-change-list');
			for (const change of changes) list.createDiv({ cls: 'saga-ted-relationship-change', text: this.describeChange(change, types),
				...change.change.note ? { attr: { title: change.change.note } } : {} });
		} else if (!problem) line.createDiv({ cls: 'saga-ted-empty', text: 'None' });
		const active = snapshot && !snapshot.unavailable && this.plugin.getActiveProject()?.id === context.project.id ? snapshot : null;
		if (active) {
			const fixed = { target: { kind: 'event' as const, projectId: context.project.id, file: context.file }, title: context.file.basename };
			const suggested = [item.location?.path, ...item.characters.map(character => character.path)].filter((path): path is string => !!path);
			const ctx = { plugin: this.plugin, snapshot: active, current: () => !this.closed && this.path === context.file.path };
			const button = this.iconButton(line, 'plus', 'Record a relationship change at this event');
			button.addEventListener('click', event => {
				const menu = new Menu();
				menu.addItem(entry => entry.setTitle('Change a relationship at this Event').setIcon('git-commit-horizontal')
					.onClick(() => { try { chooseRelationshipToChange(ctx, fixed, suggested); } catch (error) { new Notice(message(error)); } }));
				menu.addItem(entry => entry.setTitle('New relationship starting at this Event').setIcon('plus')
					.onClick(() => { try { chooseRelationshipStartNote(ctx, fixed, suggested); } catch (error) { new Notice(message(error)); } }));
				if (event.detail === 0) { const rect = button.getBoundingClientRect(); menu.showAtPosition({ x: rect.left, y: rect.bottom }); }
				else menu.showAtMouseEvent(event);
			});
		}
		if (problem) value.createDiv({ cls: 'saga-ted-note', text: `Relationships are unavailable: ${problem}` });
	}

	/** `Ada — Friend of → Enemy of — Ben`, `Ada — Married to — Ben · ended`, `… · starts`, `… · resumes`: read from the record's source. */
	private describeChange(change: RelationshipEventChange, types: Parameters<typeof periodLabel>[2]): string {
		const a = loreTitle(this.plugin, change.relationship.source.path), b = loreTitle(this.plugin, change.relationship.target.path);
		const after = periodLabel(change.after, 'source', types), before = change.before ? periodLabel(change.before, 'source', types) : '';
		return change.kind === 'changes' ? `${a} — ${before} → ${after} — ${b}`
			: change.kind === 'ends' ? `${a} — ${before} — ${b} · ended`
			: `${a} — ${after} — ${b} · ${change.kind === 'starts' ? 'starts' : 'resumes'}`;
	}

	/**
	 * Opens the Lore note like the other links (never replacing the Timeline Base's tab), then its History view with
	 * its state at this Event selected (also when that History is already open).
	 */
	private async openHistory(path: string, sourcePath: string, newTab: boolean, focus: HistoryEventFocus | null): Promise<void> {
		try {
			await this.openNote(path, sourcePath, newTab);
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) throw new Error('The Lore note no longer exists.');
			await this.plugin.historyUI.open(file, focus ?? undefined);
		} catch (error) { new Notice(message(error)); }
	}

	/**
	 * The note body below the properties, edited as plain text; saved when the field is left. A refused save is kept in
	 * the session draft registry for this project, note and field (D-10): it returns with the Event after a retarget or
	 * panel swap, and is written only by **Save my text** over the notes then shown, or dropped by **Use saved text**.
	 */
	private notes(parent: HTMLElement, context: EventContext, note: TimelineEventNote): void {
		const section = parent.createDiv('saga-ted-notes');
		const label = section.createDiv('saga-ted-notes-label');
		setIcon(label.createSpan({ cls: 'saga-ted-row-icon', attr: { 'aria-hidden': 'true' } }), 'align-left');
		label.createSpan({ text: 'Notes' });
		const body = lf(note.body), file = context.file;
		const target: DraftTarget = { projectId: context.project.id, kind: 'event', id: file.path, field: 'body' };
		const kept = sessionDrafts.get(target);
		const replaced = !!kept && kept.file !== undefined && kept.file !== file;
		const draft = replaced ? undefined : kept;
		const input = section.createEl('textarea', { cls: 'saga-ted-body', attr: { 'aria-label': 'Notes', rows: '6', 'data-field': 'body', placeholder: 'What happened, in more detail.' } });
		input.value = draft?.value ?? body;
		input.dataset.value = body;
		if (kept && replaced) {
			// Written for an earlier note at this path: readable, never saved here, and the field waits until it is gone.
			input.disabled = true;
			const warning = section.createDiv({ cls: 'saga-ted-note is-warning', text: 'Your unsaved notes were written for an earlier note at this path, so they cannot be saved here.' });
			const text = section.createEl('textarea', { cls: 'saga-ted-body', attr: { 'aria-label': 'Unsaved notes', rows: '4', readonly: '' } });
			text.value = kept.value;
			this.draftAction(warning.createDiv('saga-ted-draft-actions'), DRAFT_DISCARD_LABEL, () => { sessionDrafts.discard(target); this.schedule(true); }, 'x');
			return;
		}
		const write = (text: string, expected: string, attempt?: number) => {
			input.disabled = true;
			this.writes = this.writes.then(async () => {
				try {
					await updateTimelineEventBody(this.app, this.plugin.loreLinker.documents, file, text, expected);
					input.dataset.value = text;
					if (attempt !== undefined) sessionDrafts.resolve(target, attempt);
				} catch (error) {
					new Notice(message(error));
					sessionDrafts.refuse(target, text, expected, message(error), { attempt, file });
					this.forced = true;
				} finally {
					input.disabled = false;
					this.schedule();
				}
			});
		};
		if (draft) {
			const warning = section.createDiv({ cls: 'saga-ted-note is-warning', text: `Not saved: ${draft.message}` });
			warning.createDiv({ cls: 'saga-ted-draft-saved', text: `Saved notes: ${body.trim() ? body : '(empty)'}` });
			const actions = warning.createDiv('saga-ted-draft-actions');
			this.draftAction(actions, DRAFT_SAVE_LABEL, () => write(input.value, body, sessionDrafts.edit(target, input.value) ?? undefined), 'save', true);
			this.draftAction(actions, DRAFT_USE_SAVED_LABEL, () => { sessionDrafts.discard(target); this.schedule(true); }, 'rotate-ccw');
		}
		// A kept draft follows the author's edits; leaving the field writes it only when there is no kept draft.
		input.addEventListener('input', () => { sessionDrafts.edit(target, input.value); });
		input.addEventListener('change', () => {
			if (sessionDrafts.get(target)) return;
			const text = input.value, expected = input.dataset.value ?? '';
			if (text !== expected) write(text, expected);
		});
	}

	/** Draft recovery in the flat action family, with Plot's names and icons (R-13, D-04). */
	private draftAction(parent: HTMLElement, label: string, action: () => void, icon: string, accent = false): void {
		actionButton(parent, { text: label, icon, accent }).addEventListener('click', action);
	}

	private footer(parent: HTMLElement, file: TFile): void {
		const footer = parent.createDiv('saga-ted-footer');
		const when = (time: number) => new Date(time).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
		const meta = footer.createDiv('saga-ted-meta');
		for (const [label, time] of [['Created', file.stat.ctime], ['Updated', file.stat.mtime]] as const) {
			meta.createSpan({ cls: 'saga-ted-meta-label', text: label });
			meta.createSpan({ text: when(time) });
		}
		const open = footer.createEl('button', { cls: 'saga-ted-open', attr: { type: 'button' } });
		setIcon(open.createSpan({ attr: { 'aria-hidden': 'true' } }), 'file-text');
		open.createSpan({ text: 'Open note' });
		this.openButton(open, file.path);
	}

	/**
	 * The Plotlines and Threads of the event's Scene, from Planning's own scene indexes (the Plotline membership and
	 * the Thread index, the same data as the Timeline's chip filters). Planning indexes only the active project.
	 */
	private storylines(projectId: string, scene: string | null): { plotlines: StorylineChip[]; threads: StorylineChip[] } | string {
		if (!scene) return 'This event has no scene, so it has no plotlines or threads.';
		if (this.plugin.getActiveProject()?.id !== projectId) return 'Switch to this event\'s project to see its plotlines and threads.';
		const planning = this.plugin.planning;
		const chips = (ids: readonly string[], records: readonly { id: string; name: string; path: string; color: string | null }[], fallback: string | null) =>
			ids.flatMap(id => records.filter(record => record.id === id)).map(record => ({ name: record.name, path: record.path, color: record.color ?? fallback }));
		return { plotlines: chips(planning.scenePlotlineIds(scene), planning.plotlines, null),
			threads: chips(planning.sceneThreadIds(scene), planning.threads, PLANNING_COLORS.thread) };
	}

	/** Read-only: pills open the Plotline/Thread note; membership is edited in Plot or Planning. */
	private storylineRows(parent: HTMLElement, context: EventContext, item: TimelineEventItem): void {
		const scene = item.scene?.path ?? null;
		const storylines = this.storylines(context.project.id, scene);
		this.storylineScene = { projectId: context.project.id, scene };
		this.storylineKey = JSON.stringify(storylines);
		const section = parent.createDiv({ cls: 'saga-ted-storylines', attr: { 'aria-label': 'Plotlines and threads of the event\'s scene' } });
		if (typeof storylines === 'string') { section.createDiv({ cls: 'saga-ted-note', text: storylines }); return; }
		for (const [label, icon, chips] of [['Plotlines', 'route', storylines.plotlines], ['Threads', 'waypoints', storylines.threads]] as const) {
			const value = this.row(section, label, icon, true);
			if (!chips.length) { value.createDiv({ cls: 'saga-ted-empty', text: 'None' }); continue; }
			const pills = value.createDiv('saga-ted-pills');
			for (const chip of chips) {
				const pill = pills.createEl('button', { cls: 'saga-ted-pill saga-ted-storyline', attr: { type: 'button', title: chip.path } });
				const dot = pill.createSpan({ cls: `saga-ted-storyline-dot${chip.color ? '' : ' is-uncolored'}`, attr: { 'aria-hidden': 'true' } });
				if (chip.color) dot.setCssProps({ '--saga-ted-color': chip.color });
				pill.createSpan({ cls: 'saga-ted-pill-label', text: chip.name });
				this.openButton(pill, chip.path, context.file.path);
			}
		}
	}

	// ── Controls ─────────────────────────────────────────────────────────────

	private textInput(parent: HTMLElement, label: string, field: string, value: string, placeholder: string): HTMLInputElement {
		const input = parent.createEl('input', { cls: 'saga-ted-input', type: 'text', attr: { 'aria-label': label, placeholder, 'data-field': field } });
		input.value = value; input.dataset.value = value;
		input.addEventListener('keydown', event => {
			if (event.isComposing) return;
			if (event.key === 'Enter') { event.preventDefault(); input.blur(); }
			else if (event.key === 'Escape') { event.preventDefault(); input.value = input.dataset.value ?? ''; input.blur(); }
		});
		return input;
	}

	private searchInput(parent: HTMLElement, label: string, field?: string): HTMLInputElement {
		return parent.createEl('input', { cls: 'saga-ted-input saga-ted-search', type: 'search', attr: {
			placeholder: label, 'aria-label': label, autocomplete: 'off', ...(field ? { 'data-field': field } : {}) } });
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, action?: () => void): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'clickable-icon saga-ted-icon-button', attr: { type: 'button', 'aria-label': label, title: label } });
		setIcon(button, icon);
		if (action) button.addEventListener('click', action);
		return button;
	}

	/**
	 * Click reveals the note where it is already open, else opens it in a new tab, so the Timeline Base's own tab is
	 * never replaced; middle-click always opens a new tab.
	 */
	private openButton(control: HTMLElement, path: string, sourcePath = ''): void {
		this.bindOpen(control, newTab => void this.openNote(path, sourcePath, newTab).catch(error => new Notice(message(error))));
	}

	private async openNote(path: string, sourcePath: string, newTab: boolean): Promise<void> {
		const existing = newTab ? undefined : this.app.workspace.getLeavesOfType('markdown')
			.find(leaf => (leaf.view as { file?: TFile | null }).file?.path === path);
		if (existing) { void this.app.workspace.revealLeaf(existing); this.app.workspace.setActiveLeaf(existing, { focus: true }); return; }
		await this.app.workspace.openLinkText(path, sourcePath, 'tab');
	}

	private bindOpen(control: HTMLElement, open: (newTab: boolean) => void): void {
		control.addEventListener('click', () => open(false));
		control.addEventListener('mousedown', event => { if (event.button === 1) event.preventDefault(); });
		control.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); open(true); } });
	}
}
