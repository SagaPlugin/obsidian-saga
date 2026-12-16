import { MANUSCRIPT_GOALS_CHANGED } from '../core/manuscript-goals';
import { MANUSCRIPT_EXCLUSION_CHANGED } from '../manuscript/manuscript-exclusion';
import { BasesView, Notice, requireApiVersion, setIcon, setTooltip, TFile, type Plugin, type QueryController } from 'obsidian';
import {
	manuscriptName,
	PROJECT_STATISTICS_BASE_FILE,
	READING_WORDS_PER_MINUTE,
	WORDS_PER_PAGE,
	type GeographyStatistics,
	type PresenceMode,
	type StatisticsChapter,
} from '../statistics/project-statistics';
import {
	bookChapters,
	bookStructure,
	castChanges,
	loreReferences,
	SERIES_STATISTICS_SERIES_KEY,
	SERIES_STATISTICS_VIEW,
	seriesCharacters,
	seriesIntersections,
	seriesPov,
	seriesPromiseTotals,
	storylineConvergence,
	storylineMovement,
	type SeriesBook,
	type SeriesCharacterRow,
	type SeriesPromiseBook,
	type SeriesStorylineRow,
} from '../statistics/series-statistics';
import { SeriesStatisticsSource, type SeriesChronology, type SeriesStatisticsBase, type SeriesStatisticsHost } from '../statistics/series-statistics-source';
import { duration, num, pct, plural, Renderer, share, type HeatmapColumn, type TableCell } from './statistics-renderer';
import { emptyCounts, seriesRevisionRows, type RevisionBookStatistics } from '../scene-overview/revision';
import { addDays, projectBreakdown, RECENT_ACTIVITY_DAYS, seriesScope, WritingHistoryReader, writingActivitySummary, type WritingActivitySummary, type WritingProjectRow } from '../writing-history/writing-history-statistics';
import { writingActivityPanel } from './writing-activity-panel';
import type { JourneyDistanceSummary } from '../maps/timeline/maps-journey-summary';
import { JOURNEY_MODES, renderJourneys, type JourneyPanelState } from './statistics-journeys';
import { calendarChoiceControl } from '../timeline/calendar/calendar-choice-control';

type PageId = 'overview' | 'books' | 'characters' | 'storylines' | 'worldbuilding';
const PAGES: readonly { id: PageId; label: string; icon: string }[] = [
	{ id: 'overview', label: 'Overview', icon: 'bar-chart-3' },
	{ id: 'books', label: 'Books', icon: 'book-copy' },
	{ id: 'characters', label: 'Characters', icon: 'users' },
	{ id: 'storylines', label: 'Storylines', icon: 'git-branch' },
	{ id: 'worldbuilding', label: 'Worldbuilding', icon: 'globe' },
];
type Comparison = 'words' | 'scenes' | 'chapters';
const ALL_TYPES = '';

/** Everything one page shows, derived on demand; its JSON is the rebuild signature. */
interface PageData {
	base: SeriesStatisticsBase;
	chronology?: SeriesChronology;
	/** Each book's Promise/Payoff state (Storylines page). */
	promises?: readonly SeriesPromiseBook[];
	geography?: GeographyStatistics;
	mapsError?: string;
	/** Journey distances from the Maps-owned summary over every member (Worldbuilding page); null without a Maps owner. */
	journeys?: JourneyDistanceSummary | null;
	journeysError?: string;
	/** Writing History for this Series (Books page): the summary and each member's rows, recent and in total. */
	writing?: { summary: WritingActivitySummary; recent: WritingProjectRow[]; total: WritingProjectRow[] } | null;
	/** Each book's revision progress over its shown tracked scenes, in Series order (Books page). */
	revision?: readonly RevisionBookStatistics[];
}

const date = (time: number | null) => time === null ? '—' : new Date(time).toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });

/**
 * Registers Saga's "Series statistics" Bases view, guarded like Project statistics: Obsidian < 1.10 has no Bases
 * API, and `registerBasesView` returns false when Bases is disabled. The class lives inside the guard. It renders
 * under the Project statistics root class, so both views share one presentation.
 */
