import { BasesView, Notice, requireApiVersion, setIcon, setTooltip, type Plugin, type QueryController } from 'obsidian';
import { MANUSCRIPT_GOALS_CHANGED } from '../core/manuscript-goals';
import { MANUSCRIPT_EXCLUSION_CHANGED } from '../manuscript/manuscript-exclusion';
import { PLOTLINE_BASE_PROJECT_KEY } from '../planning/storylines/planning-plotline-base';
import {
	characterIntersections,
	characterPresence,
	narrativeCoverage,
	manuscriptName,
	plotlineCoverage,
	povDistribution,
	promiseSpans,
	promiseSummary,
	PROJECT_STATISTICS_VIEW,
	READING_WORDS_PER_MINUTE,
	structureRows,
	threadRows,
	WORDS_PER_PAGE,
	type ChronologyStatistics,
	type GeographyStatistics,
	type HistoryStatistics,
	type PresenceMode,
	type PresenceRow,
	type StatisticsChapter,
} from '../statistics/project-statistics';
import { ProjectStatisticsSource, type ProjectStatisticsHost, type StatisticsBase, type StatisticsPlanning } from '../statistics/project-statistics-source';
import type { TimelineEventItem } from '../timeline/timeline-view-model';
import { duration, num, pct, plural, Renderer, share, span } from './statistics-renderer';
import type { RevisionBookStatistics } from '../scene-overview/revision';
import { projectScope, WritingHistoryReader, writingActivitySummary, type WritingActivitySummary } from '../writing-history/writing-history-statistics';
import { writingActivityPanel } from './writing-activity-panel';
import type { JourneyDistanceSummary } from '../maps/timeline/maps-journey-summary';
import { JOURNEY_MODES, renderJourneys, type JourneyPanelState } from './statistics-journeys';
import { calendarChoiceControl } from '../timeline/calendar/calendar-choice-control';
import type { ChronologyCalendar, TimelineCalendarOwner } from '../timeline/calendar/calendar-chronology';

type PageId = 'overview' | 'manuscript' | 'narrative' | 'lore' | 'chronology' | 'geography';
const PAGES: readonly { id: PageId; label: string; icon: string }[] = [
	{ id: 'overview', label: 'Overview', icon: 'bar-chart-3' },
	{ id: 'manuscript', label: 'Manuscript', icon: 'book-open' },
	{ id: 'narrative', label: 'Narrative', icon: 'drama' },
	{ id: 'lore', label: 'Lore', icon: 'library' },
	{ id: 'chronology', label: 'Chronology', icon: 'calendar-range' },
	{ id: 'geography', label: 'Geography', icon: 'globe' },
];
type Distribution = 'chapters' | 'acts' | 'scenes';

/** Everything one page shows, derived on demand; its JSON is the rebuild signature. */
interface PageData {
	base: StatisticsBase;
	planning?: StatisticsPlanning | null;
	events?: TimelineEventItem[];
	chronology?: ChronologyStatistics;
	/** Custom calendars: the project's display-calendar choices for the Chronology page's own control. */
	calendarChoice?: { owner: TimelineCalendarOwner; calendar: ChronologyCalendar };
	history?: HistoryStatistics | null;
	geography?: GeographyStatistics;
	mapsError?: string;
	/** Journey distances from the Maps-owned summary (Geography page); null without a Maps owner. */
	journeys?: JourneyDistanceSummary | null;
	journeysError?: string;
	/** Writing History for this project (Manuscript page); null until it has loaded. */
	writing?: WritingActivitySummary | null;
	/** Revision progress over the shown tracked scenes (Manuscript page); null without the Revision host. */
	revision?: RevisionBookStatistics | null;
}

/**
 * Registers Saga's "Project statistics" Bases view, guarded like Story structure: Obsidian < 1.10 has no Bases
 * API, and `registerBasesView` returns false when Bases is disabled. The class lives inside the guard.
 */
/** A measured extent in a custom display calendar's smallest unit (`12 Marks`), at most one decimal; never days. */
function units(count: number, unit: string): string {
	const value = Number.isInteger(count) ? count.toLocaleString() : count.toLocaleString(undefined, { maximumFractionDigits: 1 });
	return `${value} ${unit}${count === 1 || /s$/iu.test(unit) ? '' : 's'}`;
}

