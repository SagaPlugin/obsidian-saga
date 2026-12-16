import { Modal, Notice, requireApiVersion, setIcon, Setting, setTooltip, type App, type ButtonComponent, type TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import { KnowledgeEventSection } from '../../planning/knowledge/knowledge-event-section';
import type { EventKnowledgeEntry } from '../../planning/knowledge/knowledge-authoring';
import { reviewKnowledgeRecovery } from '../../planning/knowledge/knowledge-repair';
import { RelationshipEventStaging } from '../../lore/relationships/relationship-event-staging';
import type { LoreCandidate } from '../../lore/lore-index';
import { filterPlotLoreCandidates, rankMentionedCandidates, sceneMentionedLore } from '../../planning/plot-panel-model';
import { effectiveTimelineCategories, timelineCategoryOwner } from '../../core/projects';
import { bindSearchDropdown } from '../../shared/search-dropdown';
import type { TimelineCategory } from '../timeline-categories';
import { renderTimelineCategoryIcon, TimelineCategoryModal } from '../timeline-category-modal';
import { eventHistoryChoices, eventHistoryOwner, prepareEventLoreStates, type EventHistoryDraft } from '../../lore/history/editing/lore-history-events';
import { renderEventStateChoices } from '../../lore/history/ui/lore-history-event-modal';
import {
	createTimelineEvent,
	isManuscriptInvocation,
	manuscriptFolderLabel,
	manuscriptFolderPaths,
	manuscriptSceneDetail,
	manuscriptScenePaths,
	timelineChapterFolder,
	timelineChapterNumber,
	timelineDateRangeIssue,
	timelineEventDialogDefaults,
	timelineEventValues,
	type TimelineEventDialogState,
	type TimelineEventSource,
} from './timeline-event';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { createOrderedScene } from '../../planning/scenes/planning-scene-files';
import { addSceneDestinationField } from '../../planning/scenes/planning-add-scene-modal';
import { timelineCalendarsRelevant } from '../calendar/calendar-chronology';
import { calendarRefKey, type CalendarRef, type CompiledCalendar } from '../calendar/calendar-model';
import { calendarDefinitionIndex, resolveCalendarAuthoring } from '../calendar/calendar-settings';
import { calendarRangeIssue } from '../calendar/calendar-event-facts';
import { customCalendarScale } from '../calendar/calendar-conversion';
import { formatCalendarDate, parseCalendarDateTokens } from '../calendar/calendar-arithmetic';
import { calendarHasTime, renderCalendarDateFields, renderTimeField } from '../calendar/calendar-date-fields';

/** Effective-lore-index notes of one type, sorted like the Plot panel's lore pickers. */
function loreChoices(plugin: SagaPlugin, type: 'character' | 'location'): LoreCandidate[] {
	return filterPlotLoreCandidates(plugin.loreIndex.all(), type, plugin.getActiveLoreCatalog?.())
		.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
}

/** A scene's Binder title: its filename without the `.md` extension or the order prefix. */
function sceneTitle(path: string): string {
	const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
	return stripBinderOrderPrefix(name) || name;
}

export class TimelineEventModal extends Modal {
	private state: TimelineEventDialogState;
	private creating = false;
	private closed = false;
	private selectedStates = new Set<string>();
	private historySection?: HTMLElement;
	private historyStatus?: HTMLElement;
	private historySummary?: HTMLElement;
	private historyDraft: EventHistoryDraft | null = null;
	private knowledgeSection?: KnowledgeEventSection;
	/** Relationship changes staged for this Event, saved once it exists. */
	private relationshipStaging?: RelationshipEventStaging;
	private knowledgeDraft?: Awaited<ReturnType<SagaPlugin['knowledge']['prepareEvent']>>;
	private preparedInputs = '';
	private failure?: HTMLElement;
	/** The Time row, hidden while Duration is checked (absent when the calendar has no times). */
	private timeRow?: HTMLElement;

	constructor(app: App, private plugin: SagaPlugin, private invocation: TimelineEventSource, private incoming?: EventKnowledgeEntry) {
		super(app);
		// From the manuscript, the invoking note is the event's Scene; it is linked, not chosen. From a Timeline,
		// Scene is optional and chosen in the dialog.
		this.state = isManuscriptInvocation(invocation)
			? timelineEventDialogDefaults(invocation.selection, { scene: invocation.sourcePath })
			: timelineEventDialogDefaults('');
	}

	onOpen(): void {
		this.closed = false;
		this.modalEl.addClass('saga-timeline-event-modal');
		this.titleEl.setText('Add timeline event');
		const invocation = this.invocation;
		if (isManuscriptInvocation(invocation)) {
			// Scene and Chapter are automatic and not shown; a wrong value is corrected in the note or a native Base.
			const root = this.plugin.getActiveManuscriptRoot();
			const chapter = root === null ? null : timelineChapterNumber(root, invocation.sourcePath, manuscriptScenePaths(this.app, root));
			if (chapter !== null && !this.state.chapter) this.state.chapter = String(chapter);
		} else {
			// A Series Timeline can show other books; the Event always goes to the active project.
			const project = this.plugin.getActiveProject();
			if (project) this.contentEl.createEl('p', { cls: 'saga-timeline-event-project', text: `Adds the event to ${project.name}.` });
		}
		new Setting(this.contentEl).setName('Title').setDesc('What happened. Also the event-note filename.').addText(text => text
			.setValue(this.state.title).setPlaceholder('Event title').onChange(value => { this.state.title = value; }));
		this.dateTimeSettings();
		this.numberSetting('Event order', 'Orders events that share a date and time. Optional.', 'groupOrder');
		if (!isManuscriptInvocation(invocation)) this.sceneSetting();
		this.categorySetting();
		this.charactersSetting();
		this.locationSetting();
		// The optional additions read as ordinary rows of this dialog: name and live summary left, choices right.
		const states = new Setting(this.contentEl).setName('New lore states');
		states.settingEl.addClass('saga-event-optional');
		this.historySummary = states.descEl;
		this.historySection = states.controlEl.createDiv('saga-event-history-choices');
		this.renderHistoryChoices();
		this.historyStatus = states.infoEl.createDiv({ cls: 'setting-item-description', attr: { role: 'status' } });
		void this.refreshHistoryStatus();
		// Relationship changes follow New lore states: both record Lore facts at this Event.
		if (this.plugin.relationships) {
			this.relationshipStaging = new RelationshipEventStaging(this.plugin, invocation.projectId,
				() => !this.closed && this.plugin.settings.activeProjectId === invocation.projectId,
				() => [this.state.location, ...this.state.characters].filter(Boolean));
			this.relationshipStaging.mount(this.contentEl);
		}
		if (this.plugin.knowledge) {
			this.knowledgeSection = new KnowledgeEventSection(this.plugin, invocation.projectId,
				() => !this.closed && this.plugin.settings.activeProjectId === invocation.projectId,
				() => ({scene:this.state.scene, characters:this.state.characters}), this.incoming);
			this.knowledgeSection.mount(this.contentEl);
			this.failure = this.contentEl.createDiv({cls:'saga-knowledge-issue',attr:{role:'status'}});
		}
		const noteBody = new Setting(this.contentEl).setName('Note body').setDesc('Longer detail, written below the event properties.')
			.addTextArea(text => text.setValue(this.state.body).onChange(value => { this.state.body = value; }));
		noteBody.settingEl.addClass('saga-timeline-event-body');
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setCta().setButtonText('Create event').onClick(() => { void this.submit(button); }));
	}

	onClose(): void { this.closed = true; this.contentEl.empty(); }

	/** A calendar revision from current settings and the archive (null when unknown or ambiguous). */
	private resolveCalendar(ref: CalendarRef): CompiledCalendar | null {
		const resolved = calendarDefinitionIndex(this.plugin.settings).resolve(ref);
		return resolved.ok ? resolved.entry.calendar : null;
	}
	private calendarForKey(key: string): CompiledCalendar | null {
		const at = key.lastIndexOf('@');
		return at > 0 ? this.resolveCalendar({ id: key.slice(0, at), revision: Number(key.slice(at + 1)) }) : null;
	}

	/**
	 * Date and Time. Standard dates keep the native date picker. Time is a searchable list of the defined times of
	 * day (owner request, for Standard and custom dates alike), and any other text can still be used as typed. A
	 * project whose new events use a custom calendar enters Date per division with controls that
	 * only offer valid values; the calendar is the one chosen in Settings, with no choice here (owner decision). An
	 * unavailable custom calendar is never silently replaced: the dialog explains it and refuses creation until it is
	 * repaired in Settings.
	 */
	private dateTimeSettings(): void {
		const authoring = resolveCalendarAuthoring(this.plugin.settings, this.invocation.projectId);
		if (authoring.status === 'unavailable') {
			this.state.calendarChoice = '';
			const warning = new Setting(this.contentEl).setName('Date').setDesc(`${authoring.message} Events can be added once it is repaired in Settings.`);
			warning.descEl.addClass('mod-warning');
			return;
		}
		if (authoring.status !== 'custom') {
			// Standard: the original controls, directly in the dialog; the End date follows Date for a duration.
			let showRange = () => {};
			const date = new Setting(this.contentEl).setName('Date').setDesc('Date property. Optional.').addText(text => {
				text.inputEl.type = 'date';
				text.setValue(this.state.date).onChange(value => { this.state.date = value; showRange(); });
			});
			const end = new Setting(this.contentEl).setName('End date').setDesc('The day the duration ends; it lasts to the end of that day.').addText(text => {
				text.inputEl.type = 'date';
				text.setValue(this.state.endDate ?? '').onChange(value => { this.state.endDate = value; showRange(); });
			});
			// The row's own validation message, as for Date: the range is refused at creation until it is fixed.
			const issue = end.descEl.createDiv({ cls: 'saga-calendar-date-label mod-warning', attr: { role: 'status' } });
			showRange = () => { issue.setText(this.state.duration ? timelineDateRangeIssue(this.state.date, this.state.endDate ?? '') ?? '' : ''); };
			this.timeSetting(this.contentEl, null);
			this.durationChoice(date, end, () => showRange());
			return;
		}
		const calendar = authoring.calendar;
		this.state.calendarChoice = calendarRefKey(calendar.ref);
		this.state.calendarTokens ??= [];
		const date = new Setting(this.contentEl).setName('Date').setDesc(`${calendar.name}. Stop early for a whole period. Optional.`);
		date.settingEl.addClass('saga-timeline-event-calendar-date');
		const label = date.descEl.createDiv('saga-calendar-date-label');
		const showLabel = () => {
			const parsed = parseCalendarDateTokens(calendar, this.state.calendarTokens ?? []);
			label.setText(!parsed.ok ? parsed.issue.message : parsed.interval ? formatCalendarDate(calendar, parsed.interval.parts) : 'No date');
			label.toggleClass('mod-warning', !parsed.ok);
		};
		// A duration's End date, on the same calendar: from the date's start to the end's end.
		this.state.calendarEndTokens ??= [];
		const end = new Setting(this.contentEl).setName('End date').setDesc(`${calendar.name}. The duration lasts to the end of this date.`);
		end.settingEl.addClass('saga-timeline-event-calendar-date');
		const endLabel = end.descEl.createDiv({ cls: 'saga-calendar-date-label', attr: { role: 'status' } });
		const showEnd = () => {
			const tokens = this.state.calendarEndTokens ?? [];
			const parsed = parseCalendarDateTokens(calendar, tokens), start = parseCalendarDateTokens(calendar, this.state.calendarTokens ?? []);
			const issue = !parsed.ok ? parsed.issue.message : calendarRangeIssue(start.ok ? start.interval : null, parsed.interval);
			endLabel.setText(issue ?? (parsed.ok && parsed.interval ? formatCalendarDate(calendar, parsed.interval.parts) : 'No end date yet'));
			endLabel.toggleClass('mod-warning', !!issue);
		};
		renderCalendarDateFields(date.controlEl, customCalendarScale(calendar), this.state.calendarTokens, tokens => { this.state.calendarTokens = tokens; showLabel(); showEnd(); });
		renderCalendarDateFields(end.controlEl, customCalendarScale(calendar), this.state.calendarEndTokens, tokens => { this.state.calendarEndTokens = tokens; showEnd(); });
		showLabel();
		this.timeSetting(this.contentEl, calendar);
		this.durationChoice(date, end, showEnd);
	}

	/**
	 * The Duration checkbox at the end of the Date row, so the dialog stays compact for moments: checking it shows the
	 * End date row and hides Time (a duration spans whole periods and has no Time); clearing it ignores the End date.
	 */
	private durationChoice(date: Setting, end: Setting, refresh: () => void): void {
		const time = this.timeRow;
		this.state.duration ??= !!(this.state.endDate?.trim() || this.state.calendarEndTokens?.length);
		const label = date.controlEl.createEl('label', { cls: 'saga-timeline-event-duration' });
		const box = label.createEl('input', { type: 'checkbox' });
		label.createSpan({ text: 'Duration' });
		setTooltip(label, 'The event lasts from Date to an End date');
		box.checked = this.state.duration;
		const show = () => { end.settingEl.toggle(!!this.state.duration); time?.toggle(!this.state.duration); refresh(); };
		box.addEventListener('change', () => { this.state.duration = box.checked; show(); });
		show();
	}

	/**
	 * Time: the defined times as a searchable list, read in the date's calendar (null = Standard). A custom calendar
	 * without phases or a clock has no Time, so the field is not shown.
	 */
	private timeSetting(parent: HTMLElement, calendar: CompiledCalendar | null): void {
		if (calendar && !calendarHasTime(calendar)) return;
		const setting = new Setting(parent).setName('Time').setDesc(calendar
			? `A ${[calendar.phases.length ? 'phase' : '', calendar.clock.length ? 'clock time' : ''].filter(Boolean).join(' or ')} of ${calendar.name}. Optional.`
			: 'A time of day or hour, or your own text. Optional.');
		setting.settingEl.addClass('saga-timeline-event-time');
		renderTimeField(setting.controlEl, calendar, this.state.time, value => { this.state.time = value; }, 'event');
		this.timeRow = setting.settingEl;
	}

	private renderHistoryChoices(): void {
		if (this.historySection) renderEventStateChoices(this.historySection, eventHistoryChoices(this.plugin, this.state.characters, this.state.location), this.selectedStates, this.historySummary);
	}
	private async refreshHistoryStatus(): Promise<void> {
		let owner;
		try { owner = eventHistoryOwner(this.plugin); } catch { return; }
		try {
			const records = await this.plugin.loreHistory.transactions.records(owner.folder, owner);
			if (this.closed || !this.historyStatus) return;
			this.historyStatus.empty();
			if (records.some(entry => 'participants' in entry.record)) {
				this.historyStatus.createEl('p', { text: 'Unfinished event/lore operation. Review repair before creating states.' });
				const repair = this.historyStatus.createEl('button', { text: 'Repair event/lore operation', attr: { type: 'button' } });
				repair.addEventListener('click', () => this.plugin.historyUI.repairEvent(owner));
			}
		} catch (error) { if (!this.closed) this.historyStatus?.setText(error instanceof Error ? error.message : String(error)); }
	}

	/**
	 * The Plot lore pickers' scene-mention relevance, for the event's Scene (the invoking manuscript note, or the
	 * Scene chosen from a Timeline): lore it links ranks first with the same indicator. Read from the link cache
	 * each time a list opens; ranking/presentation only. Without a Scene nothing is ranked.
	 */
	private rankedBySceneMentions(candidates: readonly LoreCandidate[]) {
		return rankMentionedCandidates(candidates, this.state.scene
			? sceneMentionedLore(this.app.metadataCache, this.state.scene, this.plugin.getActiveLoreTypeProperties()) : new Set<string>());
	}

	/** The active manuscript's scenes in Binder order (bounded to its root), titled without order prefixes, each with its folder. */
	private sceneChoices(): { title: string; path: string; detail: string }[] {
		const root = this.plugin.getActiveManuscriptRoot();
		return root === null ? [] : manuscriptScenePaths(this.app, root).map(path => ({ path, title: sceneTitle(path), detail: manuscriptSceneDetail(root, path) }));
	}

	/**
	 * Timeline entry only: an optional searchable single-select over the active manuscript's scenes, filled like
	 * Location. Chapter is not shown; it is derived from the chosen Scene at creation. **Add scene** creates a new
	 * empty scene in a chosen manuscript folder and selects it.
	 */
	private sceneSetting(): void {
		const setting = new Setting(this.contentEl).setName('Scene').setDesc('Manuscript scene, stored as a link; the chapter follows from it. Optional.');
		setting.settingEl.addClass('saga-timeline-event-lore');
		const control = setting.controlEl.createDiv('saga-timeline-event-lore-control saga-timeline-event-single');
		const field = control.createDiv('saga-timeline-event-single-field');
		const input = this.searchInput(field, 'Search scenes');
		const select = (path: string): void => {
			this.state.scene = path; input.value = path ? sceneTitle(path) : ''; clear.hidden = !path;
		};
		const clear = this.iconButton(field, 'x', 'Clear scene', () => { select(''); input.focus(); });
		// Editing the text away from the chosen scene clears the choice; only a picked scene is ever stored.
		input.addEventListener('input', () => {
			if (this.state.scene && input.value !== sceneTitle(this.state.scene)) { this.state.scene = ''; clear.hidden = true; }
		});
		const add = field.createEl('button', { cls: 'saga-timeline-event-add-scene', text: 'Add scene', attr: { type: 'button' } });
		add.addEventListener('click', () => this.addScene(file => select(file.path)));
		bindSearchDropdown(control, input, 'timeline-scene', () => this.sceneChoices(), candidate => select(candidate.path));
		select('');
	}

	/**
	 * Names a new empty scene and its destination folder in the active manuscript, then creates it through the
	 * Binder's ordered scene creation, so Binder, manuscript, Planning and Timeline pick it up from the vault event
	 * like any Binder **New scene**.
	 */
	private addScene(chosen: (file: TFile) => void): void {
		const projectId = this.invocation.projectId, root = this.plugin.getActiveManuscriptRoot();
		const folders = root === null ? [] : manuscriptFolderPaths(this.app, root);
		if (root === null || !folders.length) { new Notice('The active project has no manuscript folder for a new scene.'); return; }
		// Default: the chosen scene's Chapter folder, else the last scene's folder, else the manuscript root.
		const scenes = manuscriptScenePaths(this.app, root);
		const near = this.state.scene || scenes[scenes.length - 1] || '';
		const preferred = near ? timelineChapterFolder(root, near) : null;
		let folder = preferred && folders.includes(preferred) ? preferred : folders[0]!;
		let title = '';
		const modal = new Modal(this.app);
		// Shares the Add scene dialogs' searchable destination field and its presentation.
		modal.modalEl.addClass('saga-timeline-event-add-scene-modal');
		modal.modalEl.addClass('saga-add-scene-modal');
		modal.titleEl.setText('Add scene');
		new Setting(modal.contentEl).setName('Title').setDesc('The new scene’s title.').addText(text => {
			text.setPlaceholder('Scene title').onChange(value => { title = value; });
			text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); void create(); } });
		});
		const destination = addSceneDestinationField(new Setting(modal.contentEl).setName('Folder').setDesc('Where the scene goes in the manuscript.'), {
			key: 'timeline-add-scene-folder', label: 'Folder', placeholder: 'Search folders',
			destinations: folders.map(path => ({ path, title: manuscriptFolderLabel(root, path) })),
			value: () => folder, choose: path => { folder = path; },
		});
		modal.onClose = () => { destination.dispose(); modal.contentEl.empty(); };
		let creating = false;
		let submit: ButtonComponent | undefined;
		const create = async (): Promise<void> => {
			if (creating) return;
			// The project or manuscript may have changed while this dialog was open; never create elsewhere.
			if (this.plugin.getActiveProject()?.id !== projectId || this.plugin.getActiveManuscriptRoot() !== root
				|| !manuscriptFolderPaths(this.app, root).includes(folder)) {
				new Notice('The project or manuscript changed. Try again.'); modal.close(); return;
			}
			creating = true; submit?.setDisabled(true);
			try {
				const file = await createOrderedScene(this.app, folder, title);
				modal.close();
				if (!this.closed) chosen(file);
			} catch (error) {
				new Notice(error instanceof Error ? error.message : 'Could not create the scene.');
				creating = false; submit?.setDisabled(false);
			}
		};
		new Setting(modal.contentEl)
			.addButton(button => button.setButtonText('Cancel').onClick(() => modal.close()))
			.addButton(button => { submit = button; button.setCta().setButtonText('Add scene').onClick(() => { void create(); }); });
		modal.open();
	}

	/** The invoking project's effective category catalog (Series-owned for members), read fresh each time. */
	private categories(): TimelineCategory[] { return effectiveTimelineCategories(this.plugin.settings, this.invocation.projectId); }

	/**
	 * Searchable single-select of Timeline categories, filled like Location, with the chosen category's icon in
	 * front. **+ New category** creates one in the owning catalog at once and selects it; cancelling the event
	 * afterwards keeps the category.
	 */
	private categorySetting(): void {
		const setting = new Setting(this.contentEl).setName('Category').setDesc('Timeline category. Optional.');
		setting.settingEl.addClass('saga-timeline-event-lore');
		const control = setting.controlEl.createDiv('saga-timeline-event-lore-control saga-timeline-event-single');
		const field = control.createDiv('saga-timeline-event-single-field');
		const icon = field.createSpan('saga-timeline-event-category-icon');
		const input = this.searchInput(field, 'Search categories');
		let selectedName = '';
		const select = (category: TimelineCategory | null): void => {
			this.state.category = category?.id ?? '';
			selectedName = category?.name ?? '';
			input.value = selectedName;
			clear.hidden = !category;
			icon.empty();
			if (category) renderTimelineCategoryIcon(icon, category);
			icon.hidden = !category;
		};
		const clear = this.iconButton(field, 'x', 'Clear category', () => { select(null); input.focus(); });
		// Editing the text away from the chosen category clears the choice; only a picked category is ever stored.
		input.addEventListener('input', () => {
			if (this.state.category && input.value !== selectedName) { this.state.category = ''; selectedName = ''; clear.hidden = true; icon.hidden = true; }
		});
		bindSearchDropdown(control, input, 'timeline-category', () => this.categories().map(category => ({
			title: category.name, path: category.name, category, icon: { icon: category.icon, ...(category.color ? { color: category.color } : {}) },
		})), candidate => select(candidate.category), { label: 'New category', action: () => this.newCategory(input.value, select) });
		select(null);
	}

	private newCategory(entered: string, select: (category: TimelineCategory) => void): void {
		const owner = timelineCategoryOwner(this.plugin.settings, this.invocation.projectId);
		if (!owner) { new Notice('Timeline categories are unavailable for this project.'); return; }
		const name = this.categories().some(category => category.name.toLocaleLowerCase() === entered.trim().toLocaleLowerCase()) ? '' : entered.trim();
		new TimelineCategoryModal(this.app, 'create', { name }, async input => {
			select(await this.plugin.addTimelineCategory(owner, input));
		}).open();
	}

	/** Searchable multi-select of Character Lore notes: removable pills above a search field. */
	private charactersSetting(): void {
		const setting = new Setting(this.contentEl).setName('Characters').setDesc('Character lore notes, stored as links. Optional.');
		setting.settingEl.addClass('saga-timeline-event-lore');
		const control = setting.controlEl.createDiv('saga-timeline-event-lore-control');
		const all = loreChoices(this.plugin, 'character');
		const render = (focus: boolean): void => {
			control.empty();
			const pills = control.createDiv('saga-timeline-event-pills');
			for (const path of this.state.characters) {
				const candidate = all.find(entry => entry.path === path);
				const pill = pills.createDiv({ cls: 'saga-timeline-event-pill', attr: { title: path } });
				pill.createSpan({ cls: 'saga-timeline-event-pill-label', text: candidate?.title ?? path });
				this.iconButton(pill, 'x', `Remove ${candidate?.title ?? path}`, () => {
					this.state.characters = this.state.characters.filter(entry => entry !== path);
					this.renderHistoryChoices();
					render(true);
				});
			}
			pills.toggleClass('is-empty', !this.state.characters.length);
			const input = this.searchInput(control, 'Search characters');
			const selected = new Set(this.state.characters);
			bindSearchDropdown(control, input, 'timeline-characters', () => this.rankedBySceneMentions(all.filter(entry => !selected.has(entry.path))), candidate => {
				this.state.characters = [...this.state.characters, candidate.path];
				this.renderHistoryChoices();
				render(true);
			});
			if (focus) input.focus();
		};
		render(false);
	}

	/** Searchable single-select of Location Lore notes; the choice populates the field itself, like POV character. */
	private locationSetting(): void {
		const setting = new Setting(this.contentEl).setName('Location').setDesc('Location lore note, stored as a link. Optional.');
		setting.settingEl.addClass('saga-timeline-event-lore');
		const control = setting.controlEl.createDiv('saga-timeline-event-lore-control saga-timeline-event-single');
		const all = loreChoices(this.plugin, 'location');
		const titleOf = (path: string) => all.find(entry => entry.path === path)?.title ?? path;
		const field = control.createDiv('saga-timeline-event-single-field');
		const input = this.searchInput(field, 'Search locations');
		input.value = this.state.location ? titleOf(this.state.location) : '';
		const clear = this.iconButton(field, 'x', 'Clear location', () => {
			this.state.location = ''; input.value = ''; clear.hidden = true; input.focus(); this.renderHistoryChoices();
		});
		clear.hidden = !this.state.location;
		// Editing the text away from the chosen note clears the choice; only a picked note is ever stored.
		input.addEventListener('input', () => {
			if (this.state.location && input.value !== titleOf(this.state.location)) { this.state.location = ''; clear.hidden = true; this.renderHistoryChoices(); }
		});
		bindSearchDropdown(control, input, 'timeline-location', () => this.rankedBySceneMentions(all), candidate => {
			this.state.location = candidate.path; input.value = candidate.title; clear.hidden = false;
			this.renderHistoryChoices();
		});
	}

	private searchInput(parent: HTMLElement, label: string): HTMLInputElement {
		const input = parent.createEl('input', { cls: 'saga-timeline-event-search', type: 'search',
			attr: { placeholder: label, 'aria-label': label, autocomplete: 'off' } });
		// Escape closes an open result list first rather than the whole dialog.
		input.addEventListener('keydown', event => {
			if (event.key === 'Escape' && input.getAttribute('aria-expanded') === 'true') event.stopPropagation();
		});
		return input;
	}

	private iconButton(parent: HTMLElement, icon: string, label: string, action: () => void): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'clickable-icon saga-timeline-event-icon', attr: { type: 'button', 'aria-label': label, title: label } });
		setIcon(button, icon);
		button.addEventListener('click', action);
		return button;
	}

	private numberSetting(name: string, description: string, key: 'chapter' | 'groupOrder'): void {
		new Setting(this.contentEl).setName(name).setDesc(description).addText(text => {
			text.inputEl.type = 'number'; text.inputEl.step = 'any';
			text.setValue(this.state[key]).onChange(value => { this.state[key] = value; });
		});
	}

	/**
	 * The Event was created but its staged relationship changes were not saved. The dialog no longer offers to create it
	 * again: it names the Event and the changes, with **Retry relationship changes**; closing leaves them unsaved, to record
	 * from the Event's details.
	 */
	private relationshipsNotSaved(file: TFile, error: unknown): void {
		const staging = this.relationshipStaging!;
		this.contentEl.inert = false; this.contentEl.empty();
		this.titleEl.setText('Timeline event created');
		this.contentEl.createEl('p', { text: `Created ${file.path}, but its relationship changes were not saved.` });
		const reason = this.contentEl.createDiv({ cls: 'saga-knowledge-issue', attr: { role: 'status' }, text: error instanceof Error ? error.message : String(error) });
		const list = this.contentEl.createEl('ul', { cls: 'saga-timeline-event-unsaved' });
		for (const entry of staging.entries) list.createEl('li', { text: entry.label });
		let saving = false;
		new Setting(this.contentEl)
			.addButton(button => button.setButtonText('Close').onClick(() => {
				new Notice('The relationship changes were not saved. Record them from the event’s details.'); this.close();
			}))
			.addButton(button => button.setCta().setButtonText('Retry relationship changes').onClick(async () => {
				if (saving) return;
				saving = true; button.setDisabled(true);
				try { await staging.save(file); new Notice(`Timeline event created: ${file.path}`); this.close(); }
				catch (retry) { reason.setText(retry instanceof Error ? retry.message : String(retry)); }
				finally { saving = false; button.setDisabled(false); }
			}));
	}

	private async submit(button: { setDisabled(disabled: boolean): unknown }): Promise<void> {
		if (this.creating) return;
		this.creating = true; button.setDisabled(true);
		this.failure?.empty();
		try {
			// Pending authored operations also protect an unpublished Event from a
			// second ordinary create with the same destination and different identity.
			if (!this.historyDraft && !this.knowledgeDraft) {
				let owner;
				try { owner = eventHistoryOwner(this.plugin); } catch { /* History is optional for ordinary Events. */ }
				if (owner) await this.plugin.loreHistory.transactions.assertAvailable(owner.folder, owner);
			}
			if (!isManuscriptInvocation(this.invocation)) {
				// Chapter follows the chosen Scene as it is now; creation re-checks both against the manuscript.
				const root = this.plugin.getActiveManuscriptRoot(), scene = this.state.scene;
				const chapter = scene && root !== null ? timelineChapterNumber(root, scene, manuscriptScenePaths(this.app, root)) : null;
				this.state.chapter = chapter === null ? '' : String(chapter);
			}
			// Staged relationship changes must still apply before anything is written.
			await this.relationshipStaging?.check();
			const values = timelineEventValues(this.state, key => this.calendarForKey(key));
			const timeline = () => ({
				project: this.plugin.getActiveProject(),
				scope: this.plugin.getActiveEffectiveTimelineScope(),
				manuscriptRoot: this.plugin.getActiveManuscriptRoot(),
				categories: this.categories(),
				eventAvailable: (path: string, operationId?: string) => this.plugin.knowledge?.eventAvailable(path, operationId),
				claimProjectFolder: () => this.plugin.claimProjectFolder(this.invocation.projectId),
				resolveCalendar: (ref: CalendarRef) => this.resolveCalendar(ref),
			});
			const options = {
				// Bases (and so a useful Timeline Base) exist from Obsidian 1.9.
				bases: requireApiVersion('1.9.0'),
				timelineView: this.plugin.timelineViewRegistered,
				knowledgeView: this.plugin.knowledgeTimelineRegistered,
				// New Bases of an owner with custom calendars also show the raw calendar columns.
				calendarColumns: timelineCalendarsRelevant(this.plugin.settings, { kind: 'project', id: this.invocation.projectId }, []),
				onBaseError: (message: string) => new Notice(message),
			};
			this.contentEl.inert = true;
			const section = this.knowledgeSection;
			const inputs = () => JSON.stringify([this.state, [...this.selectedStates], section?.signature()]);
			const signature = inputs();
			if (this.knowledgeDraft && signature !== this.preparedInputs) {
				if (!await this.knowledgeDraft.canRevise()) throw new Error('Review the previous Knowledge Event operation before changing its proposal.');
				this.knowledgeDraft = undefined;
				if (section?.entries.length && section.reviewed) section.reviewed = await this.plugin.knowledge.recheckEventLedger(section.reviewed);
			}
			const request = { kind:'create' as const, invocation:this.invocation, values, timeline, options };
			// Staged acquisitions never fall through to an ordinary or History-only Event.
			if (section?.entries.length && !section.reviewed && !this.knowledgeDraft)
				throw new Error('Knowledge is unavailable. Retry it under Add knowledge, or remove the staged acquisitions.');
			if (section?.entries.length && section.reviewed && !this.knowledgeDraft) {
				if (this.historyDraft) throw new Error('Finish or review the previous Lore state submission before adding Knowledge.');
				this.preparedInputs = signature;
				this.knowledgeDraft = await this.plugin.knowledge.prepareEvent(request, section.reviewed, section.entries.map(e => e.group), null,
					[...this.selectedStates], () => !this.closed && inputs() === signature && (!this.incoming || this.incoming.current()));
			}
			if (!this.knowledgeDraft && this.selectedStates.size && !this.historyDraft) this.historyDraft = await prepareEventLoreStates(this.plugin, request, [...this.selectedStates], () => !this.closed);
			const prepared = this.knowledgeDraft ?? this.historyDraft;
			const file = prepared ? await prepared.commit() : await createTimelineEvent(this.app, this.invocation, values, timeline, options);
			if (this.knowledgeDraft && this.incoming?.current()) this.incoming.committed();
			if (this.relationshipStaging?.entries.length) {
				// The Event exists now: its ID is read or assigned and the changes saved, as a second guarded step.
				try { await this.relationshipStaging.save(file); }
				catch (error) { this.relationshipsNotSaved(file, error); return; }
			}
			new Notice(`Timeline event created: ${file.path}`);
			this.close();
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not create the timeline event.');
			// An unattempted Knowledge proposal wrote nothing: discard it and review the staged entries against the current
			// ledger, which another surface may have changed. An attempted one is kept for its retry or repair.
			if (this.knowledgeDraft && !this.knowledgeDraft.attempted) this.knowledgeDraft = undefined;
			if (!this.knowledgeDraft && this.knowledgeSection?.entries.length) await this.knowledgeSection.reload();
			if (this.failure && (this.knowledgeDraft || this.knowledgeSection?.entries.length || this.plugin.settings.knowledgePending?.length)) {
				this.failure.setText(error instanceof Error ? error.message : 'Review this submission.');
				if (this.plugin.settings.knowledgePending?.length) this.failure.createEl('button',{text:'Review interrupted Knowledge operation'})
					.addEventListener('click',() => reviewKnowledgeRecovery(this.plugin));
			}
			this.creating = false; button.setDisabled(false);
			this.contentEl.inert = false; await this.refreshHistoryStatus();
		}
	}
}