export function registerSeriesStatisticsView(plugin: Plugin, host: SeriesStatisticsHost): boolean {
	if (requireApiVersion('1.10.0')) {
		class SeriesStatisticsView extends BasesView {
			readonly type = SERIES_STATISTICS_VIEW;
			private readonly root: HTMLElement;
			private readonly content: HTMLElement;
			private readonly tabs: HTMLElement;
			private readonly source: SeriesStatisticsSource;
			private readonly ui: Renderer<PageId>;
			private page: PageId = 'overview';
			private presence: PresenceMode = 'assigned';
			private comparison: Comparison = 'words';
			private loreType = ALL_TYPES;
			/** Worldbuilding's Journeys panel: World time or Manuscript order, and expanded characters; view memory only. */
			private readonly journeyPanel: JourneyPanelState = { mode: 'world', open: new Set() };
			private signature = '';
			private timer: number | null = null;
			private generation = 0;
			/** A change arrived while the view was hidden; derive when it is shown again. */
			private dirty = false;
			private writing: WritingHistoryReader | null = null;
			private readonly resize = new ResizeObserver(() => { if (this.dirty && this.root.isShown()) this.schedule(); });

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-project-statistics saga-series-statistics' });
				this.tabs = this.root.createDiv({ cls: 'saga-ps-tabs', attr: { role: 'tablist' } });
				this.content = this.root.createDiv({ cls: 'saga-ps-content' });
				this.source = new SeriesStatisticsSource(this.app, host);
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
				const goalsChanged = () => this.schedule();
				window.addEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_GOALS_CHANGED, goalsChanged));
				// Cutting or returning items changes which scenes the statistics describe.
				window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, goalsChanged);
				this.register(() => window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, goalsChanged));
				this.register(host.subscribe(() => this.schedule()));
				this.register(host.loreIndex.subscribe(() => this.schedule()));
				this.register(host.maps.subscribe(() => { if (this.page === 'worldbuilding') this.schedule(); }));
				this.register(host.writingHistory.subscribe(() => { if (this.page === 'books') this.schedule(); }));
				if (host.revision) this.register(host.revision.subscribe(() => { if (this.page === 'books') this.schedule(); }));
				// Custom calendars: the Series display-calendar choice decides which events are dated on it.
				if (host.calendar) this.register(host.calendar.subscribe(() => { if (this.page === 'characters' || this.page === 'worldbuilding') this.schedule(); }));
				const touched = (path: string) => { if (this.source.relevant(path)) this.schedule(); };
				const moved = (path: string) => { if (this.source.invalidate(path)) this.schedule(); };
				const canvas = (path: string) => { if (this.page === 'storylines' && this.source.isMemberCanvas(path)) this.schedule(); };
				this.registerEvent(this.app.metadataCache.on('changed', file => touched(file.path)));
				this.registerEvent(this.app.metadataCache.on('deleted', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('create', file => moved(file.path)));
				this.registerEvent(this.app.vault.on('delete', file => moved(file.path)));
				this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { moved(oldPath); moved(file.path); touched(oldPath); touched(file.path); canvas(oldPath); canvas(file.path); }));
				// Member Canvases are ordinary files to Planning, so their changes are watched only while their Promises show.
				this.registerEvent(this.app.vault.on('modify', file => canvas(file.path)));
				this.registerEvent(this.app.vault.on('create', file => canvas(file.path)));
				this.registerEvent(this.app.vault.on('delete', file => canvas(file.path)));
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

			/** The Series from `sagaSeries`, else the active project's Series. */
			private seriesId(): string | null {
				const stored = this.config?.get(SERIES_STATISTICS_SERIES_KEY);
				if (typeof stored === 'string' && stored) return stored;
				const settings = host.settings();
				return settings.projects.find(project => project.id === settings.activeProjectId)?.seriesId ?? null;
			}

			/** Derives only what the shown page needs; rebuilds the DOM only when that output changed. Writes nothing. */
			private async render(): Promise<void> {
				if (!this.data) return;
				if (!this.root.isShown()) { this.dirty = true; return; }
				this.dirty = false;
				const generation = ++this.generation, page = this.page;
				const seriesId = this.seriesId();
				const shown = new Set(this.data.data.map(entry => entry.file.path));
				let data: PageData | null = null, message = '', failure = '';
				try {
					const base = seriesId ? await this.source.base(seriesId, shown) : { message: 'Choose a Saga Series to see its statistics.' };
					if ('message' in base) message = base.message;
					else {
						data = { base };
						if (page === 'characters' || page === 'worldbuilding') data.chronology = await this.source.chronology(base, true);
						if (page === 'books') { data.writing = this.writingData(base.series.id); data.revision = this.source.revision(base); }
						if (page === 'storylines') data.promises = await this.source.promises(base);
						if (page === 'worldbuilding') {
							const result = await this.source.geography(base, data.chronology!.events.flat());
							data.geography = result.geography;
							if (result.mapsError) data.mapsError = result.mapsError;
							try { data.journeys = await this.source.journeys(this.journeyPanel.mode); }
							catch (error) { data.journeysError = error instanceof Error ? error.message : String(error); }
						}
					}
				} catch (error) { failure = error instanceof Error ? error.message : String(error); }
				if (generation !== this.generation || page !== this.page) return;
				if (failure) { this.message(`Could not read the Series statistics: ${failure}`); return; }
				if (!data) { this.message(message); return; }
				const signature = JSON.stringify([page, this.presence, this.comparison, this.loreType, data]);
				if (signature === this.signature) return;
				this.signature = signature;
				const scroll = this.content.scrollTop;
				this.content.empty();
				const base = data.base;
				if (base.shownScenes < base.trackedScenes) {
					const chip = this.content.createDiv({ cls: 'saga-ps-filter' });
					setIcon(chip.createSpan(), 'filter');
					chip.createSpan({ text: `Base filters show ${num(base.shownScenes)} of ${plural(base.trackedScenes, 'tracked scene')}. Scene-based statistics use the shown scenes.` });
				}
				if (!base.trackedScenes) this.ui.note(this.content, 'No Series member has tracked manuscript scenes yet.');
				const untracked = base.books.filter(book => book.untracked);
				if (untracked.length) this.ui.note(this.content, `Not counted: ${untracked.map(book => `${plural(book.untracked, 'note')} in ${book.name}`).join(', ')} without a scene ID. Activate that project once so Planning tracks its scenes.`);
				const body = this.content.createDiv({ cls: 'saga-ps-page' });
				if (page === 'overview') this.overview(body, data);
				else if (page === 'books') this.books(body, data);
				else if (page === 'characters') this.characters(body, data);
				else if (page === 'storylines') this.storylines(body, data);
				else this.worldbuilding(body, data);
				this.content.scrollTop = scroll;
			}

			// ── Shared pieces ─────────────────────────────────────────────────

			/** Opens the book's `Project statistics.base` (it shows its statistics while that project is active). */
			private openBook(book: SeriesBook, newTab = false): void {
				const folder = host.projectFolder(book.id);
				const file = folder ? this.app.vault.getAbstractFileByPath(`${folder}/${PROJECT_STATISTICS_BASE_FILE}`) : null;
				if (!(file instanceof TFile)) { new Notice(`${book.name} has no ${PROJECT_STATISTICS_BASE_FILE} yet. Activate the project once to create it.`); return; }
				void this.app.workspace.getLeaf(newTab ? 'tab' : false).openFile(file);
			}

			private bookLink(parent: HTMLElement, book: SeriesBook, label = book.name): HTMLElement {
				const button = parent.createEl('button', { cls: 'saga-ps-link', text: label, attr: { type: 'button' } });
				setTooltip(button, book.id === this.base?.activeProjectId ? `Open ${book.name}’s Project statistics` : `Open ${book.name}’s Project statistics (shown while that project is active)`);
				button.addEventListener('click', () => this.openBook(book));
				button.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); this.openBook(book, true); } });
				return button;
			}
			private base: SeriesStatisticsBase | null = null;
			/** Books expanded in Promises & payoffs (view memory only). */
			private readonly expandedPromises = new Set<string>();

			private bookCell(book: SeriesBook): TableCell { return { text: book.name, build: cell => { this.bookLink(cell, book); } }; }

			/** A Chapter of the active book opens in the manuscript view; another book's Chapter is plain text. */
			private chapterCell(chapter: StatisticsChapter, label: string): TableCell {
				return chapter.folder && host.inActiveManuscript(chapter.folder) ? { text: label, build: cell => { this.ui.chapterLink(cell, chapter, label); } } : label;
			}

			/** Books as heatmap columns, headed by their (truncated) name. */
			private bookColumns(books: readonly SeriesBook[]): HeatmapColumn[] {
				return books.map((book, index) => ({ index, name: book.name, size: book.core.scenes.length,
					header: cell => { setTooltip(this.bookLink(cell, book, String(index + 1)), book.name); } }));
			}

			private bookLegend(parent: HTMLElement, books: readonly SeriesBook[]): void {
				parent.createDiv({ cls: 'saga-ps-note', text: books.map((book, index) => `${index + 1}. ${book.name}`).join(' · ') });
			}

			private presenceToggle(el: HTMLElement): void {
				this.ui.segmented(el, [{ id: 'assigned', label: 'Assigned' }, { id: 'mentioned', label: 'Mentioned' }], this.presence,
					mode => { this.presence = mode; void this.render(); });
			}

			private characterHeatmap(parent: HTMLElement, base: SeriesStatisticsBase, rows: readonly SeriesCharacterRow[]): void {
				this.ui.heatmap(parent, this.bookColumns(base.books), rows.map(row => ({ label: row.ref.name, path: row.ref.path, cells: row.cells, counts: row.counts })),
					this.presence === 'assigned' ? 'assigned characters' : 'character mentions');
			}

			private storylineHeatmap(parent: HTMLElement, base: SeriesStatisticsBase, rows: readonly SeriesStorylineRow[]): void {
				this.ui.heatmap(parent, this.bookColumns(base.books), rows.map(row => ({ label: row.name, path: row.segments[0]?.path ?? null, color: row.color,
					cells: row.cells, counts: row.scenes.map(list => list.length), outlined: row.segment })), 'Series storylines');
			}

			/** Connected storylines first (spanning most books), then local ones; Plotlines before Threads within each. */
			private majorStorylines(rows: readonly SeriesStorylineRow[]): SeriesStorylineRow[] {
				return [...rows].filter(row => row.books).sort((left, right) => Number(right.connected) - Number(left.connected) || right.books - left.books
					|| (left.kind === right.kind ? 0 : left.kind === 'plotline' ? -1 : 1) || right.totalScenes - left.totalScenes);
			}

			private threadSummary(rows: readonly SeriesStorylineRow[]) {
				const threads = rows.filter(row => row.kind === 'thread');
				return { total: threads.length, resolved: threads.filter(row => row.state === 'resolved').length,
					ongoing: threads.filter(row => row.state === 'ongoing').length, unresolved: threads.filter(row => row.state === 'unresolved').length };
			}

			/** Newly introduced Lore per book, for all types or the chosen one. */
			private growthBars(parent: HTMLElement, base: SeriesStatisticsBase): void {
				const type = base.lore.typeOrder.includes(this.loreType) ? this.loreType : ALL_TYPES;
				this.ui.bars(parent, base.books.map((book, index) => {
					const introduced = base.lore.introduced[index]!;
					const value = type ? introduced.byType[type] ?? 0 : introduced.paths.length;
					const breakdown = Object.entries(introduced.byType).sort(([, a], [, b]) => b - a).map(([name, count]) => `${name}: ${num(count)}`).join('\n');
					return { label: `${index + 1}`, value, tip: `${book.name}\n${plural(value, 'new Lore note')}${!type && breakdown ? `\n${breakdown}` : ''}`, open: () => this.choose('worldbuilding') };
				}), { values: true });
				this.bookLegend(parent, base.books);
			}

			private typeSelect(el: HTMLElement, base: SeriesStatisticsBase): void {
				const types = base.lore.types.filter(row => row.notes).map(row => ({ id: row.type, label: row.type }));
				this.ui.select(el, 'Lore type', [{ id: ALL_TYPES, label: 'All types' }, ...types], types.some(row => row.id === this.loreType) ? this.loreType : ALL_TYPES,
					value => { this.loreType = value; void this.render(); });
			}

			// ── Overview ──────────────────────────────────────────────────────

			private overview(body: HTMLElement, data: PageData): void {
				const { base } = data, books = base.books;
				this.base = base;
				const words = books.reduce((sum, book) => sum + book.core.totals.words, 0), scenes = base.shownScenes;
				const chapters = books.reduce((sum, book) => sum + bookChapters(book.core).length, 0);
				const connected = base.storylines.filter(row => row.connected);
				const threads = this.threadSummary(base.storylines);
				const used = base.lore.rows.filter(row => row.appearances.length).length;
				this.ui.cards(body, [
					{ icon: 'book-open', label: 'Total Series words', value: num(words), detail: `across ${plural(books.length, 'book')}`, page: 'books' },
					{ icon: 'layers', label: 'Books', value: num(books.length), detail: `${num(books.filter(book => book.core.scenes.length).length)} with shown scenes`, page: 'books' },
					{ icon: 'file-text', label: 'Chapters', value: num(chapters), detail: books.length ? `avg ${num(share(chapters, books.length))} per book` : undefined, page: 'books' },
					{ icon: 'clapperboard', label: 'Scenes', value: num(scenes), detail: books.length ? `avg ${num(share(scenes, books.length))} per book` : undefined, page: 'books' },
					{ icon: 'library', label: 'Shared lore', value: base.loreReady ? num(base.lore.total) : '—', detail: base.loreReady ? `${num(used)} in the narrative` : 'Lore index not ready', page: 'worldbuilding' },
					{ icon: 'git-branch', label: 'Series storylines', value: num(connected.length),
						detail: `${num(connected.filter(row => row.kind === 'plotline').length)} plotlines · ${num(connected.filter(row => row.kind === 'thread').length)} threads`, page: 'storylines' },
					{ icon: 'check-circle', label: 'Threads resolved', value: `${num(threads.resolved)} / ${num(threads.total)}`, detail: `${num(threads.ongoing)} ongoing`,
						ring: share(threads.resolved, threads.total), page: 'storylines' },
				]);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const comparison = this.ui.panel(grid, 'Book comparison', 'Manuscript size by book. Click a bar to open its Project statistics.', {
					control: el => this.ui.segmented(el, [{ id: 'words', label: 'Words' }, { id: 'scenes', label: 'Scenes' }, { id: 'chapters', label: 'Chapters' }] as const,
						this.comparison, value => { this.comparison = value; void this.render(); }) });
				this.bookBars(comparison, books);
				const characters = this.ui.panel(grid, 'Character continuity', this.presence === 'assigned' ? 'POV and assigned characters by book' : 'Characters mentioned by book',
					{ control: el => this.presenceToggle(el), page: 'characters' });
				this.characterHeatmap(characters, base, seriesCharacters(books, base.cast, this.presence).slice(0, 8));
				const storylines = this.ui.panel(grid, 'Storyline continuity', 'Major storylines across the Series', { page: 'storylines' });
				if (!base.storylines.length) this.ui.note(storylines, 'No Plotlines or Threads in this Series yet.');
				else this.storylineHeatmap(storylines, base, this.majorStorylines(base.storylines).slice(0, 10));
				const growth = this.ui.panel(grid, 'Worldbuilding growth', 'Shared Lore appearing in the narrative for the first time, by book',
					{ control: el => this.typeSelect(el, base), page: 'worldbuilding' });
				if (!base.loreReady) this.ui.note(growth, 'The Lore index is not ready for this Series.');
				else this.growthBars(growth, base);
				const overview = this.ui.panel(body, 'Series overview', 'Books in Series order', { wide: true, page: 'books' });
				this.bookTable(overview, base);
			}

			private bookBars(parent: HTMLElement, books: readonly SeriesBook[]): void {
				const value = (book: SeriesBook) => this.comparison === 'words' ? book.core.totals.words : this.comparison === 'scenes' ? book.core.scenes.length : bookChapters(book.core).length;
				this.ui.bars(parent, books.map((book, index) => ({ label: `${index + 1}`, value: value(book),
					tip: `${book.name}\n${plural(book.core.totals.words, 'word')} · ${plural(bookChapters(book.core).length, 'chapter')} · ${plural(book.core.scenes.length, 'scene')}`,
					open: () => this.openBook(book) })), { values: true });
				this.bookLegend(parent, books);
			}

			private bookTable(parent: HTMLElement, base: SeriesStatisticsBase): void {
				const cast = seriesCharacters(base.books, base.cast, 'assigned');
				const hasTargets = base.books.some(book => book.wordGoal);
				this.ui.table(parent, ['Book', 'Words', ...(hasTargets ? ['Whole-book target'] : []), 'Scenes', 'Chapters', 'POV characters', 'Characters', 'Storylines', 'New lore', 'Last edited'], base.books.map((book, index) => [
					this.bookCell(book), num(book.core.totals.words), ...(hasTargets ? [book.wordGoal ? num(book.wordGoal) : '—'] : []), num(book.core.scenes.length), num(bookChapters(book.core).length),
					num(new Set(book.core.scenes.flatMap(scene => scene.pov ? [scene.pov.key] : [])).size),
					num(cast.filter(row => row.counts[index]).length),
					num(base.storylines.filter(row => row.scenes[index]!.length || row.segment[index]).length),
					base.loreReady ? num(base.lore.introduced[index]!.paths.length) : '—', date(book.lastEdited)]),
				'No books yet.', { bar: base.books.map(book => book.core.totals.words) });
				this.ui.note(parent, 'Manuscript status is not tracked by Saga, so it is not shown. Last edited is the newest saved scene of the shown scenes; writing activity and goals are on the Books page.');
			}

			// ── Books ─────────────────────────────────────────────────────────

			private books(body: HTMLElement, data: PageData): void {
				const { base } = data, books = base.books;
				this.base = base;
				const words = books.reduce((sum, book) => sum + book.core.totals.words, 0);
				const structures = books.map(book => bookStructure(book.core));
				this.ui.cards(body, [
					{ icon: 'book-open', label: 'Words', value: num(words), detail: `in ${plural(books.length, 'book')}` },
					{ icon: 'ruler', label: 'Average book', value: num(share(words, books.filter(book => book.core.scenes.length).length)), detail: 'words per book with scenes' },
					{ icon: 'clock', label: 'Reading time', value: duration(words / READING_WORDS_PER_MINUTE), detail: `at ${READING_WORDS_PER_MINUTE} words per minute` },
					{ icon: 'files', label: 'Pages', value: num(Math.ceil(words / WORDS_PER_PAGE)), detail: `at ${WORDS_PER_PAGE} words per page` },
				]);
				const manuscripts = this.ui.panel(body, 'Manuscript comparison', 'Words, chapters, scenes and reading estimates per book', { wide: true,
					control: el => this.ui.segmented(el, [{ id: 'words', label: 'Words' }, { id: 'scenes', label: 'Scenes' }, { id: 'chapters', label: 'Chapters' }] as const,
						this.comparison, value => { this.comparison = value; void this.render(); }) });
				this.bookBars(manuscripts, books);
				this.ui.table(manuscripts, ['Book', 'Words', 'Chapters', 'Scenes', 'Reading time', 'Pages'], books.map((book, index) => [
					this.bookCell(book), num(structures[index]!.words), num(structures[index]!.chapters), num(structures[index]!.scenes),
					structures[index]!.words ? duration(structures[index]!.words / READING_WORDS_PER_MINUTE) : '—', num(Math.ceil(structures[index]!.words / WORDS_PER_PAGE))]),
				'No books yet.', { bar: structures.map(row => row.words) });
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const structure = this.ui.panel(grid, 'Structural comparison', 'Chapter and scene lengths per book (words)');
				this.ui.table(structure, ['Book', 'Avg chapter', 'Avg scene', 'Median scene', 'Shortest', 'Longest'], books.map((book, index) => {
					const row = structures[index]!;
					return [this.bookCell(book), row.chapters ? num(row.averageChapter) : '—', row.scenes ? num(row.averageScene) : '—', row.scenes ? num(row.medianScene) : '—',
						row.shortest ? { text: num(row.shortest.words), path: row.shortest.path } : '—', row.longest ? { text: num(row.longest.words), path: row.longest.path } : '—'];
				}));
				const composition = this.ui.panel(grid, 'Narrative composition', 'POV characters, storylines and Lore per book');
				const cast = seriesCharacters(books, base.cast, 'assigned');
				this.ui.table(composition, ['Book', 'POV', 'Characters', 'Plotlines', 'Threads', 'Lore used'], books.map((book, index) => {
					const lore = base.lore.perBook[index]!;
					return [this.bookCell(book), num(new Set(book.core.scenes.flatMap(scene => scene.pov ? [scene.pov.key] : [])).size), num(cast.filter(row => row.counts[index]).length),
						num(base.storylines.filter(row => row.kind === 'plotline' && row.scenes[index]!.length).length),
						num(base.storylines.filter(row => row.kind === 'thread' && row.scenes[index]!.length).length),
						base.loreReady ? num(lore.assigned + lore.mentioned) : '—'];
				}));
				const distribution = this.ui.panel(body, 'Manuscript distribution', 'Chapter word counts across the Series, book by book', { wide: true });
				const bars = books.flatMap((book, index) => bookChapters(book.core).map(chapter => ({ label: `${index + 1}.${chapter.number}`, value: chapter.words,
					tip: `${book.name} · ${chapter.name}\n${plural(chapter.words, 'word')} · ${plural(chapter.scenes.length, 'scene')}`,
					...(chapter.folder && host.inActiveManuscript(chapter.folder) ? { open: () => host.openChapter(chapter.folder!) } : {}) })));
				this.ui.bars(distribution, bars, { values: bars.length <= 16 });
				this.ui.note(distribution, 'Labels are book.chapter. Chapters of the active book open in the manuscript view.');
				const summaries = this.ui.panel(body, 'Book summaries', 'Expand a book for its chapters, or open its Project statistics', { wide: true });
				books.forEach(book => {
					const details = summaries.createEl('details', { cls: 'saga-ps-details saga-ps-book' });
					const summary = details.createEl('summary');
					summary.setText(`${book.name} · ${plural(book.core.totals.words, 'word')} · ${plural(bookChapters(book.core).length, 'chapter')} · ${plural(book.core.scenes.length, 'scene')}`);
					const inner = details.createDiv({ cls: 'saga-ps-book-body' });
					this.ui.action(inner, `Open ${book.name}’s Project statistics`, 'Detailed statistics for this book (shown while that project is active)', () => this.openBook(book));
					if (!book.manuscriptRoot) this.ui.note(inner, 'This project has no ready manuscript folder.');
					this.ui.table(inner, ['Chapter', 'Words', 'Scenes', 'Avg scene'], book.core.chapters.filter(chapter => chapter.scenes.length).map(chapter => {
						const label = chapter.number === null ? chapter.name : `${chapter.number}. ${chapter.name}`;
						return [this.chapterCell(chapter, label), num(chapter.words), num(chapter.scenes.length), num(share(chapter.words, chapter.scenes.length))];
					}), 'No shown scenes in this book.', { bar: book.core.chapters.filter(chapter => chapter.scenes.length).map(chapter => chapter.words) });
				});
				if (data.revision?.length) this.revisionPanel(body, data.revision);
				const writing = data.writing;
				writingActivityPanel(this.ui, body, writing?.summary ?? null, { subject: 'this Series', open: () => host.writingHistory.open(seriesScope(base.series.id)),
					books: books.map(book => ({ cell: this.bookCell(book), recent: writing?.recent.find(row => row.projectId === book.id) ?? null,
						total: writing?.total.find(row => row.projectId === book.id) ?? null })) });
			}

			/**
			 * Revision per book, then each pass: a Series pass is aggregated over the books where it applies by its shared ID
			 * (never by name); a book's own passes are listed with that book.
			 */
			private revisionPanel(body: HTMLElement, revision: readonly RevisionBookStatistics[]): void {
				const panel = this.ui.panel(body, 'Revision', 'Revision passes of each book’s shown scenes. Series passes are combined across the books that use them; modified since review is never counted as complete.', { wide: true });
				for (const book of revision) for (const problem of book.problems) this.ui.note(panel, `${book.name}: ${problem}`);
				if (!revision.some(book => book.passes.length)) { this.ui.note(panel, 'No revision passes yet. Add them in Scene overview → Revision.'); return; }
				const totals = emptyCounts();
				let scenes = 0, completeScenes = 0, unresolved = 0;
				for (const book of revision) {
					for (const key of ['pairs', 'complete', 'modified', 'unavailable', 'none'] as const) totals[key] += book.progress.totals[key];
					if (book.passes.length) { scenes += book.progress.scenes; completeScenes += book.progress.completeScenes; }
					unresolved += book.progress.unresolved;
				}
				const names = new Map(revision.map(book => [book.projectId, book.name]));
				this.ui.revisionChart(panel, { totals, scenes, completeScenes, unresolved, groups: [
					{ title: 'By book', rows: revision.map(book => ({ label: book.name, detail: book.passes.length ? plural(book.passes.length, 'pass', 'passes') : 'no passes', counts: book.progress.totals })) },
					{ title: 'By pass', rows: seriesRevisionRows(revision).map(row => ({ label: row.name, counts: row.counts,
						detail: row.owner === 'series' ? `Series · ${plural(row.books, 'book')}` : names.get(row.projectId ?? '') ?? '' })) },
				] });
			}

			/** Writing recorded while projects belonged to this Series, from Writing History's aggregate (revision-validated cache). */
			private writingData(seriesId: string): PageData['writing'] {
				const writing = host.writingHistory, aggregate = writing.aggregate();
				if (!aggregate) return null;
				if (this.writing?.aggregate !== aggregate) this.writing = new WritingHistoryReader(aggregate);
				const scope = seriesScope(seriesId), today = writing.today();
				const summary = writingActivitySummary(this.writing.history(scope), scope, writing.goals(), today, writing.trackingStart());
				return { summary, recent: projectBreakdown(aggregate, scope, { from: addDays(today, 1 - RECENT_ACTIVITY_DAYS), to: today }),
					total: projectBreakdown(aggregate, scope, { from: '0001-01-01', to: '9999-12-31' }) };
			}

			// ── Characters ────────────────────────────────────────────────────

			private characters(body: HTMLElement, data: PageData): void {
				const { base } = data, books = base.books;
				this.base = base;
				const rows = seriesCharacters(books, base.cast, this.presence);
				const assigned = this.presence === 'assigned' ? rows : seriesCharacters(books, base.cast, 'assigned');
				const pov = seriesPov(books);
				this.ui.cards(body, [
					{ icon: 'users', label: 'Characters', value: num(rows.length), detail: this.presence === 'assigned' ? 'assigned in the shown scenes' : 'mentioned in the shown scenes' },
					{ icon: 'repeat', label: 'Recurring', value: num(rows.filter(row => row.books > 1).length), detail: 'in two or more books' },
					{ icon: 'eye', label: 'POV characters', value: num(pov.filter(row => row.ref).length), detail: `${plural(pov.find(row => !row.ref)?.totalScenes ?? 0, 'scene')} without POV` },
					{ icon: 'user-plus', label: 'New in the latest book', value: books.length ? num(rows.filter(row => row.first === books.length - 1).length) : '—', detail: books.at(-1)?.name },
				]);
				const matrix = this.ui.panel(body, 'Character continuity', this.presence === 'assigned'
					? 'Share of each book’s scenes with the character as POV or assigned character' : 'Share of each book’s scenes linking to the character (automatic or manual links)',
				{ wide: true, control: el => this.presenceToggle(el) });
				this.characterHeatmap(matrix, base, rows);
				this.bookLegend(matrix, books);
				const bookName = (index: number | null) => index === null ? '—' : books[index]!.name;
				if (rows.length) this.ui.table(matrix, ['Character', 'Scenes', 'POV scenes', 'Books', 'First', 'Last', 'Books absent'], rows.map(row => [
					{ text: row.ref.name, path: row.ref.path }, num(row.scenes), num(row.povScenes), num(row.books), bookName(row.first), bookName(row.last), row.gaps ? num(row.gaps) : '—']),
				undefined, { bar: rows.map(row => row.scenes) });
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const changes = this.ui.panel(grid, 'New and returning characters', 'Introduced, returning from an earlier book, or absent after appearing before');
				const perBook = castChanges(rows, books.length);
				this.ui.table(changes, ['Book', 'New', 'Returning', 'Absent'], books.map((book, index) => [this.bookCell(book),
					num(perBook[index]!.introduced.length), num(perBook[index]!.returning.length), num(perBook[index]!.absent.length)]));
				books.forEach((book, index) => {
					const paths = perBook[index]!.introduced.flatMap(ref => ref.path ? [ref.path] : []);
					this.ui.paths(changes, `${book.name}: ${plural(perBook[index]!.introduced.length, 'new character')}`, paths);
				});
				const prominence = this.ui.panel(grid, 'Character prominence', 'Most featured across the Series: assigned scenes and mention-only scenes');
				const mentioned = this.presence === 'mentioned' ? rows : seriesCharacters(books, base.cast, 'mentioned');
				const top = assigned.slice(0, 15);
				this.ui.table(prominence, ['Character', 'Assigned', 'Mentioned', 'Books'], top.map(row => {
					const links = mentioned.find(item => item.ref.key === row.ref.key);
					return [{ text: row.ref.name, path: row.ref.path }, num(row.scenes), links ? num(links.scenes) : '0', num(row.books)];
				}), 'No character is assigned yet.', { bar: top.map(row => row.scenes) });
				const evolution = this.ui.panel(body, 'POV evolution', 'Words told from each point of view, book by book', { wide: true });
				this.ui.table(evolution, ['POV', ...books.map((_, index) => `Book ${index + 1}`), 'Total'], pov.map(row => [
					row.ref ? { text: row.ref.name, path: row.ref.path } : 'No POV', ...row.words.map((words, index) => words ? `${num(words)} (${num(row.scenes[index]!)})` : '—'), num(row.totalWords)]),
				'No scenes shown.', { bar: pov.map(row => row.totalWords) });
				this.ui.note(evolution, 'Words (scenes) per book.');
				this.bookLegend(evolution, books);
				const lower = body.createDiv({ cls: 'saga-ps-grid-2' });
				const relationships = this.ui.panel(lower, 'Character relationships', 'Characters explicitly assigned to the same scenes, and the books they share');
				const pairs = seriesIntersections(books);
				this.ui.table(relationships, ['Characters', 'Scenes', 'Books'], pairs.map(row => [
					{ text: '', build: cell => { this.ui.link(cell, row.a.name, row.a.path); cell.createSpan({ cls: 'saga-ps-muted', text: ' & ' }); this.ui.link(cell, row.b.name, row.b.path); } },
					{ text: plural(row.scenes, 'scene'), path: row.firstScene }, row.perBook.flatMap((count, index) => count ? [String(index + 1)] : []).join(', ')]),
				'No scene assigns two characters yet.', { bar: pairs.map(row => row.scenes) });
				const chronology = this.ui.panel(lower, 'Character chronology', 'Timeline events naming each character, and recorded Historical Lore states');
				this.characterChronology(chronology, base, data.chronology);
			}

			private characterChronology(parent: HTMLElement, base: SeriesStatisticsBase, chronology: SeriesChronology | undefined): void {
				if (!chronology) return;
				const counts = new Map<string, { name: string; path: string | null; books: number[] }>();
				chronology.events.forEach((events, index) => {
					for (const event of events) for (const ref of event.characters) {
						const entry = counts.get(ref.key) ?? { name: ref.name, path: ref.path, books: new Array<number>(base.books.length).fill(0) };
						entry.books[index]!++; counts.set(ref.key, entry);
					}
				});
				const rows = [...counts.values()].map(row => ({ ...row, total: row.books.reduce((a, b) => a + b, 0) })).sort((a, b) => b.total - a.total || a.name.localeCompare(b.name)).slice(0, 12);
				const states = new Map(chronology.history?.perNote.map(row => [row.path, row.states] as const) ?? []);
				this.ui.table(parent, ['Character', 'Events', 'Books', 'History states'], rows.map(row => [{ text: row.name, path: row.path }, num(row.total),
					row.books.flatMap((count, index) => count ? [String(index + 1)] : []).join(', '), row.path && states.has(row.path) ? num(states.get(row.path)!) : '—']),
				'No Timeline event names a character.', { bar: rows.map(row => row.total) });
				if (!chronology.history) this.ui.note(parent, 'Lore history needs ready Lore and Planning roots.');
			}

			// ── Storylines ────────────────────────────────────────────────────

			private storylines(body: HTMLElement, data: PageData): void {
				const { base } = data, books = base.books;
				this.base = base;
				const rows = this.majorStorylines(base.storylines);
				const connected = base.storylines.filter(row => row.connected), threads = this.threadSummary(base.storylines);
				const gapped = rows.filter(row => row.gaps.length);
				this.ui.cards(body, [
					{ icon: 'link', label: 'Series storylines', value: num(connected.length), detail: `${num(connected.filter(row => row.books > 1).length)} across several books` },
					{ icon: 'git-branch', label: 'Plotlines', value: num(base.storylines.filter(row => row.kind === 'plotline').length), detail: 'connected and local' },
					{ icon: 'list-checks', label: 'Threads', value: num(threads.total), detail: `${num(threads.ongoing)} ongoing · ${num(threads.unresolved)} unresolved` },
					{ icon: 'check-circle', label: 'Threads resolved', value: `${num(threads.resolved)} / ${num(threads.total)}`, ring: share(threads.resolved, threads.total) },
					{ icon: 'unlink', label: 'Continuity gaps', value: num(gapped.length), detail: 'storylines skipping a book' },
				]);
				if (base.storylineIssues) this.ui.note(body, `${plural(base.storylineIssues, 'Series storyline issue')} (malformed IDs, conflicts or ambiguous project folders) ${base.storylineIssues === 1 ? 'is' : 'are'} left out; review them in the Plot panel.`);
				if (!base.storylines.length) { this.ui.note(body, 'No Plotlines or Threads in this Series yet. Create them from the Plot panel.'); this.promises(body, data); return; }
				const matrix = this.ui.panel(body, 'Storyline continuity', 'Share of each book’s scenes linked to the storyline; an outlined cell continues there without linked scenes', { wide: true });
				this.storylineHeatmap(matrix, base, rows);
				this.bookLegend(matrix, books);
				const total = Math.max(1, books.reduce((sum, book) => sum + book.core.totals.words, 0));
				const coverage = this.ui.panel(body, 'Narrative coverage', 'Scenes and words linked to each storyline across the Series', { wide: true });
				this.ui.table(coverage, ['Storyline', 'Kind', 'Books', 'Scenes', 'Words', 'Share', 'Status'], rows.map(row => [
					{ text: row.name, path: row.segments[0]?.path ?? null }, `${row.kind === 'plotline' ? 'Plotline' : 'Thread'}${row.connected ? '' : ' (local)'}`,
					row.segment.flatMap((present, index) => present ? [String(index + 1)] : []).join(', ') || '—', num(row.totalScenes), num(row.totalWords), pct(row.totalWords / total),
					row.kind === 'thread' ? row.state === 'resolved' ? `Resolved in ${books[row.resolvedIn!]!.name}` : row.state === 'ongoing' ? 'Ongoing' : 'Unresolved'
						: row.latestStatus ? `${row.latestStatus.status} (${books[row.latestStatus.book]!.name})` : '—']),
				undefined, { bar: rows.map(row => row.totalWords) });
				if (rows.some(row => row.conflict)) this.ui.note(coverage, 'A storyline with more than one note in one book is in conflict; its scenes are counted once per scene.');
				this.promises(body, data);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const movement = this.ui.panel(grid, 'Introductions and conclusions', 'Storylines beginning, continuing, last appearing or resolved in each book');
				const perBook = storylineMovement(rows, books.length);
				this.ui.table(movement, ['Book', 'Begin', 'Continue', 'Last seen', 'Resolved'], books.map((book, index) => [this.bookCell(book),
					num(perBook[index]!.begins.length), num(perBook[index]!.continues.length), num(perBook[index]!.ends.length), num(perBook[index]!.resolved.length)]));
				books.forEach((book, index) => this.ui.paths(movement, `${book.name}: ${plural(perBook[index]!.begins.length, 'storyline')} begin`,
					perBook[index]!.begins.flatMap(row => row.segments.find(segment => segment.projectId === book.id)?.path ?? row.segments[0]?.path ?? []), 'storyline'));
				this.ui.note(movement, '“Last seen” lists storylines whose final appearance is before the latest book (resolved Threads excluded).');
				const resolution = this.ui.panel(grid, 'Thread resolution', 'Resolved in some book, ongoing in the latest book, or unresolved and not continued');
				if (!threads.total) this.ui.note(resolution, 'No Threads in this Series yet.');
				else {
					this.ui.meters(resolution, [
						{ label: 'Resolved', value: threads.resolved, total: threads.total },
						{ label: 'Ongoing', value: threads.ongoing, total: threads.total },
						{ label: 'Unresolved', value: threads.unresolved, total: threads.total },
					]);
					this.ui.note(resolution, 'A Thread counts as resolved when a segment’s note is marked resolved (the Plot panel writes this for a Resolution card).');
					this.ui.paths(resolution, `${plural(threads.unresolved, 'unresolved thread')} not continued in the latest book`,
						rows.filter(row => row.state === 'unresolved').flatMap(row => row.segments.at(-1)?.path ?? []), 'storyline');
				}
				const gaps = this.ui.panel(grid, 'Continuity gaps', 'Books inside a storyline’s span where it has no note or linked scene, or a note without scenes');
				this.ui.table(gaps, ['Storyline', 'Missing from', 'No linked scenes in'], rows.filter(row => row.gaps.length || row.silent.length).map(row => [
					{ text: row.name, path: row.segments[0]?.path ?? null }, row.gaps.map(index => books[index]!.name).join(', ') || '—', row.silent.map(index => books[index]!.name).join(', ') || '—']),
				'Every storyline appears in each book of its span.');
				const convergence = this.ui.panel(grid, 'Convergence', 'Scenes linked to two or more storylines');
				const converging = storylineConvergence(books);
				this.ui.meters(convergence, books.map((book, index) => ({ label: book.name, value: converging.perBook[index]!.converging, total: converging.perBook[index]!.scenes,
					text: `${num(converging.perBook[index]!.converging)} / ${num(converging.perBook[index]!.scenes)}` })));
				const names = new Map(base.storylines.map(row => [row.key, row.name] as const));
				this.ui.table(convergence, ['Scene', 'Book', 'Storylines'], converging.top.map(row => [{ text: manuscriptName(row.path), path: row.path }, String(row.book + 1),
					{ text: String(row.keys.length), build: cell => { cell.setText(String(row.keys.length)); setTooltip(cell, row.keys.map(key => names.get(key) ?? key).join('\n')); } }]),
				'No scene links two storylines yet.', { bar: converging.top.map(row => row.keys.length) });
			}

			/** Totals over the books whose Canvas was read, then each book in Series order. A Promise belongs to its own book. */
			private promises(body: HTMLElement, data: PageData): void {
				const { base } = data, books = data.promises ?? [];
				const panel = this.ui.panel(body, 'Promises & payoffs', 'Promise cards from each book’s Planning Canvas.', { wide: true });
				const totals = seriesPromiseTotals(books);
				const { main, side } = this.ui.promiseLayout(panel);
				this.ui.expandableTable(main, ['Book', 'Promises', 'Resolved', 'Unresolved', 'Needs attention', 'Completion'], base.books.map((book, index) => {
					const row = books[index], summary = row?.summary;
					const cells = !row || !summary ? [this.bookCell(book), '—', '—', '—', '—', '—']
						: [this.bookCell(book), num(summary.promises), num(summary.paidOff), num(summary.unresolved), num(summary.withIssues + row.problems.length), summary.promises ? pct(share(summary.paidOff, summary.promises)) : '—'];
					const toggle = (open: boolean) => { if (open) this.expandedPromises.add(book.id); else this.expandedPromises.delete(book.id); };
					return { cells, label: book.name, open: this.expandedPromises.has(book.id), toggle,
						...(row && (row.promises.length || row.problems.length) ? { detail: (parent: HTMLElement) => {
							// Only the active book's Canvas can be revealed; another book's cards keep their tooltips and scene links.
							const reveal = book.id === base.activeProjectId;
							if (row.promises.length) this.ui.promiseTable(parent, row.promises, reveal);
							this.ui.promiseCardProblems(parent, row.problems, reveal);
						} } : {}) };
				}));
				for (const row of books) if (row.unavailable) this.ui.note(main, `${base.books.find(book => book.id === row.projectId)!.name} is not counted: ${row.unavailable}.`);
				if (!totals.readable) { this.ui.note(side, 'No book’s Planning Canvas could be read, so promises are unavailable.'); return; }
				this.ui.promiseChart(side, { promises: totals.promises, resolved: totals.paidOff, unresolved: totals.unresolved, withIssues: totals.withIssues, cardProblems: totals.cardProblems });
				if (totals.readable < books.length) this.ui.note(side, `Totals cover ${num(totals.readable)} of ${plural(books.length, 'book')}.`);
			}

			// ── Worldbuilding ─────────────────────────────────────────────────

			private worldbuilding(body: HTMLElement, data: PageData): void {
				const { base } = data, books = base.books, lore = base.lore;
				this.base = base;
				if (!base.loreReady) { this.ui.note(body, 'The Lore index is not ready for this Series. Check the Series Lore root in Settings.'); return; }
				const used = lore.rows.filter(row => row.appearances.length).length;
				const locations = base.locationType ? lore.rows.filter(row => row.type === base.locationType) : [];
				this.ui.cards(body, [
					{ icon: 'library', label: 'Shared lore', value: num(lore.total), detail: `${plural(lore.types.filter(row => row.notes).length, 'type')}` },
					{ icon: 'globe', label: 'Series-wide', value: num(lore.seriesWide), detail: `${num(lore.bookSpecific)} book-specific` },
					{ icon: 'link', label: 'In the narrative', value: num(used), detail: lore.total ? `${pct(share(used, lore.total))} of shared lore` : undefined, ring: share(used, lore.total) },
					{ icon: 'repeat', label: 'Recurring', value: num(lore.recurring.length), detail: 'in two or more books' },
					{ icon: 'map-pin', label: 'Locations', value: base.locationType ? num(locations.length) : '—', detail: base.locationType ? `${num(locations.filter(row => row.appearances.length).length)} in the narrative` : 'no Location type' },
				]);
				if (base.otherLore) this.ui.note(body, `${plural(base.otherLore, 'other note')} in the Series Lore root ${base.otherLore === 1 ? 'applies' : 'apply'} to no current member (unclassified, malformed or stale books) and ${base.otherLore === 1 ? 'is' : 'are'} not counted.`);
				const grid = body.createDiv({ cls: 'saga-ps-grid-2' });
				const inventory = this.ui.panel(grid, 'Shared lore inventory', 'Unique notes per type, each counted once');
				this.ui.table(inventory, ['Type', 'Notes', 'Series-wide', 'Book-specific', 'Used', 'Recurring'], lore.types.map(row => [row.type, num(row.notes), num(row.seriesWide),
					num(row.bookSpecific), num(row.used), num(row.recurring)]), 'No shared Lore yet.', { bar: lore.types.map(row => row.notes) });
				const utilization = this.ui.panel(grid, 'Lore utilization by book', 'Notes applying to each book: assigned to a scene, only mentioned, or not referenced');
				this.ui.utilization(utilization, books.map((book, index) => ({ label: book.name, assigned: lore.perBook[index]!.assigned,
					mentioned: lore.perBook[index]!.mentioned, unreferenced: lore.perBook[index]!.unreferenced })));
				const outside = lore.perBook.map((row, index) => row.outside ? `${books[index]!.name}: ${num(row.outside)}` : '').filter(Boolean);
				if (outside.length) this.ui.note(utilization, `Referenced but not marked for that book (saga-books): ${outside.join(' · ')}. Not counted as use.`);
				this.ui.note(utilization, 'Lore that is not referenced is listed for reference only; it is not treated as incomplete.');
				const growth = this.ui.panel(body, 'Worldbuilding growth', 'Shared Lore appearing in the narrative for the first time, by book and type', { wide: true, control: el => this.typeSelect(el, base) });
				this.growthBars(growth, base);
				const types = lore.typeOrder.filter(type => lore.introduced.some(book => book.byType[type]));
				this.ui.table(growth, ['Type', ...books.map((_, index) => `Book ${index + 1}`), 'Total'], types.map(type => [type,
					...lore.introduced.map(book => book.byType[type] ? num(book.byType[type]) : '—'), num(lore.introduced.reduce((sum, book) => sum + (book.byType[type] ?? 0), 0))]),
				'No shared Lore appears in the shown scenes yet.');
				books.forEach((book, index) => this.ui.paths(growth, `${book.name}: ${plural(lore.introduced[index]!.paths.length, 'note')} introduced`, lore.introduced[index]!.paths));
				const lower = body.createDiv({ cls: 'saga-ps-grid-2' });
				const recurring = this.ui.panel(lower, 'Recurring lore', 'Notes used in two or more books');
				const top = lore.recurring.slice(0, 15);
				this.ui.table(recurring, ['Note', 'Type', 'Books', 'Scenes'], top.map(row => [{ text: row.title, path: row.path }, row.type,
					row.appearances.map(index => String(index + 1)).join(', '), num(loreReferences(row))]), 'No Lore recurs across books yet.', { bar: top.map(row => row.appearances.length) });
				const expansion = this.ui.panel(lower, 'Geographical expansion', 'Locations first encountered, and the most referenced one, per book');
				if (!base.locationType) this.ui.note(expansion, 'No Location type in the Series Lore catalog.');
				else this.ui.table(expansion, ['Book', 'New', 'Used', 'Most referenced'], books.map((book, index) => {
					const here = locations.filter(row => row.assigned[index] || row.mentioned[index]);
					const leader = [...here].sort((a, b) => (b.assigned[index]! + b.mentioned[index]!) - (a.assigned[index]! + a.mentioned[index]!))[0];
					return [this.bookCell(book), num(locations.filter(row => row.first === index).length), num(here.length), leader ? { text: leader.title, path: leader.path } : '—'];
				}));
				const events = data.chronology?.events ?? [], calendar = data.chronology?.calendar;
				// The Series display calendar can be changed here, beside the note naming it (R-19, D-09).
				const owner = { kind: 'series' as const, id: data.base.series.id }, choose = host.calendar?.choose;
				const history = this.ui.panel(lower, 'Historical development', 'Timeline events per book and recorded Historical Lore states',
					calendar?.options.length && choose ? { control: el => { calendarChoiceControl(el, calendar, key => choose(owner, key)); } } : {});
				// Custom calendars: events no conversion brings onto the Series display calendar are neither dated nor undated.
				const off = calendar?.excluded.length ? calendar : null;
				this.ui.table(history, ['Book', 'Events', 'Dated', 'Undated', ...off ? [`Not on ${off.name}`] : []], books.map((book, index) => {
					const own = events[index] ?? [];
					return [this.bookCell(book), num(own.length), num(own.filter(event => event.date).length), num(own.filter(event => !event.date && !event.calendarExclusion).length),
						...off ? [num(own.filter(event => event.calendarExclusion).length)] : []];
				}), undefined, { bar: books.map((_, index) => events[index]?.length ?? 0) });
				if (calendar) this.ui.note(history, `Dated on ${calendar.name}, the calendar the Series Timeline shows.`);
				if (data.chronology?.history) this.ui.history(history, data.chronology.history, 'No shared Lore note records history yet.');
				else this.ui.note(history, 'Lore history needs ready Lore and Planning roots.');
				const geography = this.ui.panel(lower, 'Population and geography', 'Shared Location Lore; authored populations only, never summed across nested kinds');
				this.geography(geography, data);
				const journeys = this.ui.panel(body, 'Journeys', 'Distance and estimated travel time per character across the books, from the Timeline journeys on the Series maps and atlas', { wide: true,
					control: el => this.ui.segmented(el, JOURNEY_MODES, this.journeyPanel.mode, mode => { this.journeyPanel.mode = mode; void this.render(); }) });
				renderJourneys(this.ui, journeys, data.journeys ?? null, data.journeysError, this.journeyPanel);
			}

			private geography(parent: HTMLElement, data: PageData): void {
				const geography = data.geography;
				if (!geography || !geography.total) { this.ui.note(parent, 'No shared Location Lore yet.'); return; }
				this.ui.meters(parent, geography.kinds.map(kind => ({ label: kind.name, icon: 'map-pin', value: kind.count, total: geography.total, text: plural(kind.count, 'location') })));
				if (geography.population.known) {
					this.ui.table(parent, ['Kind', 'Known total', 'Locations'], geography.population.byKind.map(row => [row.name, num(row.total), num(row.count)]), undefined,
						{ bar: geography.population.byKind.map(row => row.count) });
					this.ui.table(parent, ['Largest settlements', 'Kind', 'Population'], geography.population.largest.map(row => [{ text: row.title, path: row.path }, row.kind, num(row.population)]),
						'No City or Village has a population yet.', { bar: geography.population.largest.map(row => row.population) });
				} else this.ui.note(parent, 'No Location has a population yet.');
				const maps = geography.maps;
				if (data.mapsError) this.ui.note(parent, `Maps could not be read: ${data.mapsError}`);
				else if (maps) this.ui.note(parent, `${plural(geography.settlements.cities, 'city', 'cities')} · ${plural(geography.settlements.villages, 'village')}. Mapped: ${num(maps.ownMap)} with their own map, ${num(maps.placedOnly)} placed on a map only, ${num(maps.unmapped)} unmapped.`);
				else this.ui.note(parent, 'Maps need ready Lore and Planning roots.');
				if (maps) this.ui.paths(parent, plural(maps.unmapped, 'unmapped location'), maps.unmappedList, 'location');
			}
		}

		return plugin.registerBasesView(SERIES_STATISTICS_VIEW, {
			name: 'Series statistics',
			icon: 'library',
			factory: (controller, containerEl) => new SeriesStatisticsView(controller, containerEl),
		});
	}
	return false;
}