export function registerProjectStatisticsView(plugin: Plugin, host: ProjectStatisticsHost): boolean {
	if (requireApiVersion('1.10.0')) {
		class ProjectStatisticsView extends BasesView {
			readonly type = PROJECT_STATISTICS_VIEW;
			private readonly root: HTMLElement;
			private readonly content: HTMLElement;
			private readonly tabs: HTMLElement;
			private readonly source: ProjectStatisticsSource;
			private readonly ui: Renderer<PageId>;
			private page: PageId = 'overview';
			private presence: PresenceMode = 'assigned';
			/** Narrative time's Fictional span unit: `auto` (the measured length) or a calendar unit id; view memory only. */
			private spanUnit = 'auto';
			/** Narrative time with a chosen unit: the approximate length instead of the units touched; view memory only. */
			private spanApproximate = false;
			private distribution: Distribution = 'chapters';
			/** Geography's Journeys panel: World time or Manuscript order, and expanded characters; view memory only. */
			private readonly journeyPanel: JourneyPanelState = { mode: 'world', open: new Set() };
			private signature = '';
			private timer: number | null = null;
			private generation = 0;
			/** A change arrived while the view was hidden; derive when it is shown again. */
			private dirty = false;
			private manuscriptRoot: string | null = null;
			private writing: WritingHistoryReader | null = null;
			private readonly resize = new ResizeObserver(() => { if (this.dirty && this.root.isShown()) this.schedule(); });

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-project-statistics' });
				this.tabs = this.root.createDiv({ cls: 'saga-ps-tabs', attr: { role: 'tablist' } });
				this.content = this.root.createDiv({ cls: 'saga-ps-content' });
				this.source = new ProjectStatisticsSource(this.app, host);
				this.ui = new Renderer({
					open: (path, newTab) => { void this.app.workspace.openLinkText(path, '', newTab ? 'tab' : false); },
					chapter: folder => host.openChapter(folder),
					node: nodeId => { void host.planning.showPlanningObject(nodeId).catch(error => new Notice(error instanceof Error ? error.message : String(error))); },
					page: page => this.choose(page),
					pageLabel: page => PAGES.find(item => item.id === page)!.label,
				});
				this.renderTabs();
			}

			onload(): void {
				// Every input announces its own changes; nothing polls. Bursts are coalesced and the DOM follows the output signature.
				this.register(host.planning.subscribe(() => this.schedule()));
				const goalsChanged = () => { if (this.page === 'manuscript') this.schedule(); };
				window.addEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged));
				// Cutting or returning items changes which scenes every page describes.
				const cutChanged = () => this.schedule();
				window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, cutChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, cutChanged));
				this.register(host.subscribe(() => this.schedule()));
				this.register(host.loreIndex.subscribe(() => this.schedule()));
				this.register(host.maps.subscribe(() => { if (this.page === 'geography') this.schedule(); }));
				this.register(host.writingHistory.subscribe(() => { if (this.page === 'manuscript') this.schedule(); }));
				if (host.revision) this.register(host.revision.subscribe(() => { if (this.page === 'manuscript') this.schedule(); }));
				// Custom calendars: the Timeline's display-calendar choice places the Chronology page's dates.
				if (host.calendar) this.register(host.calendar.subscribe(() => { if (this.page === 'chronology') this.schedule(); }));
				// Geography's travel times follow the Maps owner's choice, which is the Series' for a member.
				if (host.calendar) this.register(host.calendar.subscribe(() => { if (this.page === 'geography') this.schedule(); }));
				const touched = (path: string) => { if (this.source.relevant(path, this.manuscriptRoot)) this.schedule(); };
				this.registerEvent(this.app.metadataCache.on('changed', file => touched(file.path)));
				this.registerEvent(this.app.metadataCache.on('deleted', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { touched(oldPath); touched(file.path); }));
				// A closed Canvas changed on disk: Planning announces only live ones.
				this.registerEvent(this.app.vault.on('modify', file => { if ((this.page === 'narrative' || this.page === 'overview') && file.path === host.planning.activeScope?.canvasPath) this.schedule(); }));
				this.resize.observe(this.root);
			}
			onunload(): void {
				this.resize.disconnect();
				if (this.timer !== null) window.clearTimeout(this.timer);
				this.timer = null; this.generation++;
				this.source.dispose(); this.writing?.clear(); this.writing = null; this.root.remove();
			}
			onDataUpdated(): void { this.schedule(); }

			/** Inactive (hidden) views do no work; the next show derives once. */
			private schedule(): void {
				if (!this.root.isShown()) { this.dirty = true; return; }
				if (this.timer !== null) return;
				this.timer = window.setTimeout(() => { this.timer = null; void this.render(); }, 300);
			}

			private choose(page: PageId): void {
				if (page === this.page) return;
				this.page = page; this.signature = ''; this.renderTabs(); this.content.scrollTop = 0;
				void this.render();
			}

			private renderTabs(): void {
				this.tabs.empty();
				for (const page of PAGES) {
					const tab = this.tabs.createEl('button', { cls: `saga-ps-tab${page.id === this.page ? ' is-active' : ''}`,
						attr: { type: 'button', role: 'tab', 'aria-selected': String(page.id === this.page) } });
					setIcon(tab.createSpan({ cls: 'saga-ps-tab-icon' }), page.icon);
					tab.createSpan({ text: page.label });
					tab.addEventListener('click', () => this.choose(page.id));
				}
			}

			private message(text: string): void {
				if (this.signature === text) return;
				this.signature = text; this.content.empty();
				this.content.createDiv({ cls: 'saga-ps-message', text });
			}

			/** Derives only what the shown page needs; rebuilds the DOM only when that output changed. Writes nothing. */
			private async render(): Promise<void> {
				if (!this.data) return;
				if (!this.root.isShown()) { this.dirty = true; return; }
				this.dirty = false;
				const generation = ++this.generation, page = this.page;
				const stored = this.config?.get(PLOTLINE_BASE_PROJECT_KEY);
				const projectId = typeof stored === 'string' && stored ? stored : host.activeProjectId();
				const shown = new Set(this.data.data.map(entry => entry.file.path));
				let data: PageData | null = null, failure = '';
				try {
					const base = projectId ? await this.source.base(projectId, shown, page === 'manuscript') : null;
					if (base) {
						data = { base };
						if (page === 'overview' || page === 'narrative') data.planning = await this.source.planning(base.projectId, page === 'narrative');
						if (page === 'chronology') {
							const placed = this.source.placedEvents(base);
							data.events = placed.events; data.chronology = this.source.chronology(base, placed.events, placed.calendar);
							if (placed.choice) data.calendarChoice = placed.choice;
						}
						else if (page === 'geography' || page === 'lore') data.events = this.source.events(base);
						if (page === 'chronology' || page === 'lore') data.history = await this.source.historyStatistics(data.events!);
						if (page === 'manuscript') {
							data.writing = this.writingSummary(base.projectId);
							data.revision = this.source.revision(base.projectId, host.settings().projects.find(project => project.id === base.projectId)?.name ?? '', base.core.scenes);
						}
						if (page === 'geography') {
							const locations = this.source.locations(base.projectId);
							let maps = null;
							try { maps = await this.source.mapCoverage(locations); }
							catch (error) { data.mapsError = error instanceof Error ? error.message : String(error); }
							data.geography = this.source.geography(base, locations, maps, data.events!);
							try { data.journeys = await this.source.journeys(base.projectId, this.journeyPanel.mode); }
							catch (error) { data.journeysError = error instanceof Error ? error.message : String(error); }
						}
					}
				} catch (error) { failure = error instanceof Error ? error.message : String(error); }
				if (generation !== this.generation || page !== this.page) return;
				this.manuscriptRoot = data?.base.manuscriptRoot ?? null;
				if (failure) { this.message(`Could not read the project statistics: ${failure}`); return; }
				if (!data) { this.message('This Base belongs to a Saga project that is not active. Switch to that project to see its statistics.'); return; }
				// Only Narrative shows Promises, so a Promise card's text or Title never rebuilds the Overview.
				const signed = page === 'narrative' || !data.planning ? data : { ...data, planning: { ...data.planning, promises: [], promiseProblems: [] } };
				const signature = JSON.stringify([page, this.presence, this.distribution, this.spanUnit, this.spanApproximate, signed, [...(data.planning?.resolved ?? [])]]);
				if (signature === this.signature) return;
				this.signature = signature;
				const scroll = this.content.scrollTop;
				this.content.empty();
				const core = data.base.core;
				if (core.scenes.length < core.trackedScenes) {
					const chip = this.content.createDiv({ cls: 'saga-ps-filter' });
					setIcon(chip.createSpan(), 'filter');
					chip.createSpan({ text: `Base filters show ${num(core.scenes.length)} of ${plural(core.trackedScenes, 'tracked scene')}. Scene-based statistics use the shown scenes.` });
				}
				if (!core.trackedScenes) this.ui.note(this.content, 'This project has no tracked manuscript scenes yet.');
				const body = this.content.createDiv({ cls: 'saga-ps-page' });
				if (page === 'overview') this.overview(body, data);
				else if (page === 'manuscript') this.manuscript(body, data);
				else if (page === 'narrative') this.narrative(body, data);
				else if (page === 'lore') this.lore(body, data);
				else if (page === 'chronology') this.chronology(body, data);
				else this.geography(body, data);
				this.content.scrollTop = scroll;
			}

			private presenceRows(base: StatisticsBase, limit?: number): PresenceRow[] {
				const rows = characterPresence(base.core, base.cast, this.presence);
				return limit ? rows.slice(0, limit) : rows;
			}

			private presenceToggle(el: HTMLElement): void {
				this.ui.segmented(el, [{ id: 'assigned', label: 'Assigned' }, { id: 'mentioned', label: 'Mentioned' }], this.presence,
					mode => { this.presence = mode; void this.render(); });
			}

			private unresolvedThreads(data: PageData): number {
				return data.base.threads.filter(thread => !thread.resolved && !data.planning?.resolved.has(thread.id)).length;
			}

			// ── Overview ──────────────────────────────────────────────────────

			private overview(body: HTMLElement, data: PageData): void {
				const { base } = data, core = base.core, scenes = core.scenes.length;
				const chapters = core.chapters.filter(chapter => chapter.number !== null && chapter.scenes.length);
				const povs = new Set(core.scenes.flatMap(scene => scene.pov ? [scene.pov.key] : []));
				const active = base.plotlines.filter(plotline => core.scenes.some(scene => scene.plotlines.includes(plotline.id))).length;
				// Characters and Locations: this book's Lore notes of those catalog types, and how many the shown scenes reference.
				const typeCard = (type: string | null, icon: string, label: string) => {
					const row = type ? base.lore.types.find(item => item.type === type) : undefined;
					return { icon, label, value: base.loreReady && type ? num(row?.notes ?? 0) : '—', page: 'lore' as const,
						detail: !base.loreReady ? 'Lore index not ready' : !type ? `no ${label.toLowerCase().replace(/s$/u, '')} type` : `${num((row?.assigned ?? 0) + (row?.mentioned ?? 0))} in the manuscript` };
				};
				this.ui.cards(body, [
					{ icon: 'book-open', label: 'Total words', value: num(core.totals.words), detail: `in ${plural(scenes, 'scene')}`, page: 'manuscript' },
					{ icon: 'file-text', label: 'Chapters', value: num(chapters.length), detail: chapters.length ? `avg ${num(share(core.totals.words, chapters.length))} words` : 'none yet', page: 'manuscript' },
					{ icon: 'clapperboard', label: 'Scenes', value: num(scenes), detail: scenes ? `avg ${num(core.lengths.mean)} words` : 'none yet', page: 'manuscript' },
					{ icon: 'users', label: 'POV characters', value: num(povs.size),
						detail: `${plural(core.scenes.filter(scene => !scene.pov).length, 'scene')} without POV`, page: 'narrative' },
					typeCard(base.characterType, 'user-round', 'Characters'),
					typeCard(base.locationType, 'map-pin', 'Locations'),
					{ icon: 'git-branch', label: 'Plotlines', value: num(base.plotlines.length), detail: `${num(active)} active`, page: 'narrative' },
					{ icon: 'library', label: 'Lore used', value: `${num(base.lore.used)} / ${num(base.lore.total)}`, detail: 'lore notes',
						ring: share(base.lore.used, base.lore.total), page: 'lore' },
				]);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const distribution = this.ui.panel(grid, 'Manuscript distribution', 'Chapter word counts across the manuscript', { page: 'manuscript' });
				this.chapterBars(distribution, core.chapters);
				const presence = this.ui.panel(grid, 'Character presence', this.presence === 'assigned'
					? 'POV and assigned characters by chapter' : 'Characters mentioned by chapter', { control: el => this.presenceToggle(el), page: 'narrative' });
				this.presenceHeatmap(presence, base, 8);
				const storylines = this.ui.panel(grid, 'Storylines', 'Plotline presence across chapters', { page: 'narrative' });
				this.plotlineHeatmap(storylines, base);
				const lore = this.ui.panel(grid, 'Lore utilization', 'Lore notes assigned to or mentioned in the shown scenes', { page: 'lore' });
				this.loreMeters(lore, base);
				const coverage = this.ui.panel(body, 'Narrative coverage', 'Scene metadata and open Threads', { wide: true, page: 'narrative' });
				const rows = narrativeCoverage(core).filter(row => row.field !== 'summary');
				const tiles = coverage.createDiv({ cls: 'saga-ps-tiles' });
				for (const row of rows) this.ui.meters(tiles, [{ label: `Scenes with ${row.label.toLowerCase()}`, value: row.present, total: row.total }]);
				this.ui.meters(tiles, [{ label: 'Unresolved threads', value: this.unresolvedThreads(data), total: base.threads.length }]);
			}

			private chapterBars(parent: HTMLElement, chapters: readonly StatisticsChapter[]): void {
				this.ui.bars(parent, chapters.filter(chapter => chapter.scenes.length).map(chapter => ({
					label: chapter.number === null ? 'None' : `Ch ${chapter.number}`, value: chapter.words,
					tip: `${chapter.name}\n${plural(chapter.words, 'word')} · ${plural(chapter.scenes.length, 'scene')}`,
					...(chapter.folder ? { open: () => host.openChapter(chapter.folder!) } : {}),
				})));
			}

			private presenceHeatmap(parent: HTMLElement, base: StatisticsBase, limit?: number): PresenceRow[] {
				const rows = this.presenceRows(base, limit);
				this.ui.heatmap(parent, this.ui.chapterColumns(base.core.chapters), rows.map(row => ({ label: row.ref.name, path: row.ref.path, cells: row.cells, counts: row.counts })),
					this.presence === 'assigned' ? 'assigned characters' : 'character mentions');
				return rows;
			}

			private plotlineHeatmap(parent: HTMLElement, base: StatisticsBase): void {
				const rows = plotlineCoverage(base.core, base.plotlines);
				if (!base.plotlines.length) { this.ui.note(parent, 'No Plotlines yet. Create them from the Plot panel.'); return; }
				const chapterOf = new Map(base.core.scenes.map(scene => [scene.path, scene.chapter] as const));
				this.ui.heatmap(parent, this.ui.chapterColumns(base.core.chapters), rows.map(row => {
					const counts = new Array<number>(base.core.chapters.length).fill(0);
					for (const path of row.scenes) counts[chapterOf.get(path)!]!++;
					return { label: row.name, path: row.path, color: row.color, cells: row.cells, counts };
				}), 'Plotline scenes');
			}

			private loreMeters(parent: HTMLElement, base: StatisticsBase): void {
				if (!base.loreReady) { this.ui.note(parent, 'The Lore index is not ready for this project.'); return; }
				this.ui.meters(parent, base.lore.types.map(row => ({ label: row.type, icon: 'bookmark', value: row.assigned + row.mentioned, total: row.notes,
					tip: `${plural(row.assigned, 'note')} assigned, ${num(row.mentioned)} only mentioned, ${num(row.unreferenced)} not referenced` })));
			}

			// ── Manuscript ────────────────────────────────────────────────────

			private manuscript(body: HTMLElement, data: PageData): void {
				const core = data.base.core, totals = core.totals;
				this.ui.cards(body, [
					{ icon: 'book-open', label: 'Words', value: num(totals.words) },
					{ icon: 'type', label: 'Characters', value: num(totals.characters) },
					{ icon: 'text', label: 'Sentences', value: num(totals.sentences) },
					{ icon: 'pilcrow', label: 'Paragraphs', value: num(totals.paragraphs) },
					{ icon: 'file-text', label: 'Chapters', value: num(core.chapters.filter(chapter => chapter.number !== null && chapter.scenes.length).length),
						detail: core.acts.length ? plural(core.acts.length, 'act') : undefined },
					{ icon: 'clapperboard', label: 'Scenes', value: num(core.scenes.length) },
					{ icon: 'clock', label: 'Reading time', value: duration(totals.words / READING_WORDS_PER_MINUTE), detail: `at ${READING_WORDS_PER_MINUTE} words per minute` },
					{ icon: 'files', label: 'Pages', value: num(Math.ceil(totals.words / WORDS_PER_PAGE)), detail: `at ${WORDS_PER_PAGE} words per page` },
				]);
				if (data.base.wordGoals.length) {
					const goals = this.ui.panel(body, 'Manuscript word goals', 'All saved manuscript words in each scope, independent of the Base filter.', { wide: true });
					this.ui.table(goals, ['Scope', 'Words', 'Target', 'Progress'], data.base.wordGoals.map(row => [
						row.folder ? row.folder.slice(data.base.manuscriptRoot === '/' ? 0 : data.base.manuscriptRoot.length).replace(/^\//u, '') : 'Whole project',
						num(row.words), num(row.goal), pct(row.words / row.goal),
					]));
				}
				const options: { id: Distribution; label: string }[] = [{ id: 'chapters', label: 'Chapters' }, { id: 'scenes', label: 'Scenes' }];
				if (core.acts.length) options.unshift({ id: 'acts', label: 'Acts' });
				const choice = core.acts.length || this.distribution !== 'acts' ? this.distribution : 'chapters';
				const words = this.ui.panel(body, 'Word distribution', 'Words per act, chapter or scene. Click a bar to open it.', { wide: true,
					control: el => this.ui.segmented(el, options, choice, value => { this.distribution = value; void this.render(); }) });
				if (choice === 'chapters') this.chapterBars(words, core.chapters);
				else if (choice === 'acts') this.ui.bars(words, core.acts.map(act => ({ label: act.name, value: act.words,
					tip: `${act.name}\n${plural(act.words, 'word')} · ${plural(act.chapters, 'chapter')} · ${plural(act.scenes, 'scene')}`, open: () => host.openChapter(act.folder) })));
				else this.ui.bars(words, core.scenes.map(scene => ({ label: String(scene.index + 1), value: scene.metrics.words,
					tip: `${scene.name}\n${plural(scene.metrics.words, 'word')}`, open: () => this.app.workspace.openLinkText(scene.path, '', false) })), { values: false });
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const lengths = this.ui.panel(grid, 'Scene lengths', 'Distribution of scene word counts');
				const { mean, median, shortest, longest, bins } = core.lengths;
				const facts = lengths.createDiv({ cls: 'saga-ps-facts' });
				const fact = (label: string, value: string, path?: string) => {
					const item = facts.createDiv({ cls: 'saga-ps-fact' });
					item.createDiv({ cls: 'saga-ps-card-label', text: label });
					const valueEl = item.createDiv({ cls: 'saga-ps-fact-value', text: value });
					if (path) this.ui.link(item, manuscriptName(path), path);
					return valueEl;
				};
				fact('Average', num(mean)); fact('Median', num(median));
				if (shortest) fact('Shortest', num(shortest.words), shortest.path);
				if (longest) fact('Longest', num(longest.words), longest.path);
				this.ui.bars(lengths, bins.map(bin => ({ label: `${num(bin.from)}`, value: bin.scenes.length,
					tip: `${num(bin.from)}–${num(bin.to - 1)} words\n${plural(bin.scenes.length, 'scene')}` })));
				const chapters = this.ui.panel(grid, 'Chapters', 'Words and scenes per chapter');
				this.ui.table(chapters, ['Chapter', 'Words', 'Scenes', 'Avg scene'], core.chapters.filter(chapter => chapter.scenes.length).map(chapter => [
					{ text: chapter.number === null ? chapter.name : `${chapter.number}. ${chapter.name}`, build: cell => this.ui.chapterLink(cell, chapter, chapter.number === null ? chapter.name : `${chapter.number}. ${chapter.name}`) },
					num(chapter.words), num(chapter.scenes.length), num(share(chapter.words, chapter.scenes.length))]), undefined,
					{ bar: core.chapters.filter(chapter => chapter.scenes.length).map(chapter => chapter.words) });
				if (data.revision) this.revisionPanel(body, data.revision);
				writingActivityPanel(this.ui, body, data.writing ?? null, { subject: 'this project', open: () => host.writingHistory.open(projectScope(data.base.projectId)) });
			}

			/** Revision passes over the shown scenes, per pass; modified since review is shown apart and never counted complete. */
			private revisionPanel(body: HTMLElement, revision: RevisionBookStatistics): void {
				const panel = this.ui.panel(body, 'Revision', 'Revision passes of the shown scenes, from Scene overview → Revision. Modified since review is never counted as complete.', { wide: true });
				for (const problem of revision.problems) this.ui.note(panel, problem);
				if (!revision.passes.length) { this.ui.note(panel, 'No revision passes yet. Add them in Scene overview → Revision.'); return; }
				const { progress } = revision;
				this.ui.revisionChart(panel, { totals: progress.totals, scenes: progress.scenes, completeScenes: progress.completeScenes, unresolved: progress.unresolved,
					groups: [{ rows: revision.passes.map(pass => ({ label: pass.name, ...(pass.owner === 'series' ? { detail: 'Series' } : {}), counts: progress.perPass.get(pass.id)! })) }] });
			}

			/** This project's recorded writing, read from Writing History's aggregate through a revision-validated cache. */
			private writingSummary(projectId: string): WritingActivitySummary | null {
				const writing = host.writingHistory, aggregate = writing.aggregate();
				if (!aggregate) return null;
				if (this.writing?.aggregate !== aggregate) this.writing = new WritingHistoryReader(aggregate);
				const scope = projectScope(projectId);
				return writingActivitySummary(this.writing.history(scope), scope, writing.goals(), writing.today(), writing.trackingStart());
			}

			// ── Narrative ─────────────────────────────────────────────────────

			private narrative(body: HTMLElement, data: PageData): void {
				const { base } = data, core = base.core;
				const presence = this.ui.panel(body, 'Character presence', this.presence === 'assigned'
					? 'Share of each chapter’s scenes with the character as POV or assigned character'
					: 'Share of each chapter’s scenes linking to the character (automatic or manual links)', { wide: true, control: el => this.presenceToggle(el) });
				const rows = this.presenceHeatmap(presence, base);
				const chapterName = (index: number | null) => index === null ? '—' : core.chapters[index]?.number !== null ? `Ch ${core.chapters[index]!.number}` : 'No chapter';
				if (rows.length) this.ui.table(presence, ['Character', 'Scenes', 'POV scenes', 'First', 'Last', 'Longest absence'], rows.map(row => [
					{ text: row.ref.name, path: row.ref.path }, num(row.scenes), num(row.pov), chapterName(row.first), chapterName(row.last),
					row.longestAbsence ? plural(row.longestAbsence, 'chapter') : '—']), undefined, { bar: rows.map(row => row.scenes) });
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const pov = this.ui.panel(grid, 'POV distribution', 'Scenes and words per POV character');
				const povRows = povDistribution(core);
				if (povRows.length) this.ui.meters(pov, povRows.map(row => ({ label: row.ref?.name ?? 'No POV', path: row.ref?.path ?? null, value: row.words, total: core.totals.words,
					text: `${plural(row.scenes.length, 'scene')} · ${plural(row.words, 'word')}` })));
				else this.ui.note(pov, 'No scenes shown.');
				const together = this.ui.panel(grid, 'Character intersections', 'Characters explicitly assigned to the same scenes');
				this.ui.table(together, ['Characters', 'Scenes'], characterIntersections(core).map(row => [
					{ text: '', build: cell => { this.ui.link(cell, row.a.name, row.a.path); cell.createSpan({ cls: 'saga-ps-muted', text: ' & ' }); this.ui.link(cell, row.b.name, row.b.path); } },
					{ text: plural(row.scenes.length, 'scene'), path: row.scenes[0] ?? null }]), 'No scene assigns two characters yet.',
					{ bar: characterIntersections(core).map(row => row.scenes.length) });
				const plotlines = this.ui.panel(body, 'Plotline coverage', 'Scenes, words, density and gaps per Plotline', { wide: true });
				this.plotlineHeatmap(plotlines, base);
				const coverage = plotlineCoverage(core, base.plotlines);
				if (coverage.length) this.ui.table(plotlines, ['Plotline', 'Scenes', 'Words', 'Share', 'Span', 'Density', 'Longest gap'], coverage.map(row => [
					{ text: row.name, path: row.path }, num(row.scenes.length), num(row.words), pct(row.share), row.span ? plural(row.span, 'scene') : '—',
					row.span ? pct(row.density) : '—',
					row.gap ? { text: `${plural(row.gap.scenes, 'scene')} after ${manuscriptName(row.gap.after)}`, path: row.gap.after } : '—']), undefined,
					{ bar: coverage.map(row => row.words) });
				const threads = this.ui.panel(body, 'Threads', 'Thread events by stage and resolution', { wide: true });
				this.threads(threads, data);
				const promises = this.ui.panel(body, 'Promises & payoffs', 'Promise cards on this project’s Planning Canvas, where they are introduced and paid off.', { wide: true });
				this.promises(promises, data);
				const lower = body.createDiv({ cls: 'saga-ps-grid-2' });
				const fields = this.ui.panel(lower, 'Narrative coverage', 'Scenes with each metadata field');
				const coverageRows = narrativeCoverage(core);
				this.ui.meters(fields, coverageRows.map(row => ({ label: row.label, value: row.present, total: row.total })));
				for (const row of coverageRows) this.ui.paths(fields, `${plural(row.missing.length, 'scene')} without ${row.label.toLowerCase()}`, row.missing, 'scene');
				const structure = this.ui.panel(lower, 'Structure overview', data.planning?.structure ? `Plot points of ${data.planning.structure}` : 'Plot points and their scenes or chapters');
				this.structure(structure, data);
			}

			private threads(parent: HTMLElement, data: PageData): void {
				const { base } = data;
				if (!data.planning) { this.ui.note(parent, 'The Planning Canvas could not be read, so Thread events are unavailable.'); return; }
				const rows = threadRows(base.core, base.threads.map(thread => ({ ...thread, resolved: thread.resolved || data.planning!.resolved.has(thread.id) })), data.planning.threadEvents);
				const resolved = rows.filter(row => row.resolved).length;
				const split = parent.createDiv({ cls: 'saga-ps-split' });
				const summary = split.createDiv({ cls: 'saga-ps-split-side' });
				this.ui.meters(summary, [
					{ label: 'Introduced', value: rows.filter(row => row.stages.introduced).length, total: rows.length },
					{ label: 'Developed', value: rows.filter(row => row.stages.developed).length, total: rows.length },
					{ label: 'Resolved', value: resolved, total: rows.length },
					{ label: 'Unresolved', value: rows.length - resolved, total: rows.length },
				]);
				const chapter = (index: number | null) => { const number = index === null ? undefined : base.core.chapters[index]?.number; return index === null ? '—' : number ? `Ch ${number}` : 'No chapter'; };
				this.ui.table(split.createDiv({ cls: 'saga-ps-split-main' }), ['Thread', 'Events', 'Intro', 'Dev.', 'Payoff', 'Resolution', 'Chapters', 'Status'], rows.map(row => [
					{ text: row.name, path: row.path }, row.firstNodeId ? { text: num(row.events), node: row.firstNodeId } : '0',
					num(row.stages.introduced), num(row.stages.developed), num(row.stages.paidOff), num(row.stages.resolved),
					row.firstChapter === null ? '—' : row.firstChapter === row.lastChapter ? chapter(row.firstChapter) : `${chapter(row.firstChapter)}–${chapter(row.lastChapter)}`,
					row.resolved ? 'Resolved' : row.events ? 'Open' : 'No events']), 'No Threads yet.');
			}

			/** Canvas inventory, not a scene set: Base filters don't narrow it. */
			private promises(parent: HTMLElement, data: PageData): void {
				if (!data.planning) { this.ui.note(parent, 'The Planning Canvas could not be read, so promises are unavailable.'); return; }
				const { promises, promiseProblems: problems } = data.planning, summary = promiseSummary(promises);
				if (!summary.promises && !problems.length) { this.ui.note(parent, 'No Promise cards on the Canvas.'); return; }
				const { main, side } = this.ui.promiseLayout(parent);
				this.ui.promiseTable(main, promises, true);
				this.ui.promiseCardProblems(main, problems, true);
				const first = summary.firstUnresolved;
				const chapters = (count: number) => count ? `${count.toLocaleString(undefined, { maximumFractionDigits: 1 })} ${count === 1 ? 'chapter' : 'chapters'}` : 'Same chapter';
				const spans = promiseSpans(data.base.manuscriptRoot, data.base.core.chapters, promises);
				const measured = 'From each resolved Promise’s first introducing scene to its first payoff scene, in numbered Chapters.';
				this.ui.promiseChart(side, { promises: summary.promises, resolved: summary.paidOff, unresolved: summary.unresolved, withIssues: summary.withIssues, cardProblems: problems.length, rate: true,
					...(first ? { showUnresolved: { tip: 'Show first unresolved on canvas', run: () => { void host.planning.showPlanningObject(first); } } } : {}),
					facts: !spans ? [] : [
						...(spans.measured ? [{ label: 'Average time to payoff', value: chapters(spans.average), tip: measured }, { label: 'Shortest', value: chapters(spans.shortest) }, { label: 'Longest', value: chapters(spans.longest) }] : []),
						...(spans.backward ? [{ label: 'Paid off before introduced', value: num(spans.backward), tip: 'The payoff scene’s Chapter comes before the introducing scene’s, so it has no time to payoff.' }] : []),
					] });
			}

			private structure(parent: HTMLElement, data: PageData): void {
				if (!data.planning) { this.ui.note(parent, 'The Planning Canvas could not be read.'); return; }
				const counts = data.planning.beatCounts;
				if (counts) {
					this.ui.note(parent, `Whole project · Developed ${counts.developed}/${counts.expected} · Assigned ${counts.assigned}/${counts.expected}`);
					this.ui.note(parent, `${counts.omitted} omitted · ${counts.missing} missing · ${counts.conflicts} conflicting`);
				}
				const rows = structureRows(data.base.core, data.planning.plotPoints);
				if (data.planning.plotPointConflicts.length) {
					this.ui.note(parent, data.planning.plotPointConflicts.join(' '));
					if (!rows.length) return;
				}
				if (!rows.length) { this.ui.note(parent, data.planning.structure ? 'No active plot points on the Canvas. Add missing cards from the Canvas or the Plot panel.' : 'Choose a story structure to see its plot points.'); return; }
				const placed = rows.filter(row => row.targets.length).length;
				this.ui.note(parent, `${num(placed)} of ${plural(rows.length, 'plot point')} connected to a shown scene or chapter.`);
				this.ui.table(parent, ['Plot point', 'Target', 'Chapter', 'Position in shown scenes'], rows.map(row => {
					const target = row.targets[0];
					return [{ text: row.label, node: row.nodeId },
						!target ? '—' : target.kind === 'scene' ? { text: target.name, path: target.path } : { text: target.name, node: target.nodeId ?? undefined },
						target?.chapter ? String(target.chapter) : '—',
						target?.position !== null && target?.position !== undefined ? pct(target.position) + (row.targets.length > 1 ? ` (+${row.targets.length - 1})` : '') : '—'];
				}));
			}

			// ── Lore ──────────────────────────────────────────────────────────

			private lore(body: HTMLElement, data: PageData): void {
				const { base } = data, lore = base.lore;
				if (!base.loreReady) { this.ui.note(body, 'The Lore index is not ready for this project. Check the Lore root in Settings.'); return; }
				const words = lore.types.reduce((sum, row) => sum + row.words, 0);
				this.ui.cards(body, [
					{ icon: 'library', label: 'Lore notes', value: num(lore.total), detail: `${plural(lore.types.filter(row => row.notes).length, 'type')}` },
					{ icon: 'link', label: 'Used in scenes', value: num(lore.used), detail: lore.total ? `${pct(share(lore.used, lore.total))} of lore` : undefined, ring: share(lore.used, lore.total) },
					{ icon: 'pencil-line', label: 'Lore words', value: num(words), detail: lore.total ? `avg ${num(share(words, lore.total))} per note` : undefined },
					{ icon: 'image', label: 'With images', value: num(lore.types.reduce((sum, row) => sum + row.withImages, 0)) },
					{ icon: 'history', label: 'With history', value: num(lore.types.reduce((sum, row) => sum + row.withHistory, 0)),
						detail: data.history ? plural(data.history.states, 'recorded state') : undefined },
				]);
				if (base.otherLore) this.ui.note(body, `${plural(base.otherLore, 'other note')} in the Lore root ${base.otherLore === 1 ? 'does' : 'do'} not apply to this book (other books, unclassified or needing repair) and ${base.otherLore === 1 ? 'is' : 'are'} not counted.`);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const inventory = this.ui.panel(grid, 'Lore inventory', 'Notes per Lore type');
				this.ui.meters(inventory, lore.types.map(row => ({ label: row.type, icon: 'bookmark', value: row.notes, total: lore.total, text: plural(row.notes, 'note') })));
				const use = this.ui.panel(grid, 'Narrative utilization', 'Assigned to a scene, only mentioned (linked), or not referenced');
				this.ui.utilization(use, lore.types.filter(type => type.notes).map(row => ({ label: row.type, assigned: row.assigned, mentioned: row.mentioned, unreferenced: row.unreferenced })));
				this.ui.note(use, 'Lore that is not referenced is listed for reference only; it is not treated as incomplete.');
				for (const [type, paths] of Object.entries(lore.unreferenced)) this.ui.paths(use, `${type}: ${plural(paths.length, 'note')} not referenced`, paths);
				const prominence = this.ui.panel(grid, 'Lore prominence', 'Most referenced Lore across the shown scenes');
				this.ui.table(prominence, ['Note', 'Type', 'Assigned', 'Mentioned'], lore.prominence.slice(0, 15).map(row => [
					{ text: row.title, path: row.path }, row.type, num(row.assigned), num(row.mentioned)]), 'No Lore is referenced yet.',
					{ bar: lore.prominence.slice(0, 15).map(row => row.scenes) });
				const development = this.ui.panel(grid, 'Lore development', 'Documentation per Lore type');
				this.ui.table(development, ['Type', 'Notes', 'Avg words', 'Images', 'History'], lore.types.filter(row => row.notes).map(row => [
					row.type, num(row.notes), num(share(row.words, row.notes)), `${num(row.withImages)} (${pct(share(row.withImages, row.notes))})`,
					`${num(row.withHistory)} (${pct(share(row.withHistory, row.notes))})`]), undefined,
					{ bar: lore.types.filter(row => row.notes).map(row => row.notes) });
				const coverage = this.ui.panel(grid, 'Lore coverage', 'Scene participants without a Lore note for this book');
				this.ui.table(coverage, ['Participant', 'Scenes'], lore.undocumented.slice(0, 20).map(row => [{ text: row.ref.name, path: row.ref.path }, num(row.scenes)]),
					'Every assigned participant has a Lore note for this book.', { bar: lore.undocumented.slice(0, 20).map(row => row.scenes) });
				if (data.history) {
					const history = this.ui.panel(grid, 'Recorded history', 'Historical Lore states per note');
					this.ui.history(history, data.history, 'No Lore note of this book records history yet.');
				}
				if (lore.properties.length) {
					const properties = this.ui.panel(body, 'Custom properties', 'Values of configured associated Lore properties', { wide: true });
					const tiles = properties.createDiv({ cls: 'saga-ps-grid-2' });
					for (const property of lore.properties) {
						const item = tiles.createDiv({ cls: 'saga-ps-subpanel' });
						item.createEl('h4', { text: `${property.type} · ${property.label}` });
						const total = property.values.reduce((sum, value) => sum + value.count, 0) + property.unset;
						this.ui.meters(item, [...property.values.map(value => ({ label: value.name, value: value.count, total })),
							...(property.unset ? [{ label: 'Not set', value: property.unset, total }] : [])]);
					}
				}
			}

			// ── Chronology ────────────────────────────────────────────────────

			private chronology(body: HTMLElement, data: PageData): void {
				const chronology = data.chronology!, calendar = chronology.calendar;
				// Custom calendars: calendar-placed dates are one smallest unit or a whole span, never a civil day/month/year.
				// Durations (events with an End date) are named only when there are some, so moment-only text is unchanged.
				const durations = chronology.precision.period ? ` · ${plural(chronology.precision.period, 'duration')}` : '';
				const precision = calendar ? [[chronology.precision.day, 'day'], [chronology.precision.month, 'month'], [chronology.precision.year, 'year'],
					[calendar.units, calendar.unit ? `single ${calendar.unit}` : 'single day'], [calendar.spans, 'span'], [chronology.precision.period ?? 0, chronology.precision.period === 1 ? 'duration' : 'durations']]
					.filter(([count]) => count).map(([count, label]) => `${num(count as number)} ${label as string}`).join(' · ')
					: `${num(chronology.precision.day)} day · ${num(chronology.precision.month)} month · ${num(chronology.precision.year)} year${durations}`;
				this.ui.cards(body, [
					{ icon: 'calendar-range', label: 'Events', value: num(chronology.total) },
					{ icon: 'calendar-check', label: 'Dated', value: num(chronology.dated), detail: calendar ? `${precision ? `${precision} · ` : ''}on ${calendar.name}` : precision },
					{ icon: 'calendar-x', label: 'Undated', value: num(chronology.undated) },
					{ icon: 'circle-help', label: 'Unrecognized dates', value: num(chronology.unrecognized.length), detail: 'kept as written, never estimated' },
					...calendar?.excluded.length ? [{ icon: 'calendar-off', label: `Not on ${calendar.name}`, value: num(calendar.excluded.length), detail: 'no conversion to the calendar the Timeline shows' }] : [],
				]);
				if (!chronology.total) { this.ui.note(body, 'No Timeline events yet. Add one from the menu of a text selection in a manuscript scene.'); }
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				// The display calendar can be changed here, beside the calendar the distribution names (R-19, D-09).
				const choice = data.calendarChoice, choose = host.calendar?.choose;
				const distribution = this.ui.panel(grid, 'Event distribution', calendar?.division ? `Dated events per ${calendar.division} on ${calendar.name}`
					: chronology.unit === 'month' ? 'Dated events per month' : chronology.unit === 'decade' ? 'Dated events per decade' : 'Dated events per year',
					choice?.calendar.options.length && choose ? { control: el => { calendarChoiceControl(el, choice.calendar, key => choose(choice.owner, key)); } } : {});
				this.ui.bars(distribution, chronology.buckets.map(bucket => ({ label: bucket.label, value: bucket.events.length, tip: `${bucket.label}\n${plural(bucket.events.length, 'event')}`,
					...(bucket.events.length === 1 ? { open: () => this.app.workspace.openLinkText(bucket.events[0]!, '', false) } : {}) })));
				const categories = this.ui.panel(grid, 'Events by category', '');
				this.ui.meters(categories, chronology.categories.map(row => ({ label: row.name, icon: row.icon, color: row.color, value: row.count, total: chronology.total, text: plural(row.count, 'event') })));
				const order = this.ui.panel(body, 'Narrative and chronological order', 'Each dated event placed in the manuscript, compared with the latest world time told before it', { wide: true });
				this.orderChart(order, chronology);
				const characters = this.ui.panel(grid, 'Character activity', 'Timeline events per character');
				this.ui.table(characters, ['Character', 'Events'], chronology.characters.slice(0, 12).map(row => [{ text: row.ref.name, path: row.ref.path }, num(row.count)]), 'No event names characters.',
					{ bar: chronology.characters.slice(0, 12).map(row => row.count) });
				const locations = this.ui.panel(grid, 'Location activity', 'Timeline events per location');
				this.ui.table(locations, ['Location', 'Events'], chronology.locations.slice(0, 12).map(row => [{ text: row.ref.name, path: row.ref.path }, num(row.count)]), 'No event names a location.',
					{ bar: chronology.locations.slice(0, 12).map(row => row.count) });
				const lower = body.createDiv({ cls: 'saga-ps-grid-2' });
				// A unit of the calendar the dates are on, or Auto; a unit that no longer exists (another calendar) falls back to Auto.
				const spanUnit = chronology.spanUnits.find(option => option.id === this.spanUnit) ?? null;
				const time = this.ui.panel(lower, 'Narrative time', spanUnit
					? `Manuscript words against the ${spanUnit.many} each chapter’s dated events fall within`
					: 'Manuscript words against the fictional time each chapter’s dated events cover', {
					control: el => {
						this.approximateToggle(el, !spanUnit);
						this.ui.select(el, 'Fictional span unit', [{ id: 'auto', label: 'Auto' }, ...chronology.spanUnits.map(option => ({ id: option.id, label: option.label }))],
							spanUnit?.id ?? 'auto', value => { this.spanUnit = value; void this.render(); });
					} });
				const fictional = (row: (typeof chronology.narrativeTime)[number]) => {
					if (row.from === null || row.to === null) return 'Unknown';
					const length = spanUnit && this.spanApproximate ? row.lengths[spanUnit.id] : undefined;
					if (spanUnit && length !== undefined) {
						const shown = length >= 10 ? Math.round(length) : Math.round(length * 10) / 10;
						return `about ${shown.toLocaleString()} ${shown === 1 ? spanUnit.one : spanUnit.many}`;
					}
					const count = spanUnit ? row.units[spanUnit.id] : undefined;
					if (spanUnit && count !== undefined) return `within ${num(count)} ${count === 1 ? spanUnit.one : spanUnit.many}`;
					return `within ${calendar?.unit ? units(row.to - row.from, calendar.unit) : span(row.to - row.from)}`;
				};
				const chapters = data.base.core.chapters;
				this.ui.table(time, ['Chapter', 'Words', 'Events', 'Dated', 'Fictional span'], chronology.narrativeTime.map(row => {
					const chapter = chapters.find(item => item.number === row.chapter);
					return [chapter ? { text: `${row.chapter}. ${row.name}`, build: (cell: HTMLElement) => this.ui.chapterLink(cell, chapter, `${row.chapter}. ${row.name}`) } : `${row.chapter}. ${row.name}`,
						num(row.words), num(row.events), num(row.dated), fictional(row)];
				}), 'No events are placed in a chapter yet.', { bar: chronology.narrativeTime.map(row => row.words) });
				const history = this.ui.panel(lower, 'Historical changes', 'Recorded Historical Lore states and the events they anchor to');
				if (data.history) {
					this.ui.history(history, data.history, 'No Lore note of this book records history yet.');
					if (data.history.busyEvents.length) this.ui.table(history, ['Event', 'Changes', 'Lore notes'], data.history.busyEvents.slice(0, 12).map(row =>
						[{ text: row.title, path: row.path }, num(row.changes), num(row.notes)]), undefined,
						{ bar: data.history.busyEvents.slice(0, 12).map(row => row.changes) });
				} else this.ui.note(history, 'Lore history needs ready Lore and Planning roots.');
				this.ui.paths(body, `${plural(chronology.unrecognized.length, 'event')} with an unrecognized date`, chronology.unrecognized, 'event');
				if (calendar?.excluded.length) this.ui.paths(body, `${plural(calendar.excluded.length, 'event')} not on ${calendar.name}`, calendar.excluded.map(item => item.path), 'event');
			}

			/**
			 * A compact ≈ text toggle (the accent-tint toggle of docs/ui.md): approximate length in the chosen unit instead of
			 * the units touched. Off by default, disabled under Auto. A text glyph, so it never depends on an icon set.
			 */
			private approximateToggle(parent: HTMLElement, disabled: boolean): void {
				const on = this.spanApproximate && !disabled;
				const button = parent.createEl('button', { cls: `saga-ps-approximate${on ? ' is-active' : ''}`, text: '≈',
					attr: { type: 'button', 'aria-label': 'Approximate length', 'aria-pressed': String(on) } });
				button.disabled = disabled;
				setTooltip(button, disabled ? 'Approximate length: choose a unit first'
					: on ? 'Approximate length (on): the span divided by the unit’s average length, e.g. about 1.4 years. Turn off to count the consecutive units it touches, e.g. within 2 years.'
						: 'Approximate length (off): counting the consecutive units the span touches, e.g. within 2 years. Turn on for the span divided by the unit’s average length, e.g. about 1.4 years.');
				button.addEventListener('click', () => { this.spanApproximate = !this.spanApproximate; void this.render(); });
			}

			/** Manuscript position (x) against world date (y); a point earlier in world time than what preceded it is marked. */
			private orderChart(parent: HTMLElement, chronology: ChronologyStatistics): void {
				const points = chronology.order;
				if (points.length < 2) { this.ui.note(parent, 'Needs at least two dated events placed in the manuscript.'); return; }
				const counts = { later: 0, earlier: 0, overlapping: 0 };
				for (const point of points) if (point.relation !== 'first') counts[point.relation]++;
				this.ui.note(parent, `${num(counts.later)} in chronological order · ${num(counts.earlier)} earlier than the time already told (flashback or reordering) · ${num(counts.overlapping)} overlapping or imprecise`);
				const minX = Math.min(...points.map(point => point.manuscript)), maxX = Math.max(...points.map(point => point.manuscript));
				const minY = Math.min(...points.map(point => point.start)), maxY = Math.max(...points.map(point => point.end));
				const chart = parent.createDiv({ cls: 'saga-ps-scatter', attr: { role: 'img', 'aria-label': 'Events by manuscript position and world date' } });
				const plot = chart.createDiv({ cls: 'saga-ps-scatter-plot' });
				for (const point of points) {
					const x = maxX > minX ? (point.manuscript - minX) / (maxX - minX) : 0.5, mid = (point.start + point.end) / 2;
					const y = maxY > minY ? 1 - (mid - minY) / (maxY - minY) : 0.5;
					const dot = plot.createEl('button', { cls: `saga-ps-point is-${point.relation}`, attr: { type: 'button', 'aria-label': point.title } });
					dot.setCssProps({ '--saga-ps-x': `${x * 100}%`, '--saga-ps-y': `${y * 100}%` });
					setTooltip(dot, `${point.title}\n${point.relation === 'earlier' ? 'Earlier than the time already told' : point.relation === 'overlapping' ? 'Overlaps the time already told' : 'In order'}`);
					this.ui.opens(dot, point.path);
				}
				chart.createDiv({ cls: 'saga-ps-axis-title', text: 'Manuscript order →' });
				chart.createDiv({ cls: 'saga-ps-axis-title is-y', text: 'World time ↑' });
			}

			// ── Geography ─────────────────────────────────────────────────────

			private geography(body: HTMLElement, data: PageData): void {
				const geography = data.geography!;
				if (!geography.total) { this.ui.note(body, 'No Location Lore applies to this book yet.'); this.journeys(body, data); return; }
				const maps = geography.maps;
				this.ui.cards(body, [
					{ icon: 'map-pin', label: 'Locations', value: num(geography.total), detail: plural(geography.kinds.length, 'kind') },
					{ icon: 'castle', label: 'Settlements', value: num(geography.settlements.cities + geography.settlements.villages),
						detail: `${plural(geography.settlements.cities, 'city', 'cities')} · ${plural(geography.settlements.villages, 'village')}` },
					{ icon: 'users', label: 'With population', value: num(geography.population.known), detail: `${num(geography.population.unset)} unknown` },
					{ icon: 'map', label: 'Mapped', value: maps ? num(maps.ownMap + maps.placedOnly) : '—', detail: maps ? `${num(maps.ownMap)} with their own map` : 'no Maps owner',
						ring: maps ? share(maps.ownMap + maps.placedOnly, geography.total) : undefined },
				]);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const inventory = this.ui.panel(grid, 'Geographical inventory', 'Locations per kind');
				this.ui.meters(inventory, geography.kinds.map(kind => ({ label: kind.name, icon: 'map-pin', value: kind.count, total: geography.total, text: plural(kind.count, 'location') })));
				const hierarchy = this.ui.panel(grid, 'Location hierarchy', 'Parent → child relationships');
				this.ui.note(hierarchy, `${plural(geography.hierarchy.roots, 'top-level location')} · ${num(geography.hierarchy.withParent)} with a parent`
					+ (geography.hierarchy.unresolvedParents ? ` · ${num(geography.hierarchy.unresolvedParents)} with a parent that needs repair` : ''));
				this.ui.table(hierarchy, ['Relationship', 'Count'], geography.hierarchy.links.map(row => [row.name, num(row.count)]), 'No parents set yet.',
					{ bar: geography.hierarchy.links.map(row => row.count) });
				if (geography.hierarchy.largest.length) this.ui.table(hierarchy, ['Parent', 'Children'], geography.hierarchy.largest.map(row => [{ text: row.title, path: row.path }, num(row.children)]), undefined,
					{ bar: geography.hierarchy.largest.map(row => row.children) });
				const population = this.ui.panel(grid, 'Population', 'Authored Lore values only; nested kinds are never summed together');
				if (!geography.population.known) this.ui.note(population, 'No Location has a population yet.');
				else {
					this.ui.table(population, ['Kind', 'Known total', 'Locations'], geography.population.byKind.map(row => [row.name, num(row.total), num(row.count)]), undefined,
						{ bar: geography.population.byKind.map(row => row.count) });
					this.ui.table(population, ['Largest settlements', 'Kind', 'Population'], geography.population.largest.map(row => [{ text: row.title, path: row.path }, row.kind, num(row.population)]), 'No City or Village has a population yet.',
						{ bar: geography.population.largest.map(row => row.population) });
					this.ui.bars(population, geography.population.bins.map(bin => ({ label: bin.from ? `${num(bin.from)}+` : '<10', value: bin.count, tip: `${num(bin.from)}–${num(bin.to - 1)} people\n${plural(bin.count, 'location')}` })));
				}
				if (geography.population.invalid) this.ui.note(population, `${plural(geography.population.invalid, 'population value')} cannot be read and ${geography.population.invalid === 1 ? 'needs' : 'need'} repair in Geography.`);
				const coverage = this.ui.panel(grid, 'Map coverage', 'Locations with their own map, placed on a map, or unmapped');
				if (data.mapsError) this.ui.note(coverage, `Maps could not be read: ${data.mapsError}`);
				else if (!maps) this.ui.note(coverage, 'Maps need ready Lore and Planning roots.');
				else {
					this.ui.meters(coverage, [
						{ label: 'Own map', icon: 'map', value: maps.ownMap, total: geography.total },
						{ label: 'Placed on a map only', icon: 'map-pin', value: maps.placedOnly, total: geography.total },
						{ label: 'Unmapped', icon: 'circle-dashed', value: maps.unmapped, total: geography.total },
					]);
					this.ui.table(coverage, ['Map scale', 'Maps'], maps.scales.map(row => [row.name, num(row.count)]), 'No maps of this book’s Locations yet.',
						{ bar: maps.scales.map(row => row.count) });
					this.ui.note(coverage, `Settlements with their own map: ${num(geography.settlements.withMap)} of ${num(geography.settlements.cities + geography.settlements.villages)}.`
						+ (maps.issues ? ` ${plural(maps.issues, 'map issue')} in the Maps folder; review it in Maps.` : ''));
					this.ui.paths(coverage, `${plural(maps.unmapped, 'unmapped location')}`, maps.unmappedList, 'location');
				}
				const narrative = this.ui.panel(body, 'Narrative geography', 'Locations assigned to or mentioned in the shown scenes, and named by Timeline events', { wide: true });
				this.ui.table(narrative, ['Location', 'Assigned scenes', 'Mentioned only', 'Mentions', 'Events'], geography.narrative.slice(0, 15).map(row => [
					{ text: row.title, path: row.path }, num(row.assigned), num(row.mentioned), num(row.mentions), num(row.events)]), 'No Location is referenced in the shown scenes or events.',
					{ bar: geography.narrative.slice(0, 15).map(row => row.assigned + row.mentioned + row.events) });
				this.journeys(body, data);
			}

			private journeys(body: HTMLElement, data: PageData): void {
				const panel = this.ui.panel(body, 'Journeys', 'Distance and estimated travel time per character, from the Timeline journeys on this book’s maps and atlas', { wide: true,
					control: el => this.ui.segmented(el, JOURNEY_MODES, this.journeyPanel.mode, mode => { this.journeyPanel.mode = mode; void this.render(); }) });
				renderJourneys(this.ui, panel, data.journeys ?? null, data.journeysError, this.journeyPanel);
			}
		}

		return plugin.registerBasesView(PROJECT_STATISTICS_VIEW, {
			name: 'Project statistics',
			icon: 'bar-chart-3',
			factory: (controller, containerEl) => new ProjectStatisticsView(controller, containerEl),
		});
	}
	return false;
}
