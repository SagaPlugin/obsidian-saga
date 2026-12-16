import { BasesView, Component, MarkdownRenderer, Modal, Notice, getFrontMatterInfo, requireApiVersion, setIcon, setTooltip, type Plugin, type QueryController } from 'obsidian';
import { changeExplorerSavedViews, explorerSavedViews, explorerViewOwners, moveExplorerColumn, orderExplorerColumns, readExplorerColumnOrder, readExplorerTableOptions, sameExplorerOwner,
	type LoreExplorerPresentation, type LoreExplorerSavedView, type LoreExplorerViewOwner } from '../lore/explorer/lore-explorer-presets';
import { PLOTLINE_BASE_PROJECT_KEY } from '../planning/storylines/planning-plotline-base';
import {
	diffProse,
	discoverLoreColumns,
	emptyLoreValue,
	filterLoreNotes,
	headingLabel,
	historyValueText,
	itemCertainty,
	LORE_CARD_PROPERTY_LIMIT,
	LORE_CERTAINTY_LABELS,
	LORE_EXPLORER_PROPERTIES_KEY,
	LORE_EXPLORER_SERIES_KEY,
	LORE_EXPLORER_VIEW,
	LORE_SCOPE_LABELS,
	LORE_SCOPES,
	loreAppliesToBook,
	loreApplicabilityText,
	loreStateComparison,
	loreStateEntries,
	loreStateTimeline,
	loreTypeOptions,
	loreValueText,
	lorePropertyKind,
	loreFieldKey,
	loreStateItemCertainty,
	markWordChanges,
	noteCertainty,
	parsePropertyChoices,
	propertyColumnId,
	propertyKey,
	sectionExcerpt,
	sortLoreNotes,
	typeSelectionKey,
	visibleLoreColumns,
	wikilinkOf,
	type LoreCertainty,
	type LoreComparisonItem,
	type LoreComparisonSide,
	type LoreExplorerNote,
	type LorePropertyColumn,
	type LorePropertyValue,
	type LoreScopeClass,
	type LoreSort,
	type LoreStateEntry,
	type LoreStateTimeline,
} from '../lore/explorer/lore-explorer';
import { LoreExplorerSource, type LoreExplorerHost, type LoreExplorerScope, type LoreHistoryEntry } from '../lore/explorer/lore-explorer-source';
import { resolveActiveLoreImage } from '../lore/images/lore-images';
import { bindSearchDropdown, type SearchDropdownBinding } from '../shared/search-dropdown';
import { historyRecordResolution } from '../lore/history/ui/lore-history-surface';
import { historyNavigationStops, type HistoryNavigationStop } from '../lore/history/lore-history-navigation';
import type { HistoryCursor, HistoryChronology } from '../lore/history/lore-history-chronology';
import type { HistoryItemResolution, HistoryResolution } from '../lore/history/lore-history-resolver';
import type { HistoryItem, HistoryState, ItemValue } from '../lore/history/lore-history-model';
import type { LorePropertyTypeRegistry } from '../lore/types/lore-property-types';
import type { TimelineMode } from '../timeline/timeline-view-model';
import { chronologyDateText } from '../timeline/timeline-chronology';
import { chronologyExclusionText } from '../timeline/calendar/calendar-chronology';
import { calendarChoiceButton, showCalendarChoiceMenu } from '../timeline/calendar/calendar-choice-control';
import { isDomInstance } from '../shared/dom-instance';

type Tab = 'lore' | 'chronology';
type ChronologyMode = 'point' | 'lore' | 'compare';
type ReadyEntry = Extract<LoreHistoryEntry, { status: 'ready' }>;
const PAGE_SIZES = [50, 100, 250] as const;
const TABLE_COLUMNS_KEY = 'sagaLoreTableColumns';
const COLUMN_WIDTHS_KEY = 'sagaLoreColumnWidths';
const COLUMN_ORDER_KEY = 'sagaLoreColumnOrder';
const PREVIEW_FONT_KEY = 'sagaLorePreviewFontSize';
const TABLE_OPTIONS_KEY = 'sagaLoreTableOptions';
const SAVED_VIEW_KEY = 'sagaLoreSavedView';
const MIN_COLUMN_WIDTH = 64, MAX_COLUMN_WIDTH = 1200;
type TableColumn = Omit<LorePropertyColumn, 'kind'> & { kind: LorePropertyColumn['kind'] | 'builtin' };

interface Model {
	scope: LoreExplorerScope;
	registry: LorePropertyTypeRegistry;
	/** Every Lore index note, and those the Base query also returns. */
	all: LoreExplorerNote[];
	shown: LoreExplorerNote[];
	chronology?: { chronology: HistoryChronology | null; error: string };
	entries?: Map<string, LoreHistoryEntry>;
}

/** One note's states for By lore, read once per draw: records, stop readings and placement on the axis. */
interface StateSet {
	entry: ReadyEntry;
	timeline: LoreStateTimeline;
	/** Every state in presentation order: the Initial state, positioned states by stop, then unpositioned and unassigned. */
	order: LoreStateEntry[];
	records: Map<string, HistoryResolution>;
	/** The resolution at each positioned state's own stop. */
	readings: Map<string, HistoryResolution>;
	/** Positioned group index per state (absent when the state has no stop on this axis). */
	group: Map<string, number>;
	/** Confirmed changes from this note's previous positioned state, when both stops hold a single state. */
	changes: Map<string, LoreComparisonItem[]>;
	items: HistoryItem[];
}

const errorText = (error: unknown) => error instanceof Error ? error.message : String(error);
const itemLabel = (item: HistoryItem, scope: LoreExplorerScope | undefined): string => item.kind === 'section'
	? headingLabel(item.lastHeading) || 'Untitled section'
	: (scope ? lorePropertyKind(item.storedKey, scope.context)?.label : null) ?? item.storedKey;

/**
 * Registers Saga's "Lore explorer" Bases view, guarded like Project statistics: Obsidian < 1.10 has no Bases API,
 * and `registerBasesView` returns false when Bases is disabled. The class lives inside the guard.
 */
export function registerLoreExplorerView(plugin: Plugin, host: LoreExplorerHost): boolean {
	if (requireApiVersion('1.10.0')) {
		const savedViewListeners = new Set<() => void>();
		class LoreExplorerView extends BasesView {
			readonly type = LORE_EXPLORER_VIEW;
			private readonly root: HTMLElement;
			private readonly header: HTMLElement;
			private readonly content: HTMLElement;
			private readonly source: LoreExplorerSource;
			private model: Model | null = null;
			private message: string | null = 'Loading Lore…';
			private tab: Tab = 'lore';
			private presentation: 'table' | 'cards' = 'table';
			private chronologyMode: ChronologyMode = 'point';
			private axis: TimelineMode = 'world';
			private stopKey: string | null = null;
			/** The display calendar the last chronology placed World time on (custom calendars); undefined before one. */
			private calendarScale: string | null | undefined = undefined;
			private exactEvent: { projectId: string; path: string } | null = null;
			private types: string[] = [];
			private scopes: LoreScopeClass[] = ['applies'];
			/** The explorer kind the applicability filter was set up for; a Series view starts with all notes. */
			private scopeKind: LoreExplorerScope['kind'] = 'project';
			/** Series: the member book whose applicable Lore is shown (Series-wide or listing it), or every note. */
			private book: string | null = null;
			private search = '';
			private sort: LoreSort = { column: 'name', direction: 1 };
			private selected: string | null = null;
			/** By lore: the compared states (`from` follows `to` unless the user chose it) and a focused historical item. */
			private compareFrom: string | null = null;
			private compareTo: string | null = null;
			private fromChosen = false;
			private focusItem: string | null = null;
			/** Compare: each column's chosen state (null follows the default pair) and the chosen fields, kept across notes. */
			private compareSides: [string | null, string | null] = [null, null];
			private compareFields: string[] = [];
			/** Labels of chosen fields, so a field the next note doesn't track still names itself. */
			private readonly fieldLabels = new Map<string, string>();
			private page = 0;
			private pageSize: number = PAGE_SIZES[0];
			private propertiesOpen = false;
			private propertySearch = '';
			private fontOpen = false;
			private preferencesLoaded = false;
			private savingView = false;
			private savedViewsDirty = false;
			private disposed = false;
			private saveDialog: Modal | null = null;
			private stopColumnResize: (() => void) | null = null;
			private stopColumnDrag: (() => void) | null = null;
			private timer: number | null = null;
			private frame: number | null = null;
			private generation = 0;
			private dirty = false;
			/** Markdown children of the current draw; replaced whenever the content is redrawn. */
			private details: Component | null = null;
			/** The selected note's rendered body, kept across draws while its content revision is unchanged. */
			private body: { key: string; element: HTMLElement; component: Component } | null = null;
			/** By lore's note picker (Saga's searchable dropdown), replaced on every draw. */
			private picker: SearchDropdownBinding | null = null;
			/** Compare's field picker (the same dropdown), replaced on every draw. */
			private fieldPicker: SearchDropdownBinding | null = null;
			private readonly resize = new ResizeObserver(() => {
				if (this.propertiesOpen) this.positionProperties();
				if (this.savedViewsDirty && this.root.isShown()) this.refreshSavedViewControls();
				if (this.dirty && this.root.isShown()) this.schedule();
			});

			constructor(controller: QueryController, containerEl: HTMLElement) {
				super(controller);
				this.root = containerEl.createDiv({ cls: 'saga-project-statistics saga-lore-explorer' });
				this.header = this.root.createDiv({ cls: 'saga-ps-tabs saga-le-header', attr: { role: 'tablist' } });
				this.content = this.root.createDiv({ cls: 'saga-ps-content saga-le-content' });
				this.source = new LoreExplorerSource(this.app, host);
			}

			onload(): void {
				const changed = () => this.refreshSavedViewControls();
				savedViewListeners.add(changed); this.register(() => savedViewListeners.delete(changed));
				// Inputs announce their own changes; nothing polls. History and chronology are read only for Chronology.
				this.register(host.loreIndex.subscribe(() => this.schedule()));
				this.register(host.subscribe(() => { this.source.reset(); this.schedule(); }));
				// The owner's display calendar: World positions move to another scale, so the chronology is reacquired.
				if (host.calendarChoices) this.register(host.calendarChoices.subscribeOwner(() => this.model?.scope.owner ?? null,
					() => { this.source.invalidateChronology(); if (this.tab === 'chronology') this.schedule(); }));
				const touched = (path: string) => {
					const owner = this.model?.scope.owner;
					if (!owner) return;
					if (host.chronologyPath(owner, path)) { this.source.invalidateChronology(); if (this.tab === 'chronology') this.schedule(); }
					else if (this.tab === 'chronology' && (path === owner.folder || path.startsWith(`${owner.folder}/`))) this.schedule();
				};
				this.registerEvent(this.app.vault.on('create', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('modify', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('delete', file => touched(file.path)));
				this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { touched(oldPath); touched(file.path); }));
				this.registerEvent(this.app.metadataCache.on('changed', file => touched(file.path)));
				// The Properties popover closes on an outside press or Escape, like other anchored dialogs.
				const doc = this.root.ownerDocument as Document | undefined;
				if (doc) this.registerDomEvent(doc, 'pointerdown', event => {
					if (this.propertiesOpen && !(isDomInstance(event.target, Node) && this.root.querySelector('.saga-le-anchor.is-open')?.contains(event.target))) this.closeProperties();
					if (this.fontOpen && !(isDomInstance(event.target, Node) && this.root.querySelector('.saga-le-font-anchor')?.contains(event.target))) this.closeFont();
				});
				this.registerDomEvent(this.root, 'keydown', event => {
					if (event.key !== 'Escape') return;
					if (this.fontOpen) { event.stopPropagation(); this.closeFont(true); }
					else if (this.propertiesOpen) { event.stopPropagation(); this.closeProperties(true); }
				});
				this.resize.observe(this.root);
				this.drawHeader();
			}
			onunload(): void {
				this.disposed = true;
				this.saveDialog?.close(); this.saveDialog = null;
				this.stopColumnResize?.();
				this.stopColumnDrag?.();
				this.resize.disconnect();
				if (this.timer !== null) window.clearTimeout(this.timer);
				if (this.frame !== null) window.cancelAnimationFrame(this.frame);
				this.timer = this.frame = null; this.generation++;
				if (this.details) this.removeChild(this.details);
				if (this.body) this.removeChild(this.body.component);
				this.picker?.dispose(); this.fieldPicker?.dispose();
				this.details = this.body = null; this.picker = this.fieldPicker = null; this.model = null;
				this.source.dispose(); this.root.remove();
			}
			onDataUpdated(): void { this.schedule(); }

			/** Hidden views do no work; the next show refreshes once. Bursts are coalesced. */
			private schedule(): void {
				if (!this.root.isShown()) { this.dirty = true; return; }
				if (this.timer !== null) return;
				this.timer = window.setTimeout(() => { this.timer = null; void this.refresh(); }, 300);
			}

			/** Reads what the shown tab needs (writes nothing), then draws. */
			private async refresh(): Promise<void> {
				if (!this.data) return;
				if (!this.preferencesLoaded) {
					this.preferencesLoaded = true;
					const stored = readExplorerTableOptions(this.config?.get(TABLE_OPTIONS_KEY));
					if (stored) { this.types = stored.types; this.sort = stored.sort; this.pageSize = stored.pageSize; }
				}
				if (!this.root.isShown()) { this.dirty = true; return; }
				this.dirty = false;
				const generation = ++this.generation, tab = this.tab;
				// A Series Base stays bound to its Series (`sagaSeries`); a project Base to `sagaProject`, else the active project.
				const series = this.config?.get(LORE_EXPLORER_SERIES_KEY), stored = this.config?.get(PLOTLINE_BASE_PROJECT_KEY);
				const seriesId = typeof series === 'string' && series ? series : null;
				const projectId = typeof stored === 'string' && stored ? stored : host.activeProjectId();
				let model: Model | null = null, failure = '', refusal: string | null = null;
				try {
					const resolved = seriesId ? this.source.seriesScope(seriesId) : projectId ? this.source.projectScope(projectId) : null;
					const scope = resolved && 'message' in resolved ? null : resolved;
					if (resolved && 'message' in resolved) refusal = resolved.message;
					if (scope) {
						const registry = await host.propertyTypes();
						const all = this.source.readNotes(scope, registry);
						const query = new Set(this.data.data.map(entry => entry.file.path));
						model = { scope, registry, all, shown: all.filter(note => query.has(note.path)) };
						if (tab === 'chronology' && scope.owner) {
							model.chronology = await this.source.chronology(scope.owner);
							model.entries = await this.source.historyEntries(scope, model.shown, registry, model.chronology.chronology);
						}
					}
				} catch (error) { failure = errorText(error); }
				if (generation !== this.generation || tab !== this.tab) return;
				const index = host.loreIndex.effectiveScope;
				const message = failure ? `Could not read the Lore explorer: ${failure}`
					: model ? null
						: refusal ? refusal
							: index.status !== 'ready' && host.activeProjectId() === projectId ? 'The active project has no ready Lore root. Choose or repair it in Saga settings.'
								: 'This Base belongs to a Saga project that is not active. Switch to that project to explore its Lore.';
				// The query spans every Markdown note, so unrelated edits also arrive here; unchanged input keeps the DOM.
				if (message === this.message && model && this.model && sameModel(model, this.model)) return;
				if (model && model.scope.kind !== this.scopeKind) {
					this.scopeKind = model.scope.kind; this.scopes = model.scope.kind === 'series' ? [] : ['applies']; this.book = null;
				}
				if (this.book && !model?.scope.members.some(member => member.id === this.book)) this.book = null;
				// A stop on another display calendar is another number: start again from the last stop rather than reinterpret it.
				const read = model?.chronology?.chronology;
				if (read) { const scale = read.calendar?.scale ?? null; if (this.calendarScale !== undefined && scale !== this.calendarScale) this.stopKey = null; this.calendarScale = scale; }
				this.model = model; this.message = message;
				this.draw();
			}

			// ── Shared chrome ─────────────────────────────────────────────

			private button(parent: HTMLElement, label: string, run: (event: MouseEvent) => void, options: { icon?: string; cls?: string; active?: boolean; tip?: string } = {}): HTMLButtonElement {
				const button = parent.createEl('button', { cls: `saga-le-button${options.cls ? ` ${options.cls}` : ''}${options.active ? ' is-active' : ''}`, attr: { type: 'button' } });
				if (options.icon) setIcon(button.createSpan({ cls: 'saga-le-icon', attr: { 'aria-hidden': 'true' } }), options.icon);
				if (label) button.createSpan({ text: label });
				else if (options.tip) button.setAttribute('aria-label', options.tip);
				if (options.active !== undefined) button.setAttribute('aria-pressed', String(options.active));
				if (options.tip) setTooltip(button, options.tip);
				button.addEventListener('click', run);
				return button;
			}
			private segmented(parent: HTMLElement, label: string, items: readonly { id: string; label: string; icon?: string }[], current: string, choose: (id: string) => void): HTMLButtonElement[] {
				const group = parent.createDiv({ cls: 'saga-le-segmented', attr: { role: 'group', 'aria-label': label } });
				return items.map(item => this.button(group, item.label, () => { if (item.id !== current) choose(item.id); }, { icon: item.icon, active: item.id === current }));
			}
			private open(path: string, newTab = false): void { void this.app.workspace.openLinkText(path, '', newTab ? 'tab' : false); }
			private noteLink(parent: HTMLElement, note: { path: string; title: string }): void {
				const link = parent.createEl('button', { cls: 'saga-ps-link saga-le-name', text: note.title, attr: { type: 'button' } });
				setTooltip(link, `Open ${note.path}`);
				link.addEventListener('click', event => { event.stopPropagation(); this.open(note.path, event.ctrlKey || event.metaKey); });
				link.addEventListener('auxclick', event => { if (event.button === 1) { event.preventDefault(); event.stopPropagation(); this.open(note.path, true); } });
			}
			private openHistory(path: string, stateId?: string): void {
				void host.openHistory(path, stateId ? { stateId } : undefined).catch(error => new Notice(errorText(error)));
			}
			/** Markdown rendered with the current draw's lifetime; internal links open like links in a note. */
			private markdown(parent: HTMLElement, markdown: string, sourcePath: string, component = this.details): void {
				if (!component) return;
				parent.addClass('markdown-rendered');
				this.links(parent, sourcePath);
				void MarkdownRenderer.render(this.app, markdown, parent, sourcePath, component).catch(error => parent.setText(errorText(error)));
			}
			private links(parent: HTMLElement, sourcePath: string): void {
				parent.addEventListener('click', event => {
					const link = isDomInstance(event.target, HTMLElement) ? event.target.closest('a.internal-link') : null;
					const target = link?.getAttribute('data-href') ?? link?.getAttribute('href');
					if (!target) return;
					event.preventDefault();
					void this.app.workspace.openLinkText(target, sourcePath, event.ctrlKey || event.metaKey ? 'tab' : false);
				});
			}

			private drawHeader(): void {
				this.header.empty();
				for (const tab of [{ id: 'lore', label: 'Lore', icon: 'library' }, { id: 'chronology', label: 'Chronology', icon: 'history' }] as const) {
					const button = this.header.createEl('button', { cls: `saga-ps-tab${tab.id === this.tab ? ' is-active' : ''}`,
						attr: { type: 'button', role: 'tab', 'aria-selected': String(tab.id === this.tab) } });
					setIcon(button.createSpan({ cls: 'saga-ps-tab-icon' }), tab.icon);
					button.createSpan({ text: tab.label });
					button.addEventListener('click', () => {
						if (tab.id === this.tab) return;
						this.tab = tab.id; this.page = 0; this.propertiesOpen = this.fontOpen = false; this.drawHeader();
						// The Lore tab needs no History; Chronology reads it lazily now.
						if (tab.id === 'chronology') { this.draw(); void this.refresh(); } else this.draw();
					});
				}
				this.header.createSpan({ cls: 'saga-le-count', text: this.countText() });
			}
			private countText(): string {
				if (!this.model) return '';
				const count = this.filtered().length;
				return `${count.toLocaleString()} ${count === 1 ? 'lore note' : 'lore notes'}`;
			}

			/** Choices are a native Bases view setting (the .base file), never Lore data. */
			private choices(): Record<string, string[]> { return parsePropertyChoices(this.config?.get(LORE_EXPLORER_PROPERTIES_KEY)); }
			private storeChoices(choices: Record<string, string[]>): void {
				try { this.config?.set(LORE_EXPLORER_PROPERTIES_KEY, choices); } catch (error) { new Notice(`Could not keep the property choice: ${errorText(error)}`); }
			}

			/** Notes passing the Base query, the type/applicability filters and the search. */
			private filtered(sort = this.sort): LoreExplorerNote[] {
				if (!this.model) return [];
				return sortLoreNotes(filterLoreNotes(this.model.shown, { types: this.types, scopes: this.scopes, book: this.book, search: this.search }, this.visibleColumns().map(column => column.id)), sort);
			}
			/** Notes of the selected types, for property discovery (independent of the search). */
			private typed(): LoreExplorerNote[] {
				return this.model ? filterLoreNotes(this.model.shown, { types: this.types, scopes: this.scopes, book: this.book, search: '' }, []) : [];
			}
			private columns(): LorePropertyColumn[] { return this.model ? discoverLoreColumns(this.typed(), this.model.scope.context) : []; }
			private visibleColumns(): LorePropertyColumn[] {
				const columns = this.columns(), ids = visibleLoreColumns(columns, this.choices(), this.types);
				return ids.map(id => columns.find(column => column.id === id)!).filter(Boolean);
			}
			/** Built-in columns share the chooser, while existing property choices retain their original config. */
			private tableColumns(history = false): TableColumn[] {
				const count = this.typed().length;
				const builtin = (id: string, label: string): TableColumn => ({ id, label, kind: 'builtin', count, types: [] });
				const properties = new Map(this.columns().map(column => [column.id, column]));
				if (history) for (const column of this.historyColumns()) properties.set(column.id, column);
				return [builtin('name', 'Name'), builtin('type', 'Type'), builtin('applies', 'Applies to'), ...properties.values(), builtin('history', 'History'), ...(history ? [builtin('status', 'Status')] : [])];
			}
			private visibleTableColumns(history = false): TableColumn[] {
				const stored = parsePropertyChoices(this.config?.get(TABLE_COLUMNS_KEY))[`${history ? 'history:' : ''}${typeSelectionKey(this.types)}`];
				const builtins = stored ?? (history ? ['name', 'type', 'status'] : ['name', 'type', ...(this.model?.scope.kind === 'series' ? ['applies'] : []), 'history']);
				const properties = new Set((history ? this.visibleHistoryColumns() : this.visibleColumns()).map(column => column.id));
				return orderExplorerColumns(this.tableColumns(history).filter(column => column.kind === 'builtin' ? builtins.includes(column.id) : properties.has(column.id)), this.columnOrder());
			}
			private columnOrder(): string[] { return readExplorerColumnOrder(this.config?.get(COLUMN_ORDER_KEY)); }
			private moveColumn(source: string, target: string, after: boolean): void {
				if (source === target) return;
				const history = this.tab === 'chronology';
				this.storeViewPreference(COLUMN_ORDER_KEY, moveExplorerColumn(this.columnOrder(), this.tableColumns(history).map(column => column.id), source, target, after));
				this.draw();
				Array.from(this.content.querySelectorAll<HTMLElement>('th')).find(header => header.getAttribute('data-column') === source)?.focus({ preventScroll: true });
			}
			private storeViewPreference(key: string, value: string | string[] | number | Record<string, string[]> | Record<string, number>): void {
				try { this.config?.set(key, value); } catch (error) { new Notice(`Could not keep the view preference: ${errorText(error)}`); }
				if (key === COLUMN_WIDTHS_KEY) this.refreshSavedViewControls();
			}

			private viewOwner(): LoreExplorerViewOwner | null {
				const scope = this.model?.scope;
				return scope ? scope.kind === 'series' ? { kind: 'series', id: scope.seriesId! } : { kind: 'project', id: scope.projectId } : null;
			}
			private savedViews(): (LoreExplorerSavedView & { ownerLabel: string })[] {
				const owner = this.viewOwner();
				return owner && host.savedViews ? explorerSavedViews(host.savedViews.read(), host.settings(), owner) : [];
			}
			private presentationSnapshot(): LoreExplorerPresentation {
				const history = this.tab === 'chronology', key = `${history ? 'history:' : ''}${typeSelectionKey(this.types)}`;
				const active = this.visibleTableColumns(history).filter(column => column.kind === 'builtin').map(column => column.id);
				const other = this.visibleTableColumns(!history).filter(column => column.kind === 'builtin').map(column => column.id);
				return { types: [...this.types], properties: [...(this.choices()[key] ?? (history ? this.visibleHistoryColumns() : this.visibleColumns()).map(column => column.id))],
					columns: ['name', 'type', 'applies', 'history', 'status'].filter(id => id === 'history' ? (history ? other : active).includes(id) : id === 'status' ? (history ? active : other).includes(id) : active.includes(id)),
					order: this.columnOrder(), widths: this.columnWidths(), sort: { ...this.sort }, pageSize: this.pageSize };
			}
			private persistTableOptions(): void {
				try { this.config?.set(TABLE_OPTIONS_KEY, { types: [...this.types], sort: { ...this.sort }, pageSize: this.pageSize }); } catch (error) { new Notice(`Could not keep the table settings: ${errorText(error)}`); }
			}
			private applySavedView(id: string): void {
				const saved = this.savedViews().find(view => view.id === id);
				if (!saved) return;
				const state = saved.presentation, key = typeSelectionKey(state.types), choices = this.choices();
				choices[key] = [...state.properties]; choices[`history:${key}`] = [...state.properties]; this.storeChoices(choices);
				const builtins = parsePropertyChoices(this.config?.get(TABLE_COLUMNS_KEY));
				builtins[key] = [...state.columns]; builtins[`history:${key}`] = [...state.columns];
				this.storeViewPreference(TABLE_COLUMNS_KEY, builtins); this.storeViewPreference(COLUMN_WIDTHS_KEY, state.widths);
				this.storeViewPreference(COLUMN_ORDER_KEY, state.order);
				this.types = [...state.types]; this.sort = { ...state.sort }; this.pageSize = state.pageSize; this.page = 0;
				this.storeViewPreference(SAVED_VIEW_KEY, id); this.persistTableOptions(); this.draw();
			}
			private refreshSavedViewControls(): void {
				if (this.disposed) return;
				if (!this.root.isShown()) { this.savedViewsDirty = true; return; }
				this.savedViewsDirty = false;
				const bar = this.content.querySelector<HTMLElement>('.saga-le-saved-views');
				if (bar) { bar.empty(); this.savedViewControls(bar); }
			}
			private drawSavedViewControls(parent: HTMLElement): void {
				if (host.savedViews) this.savedViewControls(parent.createDiv({ cls: 'saga-le-saved-views' }));
			}
			private savedViewControls(bar: HTMLElement): void {
				const views = this.savedViews(), owner = this.viewOwner(), selected = views.find(view => view.id === this.config?.get(SAVED_VIEW_KEY));
				const select = bar.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Saved view' } });
				select.createEl('option', { value: '', text: 'Custom view' });
				const modified = selected && JSON.stringify(selected.presentation) !== JSON.stringify(this.presentationSnapshot());
				for (const view of views) select.createEl('option', { value: view.id, text: `${view.name}${owner && sameExplorerOwner(view.owner, owner) ? '' : ` · ${view.ownerLabel}`}${view.id === selected?.id && modified ? ' (modified)' : ''}` });
				select.value = selected?.id ?? ''; select.disabled = this.savingView;
				select.addEventListener('change', () => {
					if (select.value) this.applySavedView(select.value); else { this.storeViewPreference(SAVED_VIEW_KEY, ''); this.refreshSavedViewControls(); }
					this.content.querySelector('.saga-le-saved-views')?.querySelector('select')?.focus({ preventScroll: true });
				});
				this.button(bar, '', () => this.openSaveView(), { icon: 'bookmark-plus', cls: 'saga-le-icon-button', tip: 'Save as a new view' }).disabled = this.savingView;
				if (selected) {
					const own = !!owner && sameExplorerOwner(owner, selected.owner);
					this.button(bar, '', () => { void this.changeSavedView({ kind: 'update', id: selected.id, presentation: this.presentationSnapshot() }).catch(error => new Notice(errorText(error))); },
						{ icon: 'save', cls: 'saga-le-icon-button', tip: own ? 'Update saved view' : 'Save a copy here to change this view' }).disabled = this.savingView || !own;
					this.button(bar, '', () => { void this.changeSavedView({ kind: 'delete', id: selected.id }).catch(error => new Notice(errorText(error))); },
						{ icon: 'trash-2', cls: 'saga-le-icon-button', tip: own ? 'Delete saved view' : 'This saved view belongs to another explorer' }).disabled = this.savingView || !own;
				}
				bar.append(select);
			}
			private async changeSavedView(change: Parameters<typeof changeExplorerSavedViews>[2], expectedOwner = this.viewOwner(), expectedProject: string | null | undefined = this.model?.scope.projectId): Promise<void> {
				if (!expectedOwner || !host.savedViews || this.savingView) throw new Error('The explorer is not ready to save a view.');
				this.savingView = true; this.refreshSavedViewControls();
				try {
					await host.savedViews.change(current => {
						const now = this.viewOwner();
						const boundSeries = this.config?.get(LORE_EXPLORER_SERIES_KEY), boundProject = this.config?.get(PLOTLINE_BASE_PROJECT_KEY) || host.activeProjectId();
						const bindingMatches = expectedOwner.kind === 'series' ? boundSeries === expectedOwner.id : !boundSeries && boundProject === expectedOwner.id;
						if (this.disposed || !now || !sameExplorerOwner(now, expectedOwner) || !bindingMatches || this.model?.scope.projectId !== expectedProject || host.activeProjectId() !== expectedProject
							|| !explorerViewOwners(host.settings(), expectedOwner).some(entry => sameExplorerOwner(entry.owner, expectedOwner))) throw new Error('The project or Series changed. Open Save view again.');
						return changeExplorerSavedViews(current, expectedOwner, change);
					});
					if (!this.disposed) {
						this.storeViewPreference(SAVED_VIEW_KEY, change.kind === 'delete' ? '' : change.id);
						if (change.kind !== 'delete' && JSON.stringify(this.presentationSnapshot()) === JSON.stringify(change.presentation)) this.applySavedView(change.id);
					}
					for (const listener of savedViewListeners) listener();
				} finally { this.savingView = false; this.refreshSavedViewControls(); }
			}
			private openSaveView(): void {
				this.saveDialog?.close();
				const owner = this.viewOwner(), project = host.activeProjectId(), snapshot = this.presentationSnapshot();
				const modal = this.saveDialog = new Modal(this.app);
				modal.setTitle('Save lore explorer view');
				modal.contentEl.addClass('saga-le-save-dialog');
				const input = modal.contentEl.createEl('input', { type: 'text', placeholder: 'View name', attr: { 'aria-label': 'View name', maxlength: '100' } });
				const message = modal.contentEl.createDiv({ cls: 'saga-le-save-error', attr: { 'aria-live': 'polite' } });
				const actions = modal.contentEl.createDiv({ cls: 'saga-le-save-actions' });
				const save = actions.createEl('button', { text: 'Save view', cls: 'mod-cta', attr: { type: 'button' } });
				const submit = async () => {
					save.disabled = true;
					try { await this.changeSavedView({ kind: 'save', id: crypto.randomUUID(), name: input.value, presentation: snapshot }, owner, project); modal.close(); }
					catch (error) { message.setText(errorText(error)); save.disabled = false; }
				};
				save.addEventListener('click', () => { void submit(); });
				input.addEventListener('keydown', event => { if (event.key === 'Enter' && !save.disabled) { event.preventDefault(); void submit(); } });
				modal.onClose = () => { if (this.saveDialog === modal) this.saveDialog = null; modal.contentEl.empty(); };
				modal.open(); input.focus();
			}

			// ── Drawing ───────────────────────────────────────────────────

			private freshDetails(): Component {
				if (this.details) this.removeChild(this.details);
				return this.details = this.addChild(new Component());
			}

			private draw(): void {
				this.stopColumnResize?.();
				this.stopColumnDrag?.();
				this.root.toggleClass('is-lore-table', this.tab === 'lore' ? this.presentation === 'table' : this.chronologyMode === 'point');
				const scroll = this.content.scrollTop;
				const scrolls = ['.saga-le-table-wrap', '.saga-le-chronicle-wrap', '.saga-le-popover', '.saga-le-popover-groups', '.saga-le-aside'].map(selector => {
					const element = this.content.querySelector(selector);
					return { selector, left: element?.scrollLeft ?? 0, top: element?.scrollTop ?? 0 };
				});
				const active = this.root.ownerDocument?.activeElement ?? null;
				const focused = active?.closest?.('.saga-le-popover') ? active.getAttribute('data-column') : null;
				// Retained body Markdown must survive the empty() below.
				this.body?.element.remove();
				this.picker?.dispose(); this.fieldPicker?.dispose(); this.picker = this.fieldPicker = null;
				this.content.empty();
				this.freshDetails();
				this.drawHeader();
				if (this.message || !this.model) { this.content.createDiv({ cls: 'saga-ps-message', text: this.message ?? '' }); return; }
				const model = this.model;
				if (model.shown.length < model.all.length) {
					const chip = this.content.createDiv({ cls: 'saga-ps-filter' });
					setIcon(chip.createSpan(), 'filter');
					chip.createSpan({ text: `Base filters show ${model.shown.length.toLocaleString()} of ${model.all.length.toLocaleString()} Lore notes.` });
				}
				this.drawFilters(this.content);
				if (this.selected && !model.all.some(note => note.path === this.selected)) { this.selected = null; this.compareFrom = this.compareTo = this.focusItem = null; }
				if (this.tab === 'lore') this.drawLore(this.content);
				else this.drawChronology(this.content);
				this.content.scrollTop = scroll;
				for (const entry of scrolls) {
					const element = this.content.querySelector(entry.selector);
					if (element) { element.scrollLeft = entry.left; element.scrollTop = entry.top; }
				}
				if (focused) Array.from(this.content.querySelector('.saga-le-popover')?.querySelectorAll<HTMLElement>('[data-column]') ?? [])
					.find(element => element.getAttribute('data-column') === focused)?.focus({ preventScroll: true });
				if (this.propertiesOpen) this.positionProperties();
			}

			private drawFilters(parent: HTMLElement): void {
				const model = this.model!;
				const toolbar = parent.createDiv({ cls: 'saga-le-toolbar' });
				const search = toolbar.createDiv({ cls: 'saga-le-search' });
				setIcon(search.createSpan({ cls: 'saga-le-icon', attr: { 'aria-hidden': 'true' } }), 'search');
				const input = search.createEl('input', { type: 'search', attr: { placeholder: 'Search lore notes…', 'aria-label': 'Search lore notes' } });
				input.value = this.search;
				input.addEventListener('input', () => {
					this.search = input.value; this.page = 0;
					const at = input.selectionStart;
					this.draw();
					const next = this.content.querySelector<HTMLInputElement>('.saga-le-search input');
					next?.focus(); if (next && at !== null) next.setSelectionRange(at, at);
				});
				const series = model.scope.kind === 'series', scopes = LORE_SCOPES[model.scope.kind];
				// Series: the member book narrows first, so applicability counts follow it.
				const inBook = this.book ? model.shown.filter(note => loreAppliesToBook(note, this.book!)) : model.shown;
				const counts = new Map<LoreScopeClass, number>();
				for (const note of inBook) counts.set(note.scope, (counts.get(note.scope) ?? 0) + 1);
				if (series ? model.shown.length > 0 : scopes.some(scope => scope !== 'applies' && counts.get(scope))) {
					const select = toolbar.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Applicability' } });
					for (const scope of scopes) select.createEl('option', { value: scope, text: `${LORE_SCOPE_LABELS[scope]} (${(counts.get(scope) ?? 0).toLocaleString()})` });
					select.createEl('option', { value: '*', text: `All in the ${series ? 'Series ' : ''}Lore root (${inBook.length.toLocaleString()})` });
					select.value = this.scopes.length === 1 ? this.scopes[0]! : '*';
					select.addEventListener('change', () => { this.scopes = select.value === '*' ? [] : [select.value as LoreScopeClass]; this.page = 0; this.draw(); });
				}
				if (series && model.scope.members.length) {
					const select = toolbar.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Book' } });
					setTooltip(select, 'Show the Lore that applies to one book: Series-wide notes and notes listing it. Unclassified notes apply to no book.');
					select.createEl('option', { value: '', text: 'All books' });
					for (const member of model.scope.members) {
						const count = model.shown.filter(note => loreAppliesToBook(note, member.id)).length;
						select.createEl('option', { value: member.id, text: `${member.name} (${count.toLocaleString()})` });
					}
					select.value = this.book ?? '';
					select.addEventListener('change', () => { this.book = select.value || null; this.page = 0; this.draw(); });
				}
				if (this.tab === 'lore') {
					this.segmented(toolbar, 'Presentation', [{ id: 'table', label: 'Table', icon: 'table' }, { id: 'cards', label: 'Cards', icon: 'layout-grid' }],
						this.presentation, id => { this.presentation = id as 'table' | 'cards'; this.draw(); });
					this.propertiesButton(toolbar, 'Choose visible properties');
				} else {
					// Properties precedes the mode selector: the search field absorbs its width, so the selectors never move.
					if (this.chronologyMode === 'point') this.propertiesButton(toolbar, 'Choose visible historical properties');
					this.segmented(toolbar, 'Chronology mode', [{ id: 'point', label: 'At a point', icon: 'crosshair' }, { id: 'lore', label: 'By lore', icon: 'user-round-search' },
						{ id: 'compare', label: 'Compare', icon: 'git-compare' }],
						this.chronologyMode, id => { this.chronologyMode = id as ChronologyMode; this.propertiesOpen = false; this.draw(); });
					const [world] = this.segmented(toolbar, 'Chronology axis', [{ id: 'world', label: 'World time', icon: 'calendar-range' }, { id: 'manuscript', label: 'Manuscript order', icon: 'book-open' }],
						this.axis, id => { this.axis = id as TimelineMode; this.stopKey = null; this.exactEvent = null; this.draw(); });
					const calendar = model.chronology?.chronology?.calendar, owner = model.scope.owner;
					const arrow = world ? calendarChoiceButton(world, calendar) : null;
					if (arrow && calendar && owner) arrow.addEventListener('click', event => showCalendarChoiceMenu(event, calendar, key => host.calendarChoices?.set(owner, key)));
				}
				// Lore types: the catalog's own types, Unclassified and any type outside the catalog, with counts.
				const scoped = filterLoreNotes(model.shown, { types: [], scopes: this.scopes, book: this.book, search: '' }, []);
				const filters = parent.createDiv({ cls: 'saga-le-type-filters' });
				const chips = filters.createDiv({ cls: 'saga-le-types', attr: { role: 'group', 'aria-label': 'Lore types' } });
				this.button(chips, `All types · ${scoped.length.toLocaleString()}`, () => { this.types = []; this.page = 0; this.draw(); }, { cls: 'saga-le-chip', active: !this.types.length });
				for (const option of loreTypeOptions(scoped, model.scope.catalog?.loreTypes ?? [])) {
					if (!option.count && !option.configured) continue;
					const active = this.types.includes(option.key);
					const chip = this.button(chips, `${option.label} · ${option.count.toLocaleString()}`, () => {
						this.types = active ? this.types.filter(key => key !== option.key) : [...this.types, option.key]; this.page = 0; this.draw();
					}, { cls: 'saga-le-chip', active, icon: option.configured ? undefined : 'alert-triangle',
						tip: option.configured ? 'Toggle this Lore type; choose several to combine them.' : 'This type is not in the Lore type catalog. Restore or change it in Lore Details.' });
					if (!option.count) chip.addClass('is-empty');
				}
				chips.addEventListener('wheel', event => {
					if (Math.abs(event.deltaY) <= Math.abs(event.deltaX) || chips.scrollWidth <= chips.clientWidth) return;
					event.preventDefault(); chips.scrollLeft += event.deltaY;
				}, { passive: false });
				this.drawSavedViewControls(filters);
			}

			/** The Properties button and, while open, its popover anchored below it, over the content. */
			private propertiesButton(toolbar: HTMLElement, tip: string): void {
				const anchor = toolbar.createDiv({ cls: `saga-le-anchor${this.propertiesOpen ? ' is-open' : ''}` });
				const button = this.button(anchor, 'Properties', () => {
					if (this.propertiesOpen) this.closeProperties();
					else { this.propertiesOpen = true; this.draw(); this.content.querySelector<HTMLElement>('.saga-le-property-search')?.focus({ preventScroll: true }); }
				},
					{ icon: 'sliders-horizontal', active: this.propertiesOpen, tip });
				button.setAttribute('aria-haspopup', 'dialog');
				button.setAttribute('aria-expanded', String(this.propertiesOpen));
				if (this.propertiesOpen) this.drawPropertyChooser(anchor);
			}
			private closeProperties(focus = false): void {
				this.propertiesOpen = false;
				const anchor = this.content.querySelector('.saga-le-anchor'); anchor?.removeClass('is-open');
				anchor?.querySelector('.saga-le-popover')?.remove();
				const button = anchor?.querySelector('button'); button?.removeClass('is-active');
				button?.setAttribute('aria-expanded', 'false'); button?.setAttribute('aria-pressed', 'false');
				if (focus) button?.focus();
			}
			/** Keep Saga's anchored dialog within this leaf, including short/split panes. */
			private positionProperties(): void {
				const panel = this.content.querySelector<HTMLElement>('.saga-le-popover'), anchor = panel?.parentElement;
				if (!panel || !anchor) return;
				const bounds = this.content.getBoundingClientRect(), origin = anchor.getBoundingClientRect();
				panel.setCssProps({ '--saga-le-popover-width': `${Math.max(0, bounds.width - 16)}px`, '--saga-le-popover-height': `${Math.max(0, bounds.top + bounds.height - origin.top - origin.height - 12)}px` });
				const width = panel.getBoundingClientRect().width;
				const left = Math.max(bounds.left + 8, Math.min(origin.left + origin.width - width, bounds.left + bounds.width - width - 8));
				panel.setCssProps({ '--saga-le-popover-right': `${origin.left + origin.width - left - width}px` });
			}

			private drawPropertyChooser(parent: HTMLElement): void {
				const history = this.tab === 'chronology';
				const columns = this.tableColumns(history);
				const key = `${history ? 'history:' : ''}${typeSelectionKey(this.types)}`;
				const visible = this.visibleTableColumns(history).map(column => column.id);
				const panel = parent.createDiv({ cls: 'saga-le-popover', attr: { role: 'dialog', 'aria-label': history ? 'Historical properties' : 'Visible properties' } });
				const head = panel.createDiv({ cls: 'saga-le-properties-head' });
				head.createSpan({ cls: 'saga-le-properties-title', text: history ? 'Historical properties' : 'Visible properties' });
				this.button(head, 'Reset', () => {
					const choices = this.choices(); delete choices[key]; this.storeChoices(choices);
					const builtins = parsePropertyChoices(this.config?.get(TABLE_COLUMNS_KEY)); delete builtins[key];
					this.storeViewPreference(TABLE_COLUMNS_KEY, builtins);
					this.draw();
				},
					{ cls: 'saga-le-quiet', tip: 'Return to the default properties for this selection' });
				head.createDiv({ cls: 'saga-ps-subtitle', text: `${this.types.length ? 'For the selected types' : 'For all types'}${history ? '' : `; cards show at most ${LORE_CARD_PROPERTY_LIMIT}`}.` });
				if (!columns.length) { panel.createDiv({ cls: 'saga-ps-note', text: history ? 'The selected notes track no historical properties.' : 'The selected notes have no presentable properties.' }); return; }
				const search = panel.createEl('input', { cls: 'saga-le-property-search', type: 'search', placeholder: 'Find a property…', attr: { 'aria-label': 'Find a property', 'data-column': 'property-search' } });
				search.value = this.propertySearch;
				const groups: { title: string; kinds: readonly string[] }[] = [
					{ title: 'Table columns', kinds: ['builtin'] },
					{ title: 'Associated Lore properties', kinds: ['associated'] }, { title: 'Location', kinds: ['location'] },
					{ title: 'Properties', kinds: ['ordinary'] }, { title: 'Other Saga fields', kinds: ['saga'] },
					{ title: 'Internal Saga fields', kinds: ['internal'] },
				];
				const body = panel.createDiv({ cls: 'saga-le-popover-groups' });
				const render = () => {
					body.empty();
					const query = this.propertySearch.trim().toLocaleLowerCase();
					for (const group of groups) {
						const members = columns.filter(column => group.kinds.includes(column.kind) && (!query || `${column.label} ${column.id.startsWith('p:') ? column.id.slice(2) : ''} ${group.title}`.toLocaleLowerCase().includes(query)));
						if (!members.length) continue;
						const section = body.createDiv({ cls: 'saga-le-properties-group' });
						section.createDiv({ cls: 'saga-le-properties-group-title', text: group.title });
						for (const column of members) {
							const label = section.createEl('label', { cls: 'saga-le-property-choice' });
							const box = label.createEl('input', { type: 'checkbox', attr: { 'data-column': column.id } });
							box.checked = visible.includes(column.id);
							label.createSpan({ cls: 'saga-le-property-name', text: column.label });
							label.createSpan({ cls: 'saga-le-property-count saga-ps-muted', text: column.count.toLocaleString() });
							setTooltip(label, `${column.label}: on ${column.count.toLocaleString()} ${column.count === 1 ? 'note' : 'notes'}${column.kind === 'saga' ? '. Saga field without current configuration.' : column.kind === 'internal' ? '. Internal Saga field; hidden by default.' : column.kind === 'builtin' ? '. Table only.' : ''}`);
							box.addEventListener('change', () => {
								const next = box.checked ? [...visible, column.id] : visible.filter(id => id !== column.id);
								if (column.kind === 'builtin') {
									const choices = parsePropertyChoices(this.config?.get(TABLE_COLUMNS_KEY));
									choices[key] = columns.filter(entry => entry.kind === 'builtin' && next.includes(entry.id)).map(entry => entry.id);
									this.storeViewPreference(TABLE_COLUMNS_KEY, choices);
								} else {
									const choices = this.choices(); choices[key] = columns.filter(entry => entry.kind !== 'builtin' && next.includes(entry.id)).map(entry => entry.id);
									this.storeChoices(choices);
								}
								this.draw();
							});
						}
					}
					if (!body.children.length) body.createDiv({ cls: 'saga-ps-note', text: 'No matching properties.' });
				};
				render();
				search.addEventListener('input', () => { this.propertySearch = search.value; render(); });
			}

			private layout(parent: HTMLElement, wide = false): { main: HTMLElement; aside: HTMLElement } {
				const grid = parent.createDiv({ cls: `saga-le-layout${wide ? ' is-wide' : ''}` });
				const main = grid.createDiv({ cls: 'saga-le-main' }), aside = grid.createDiv({ cls: 'saga-le-aside saga-le-preview' });
				this.applyPreviewFont(aside);
				return { main, aside };
			}
			private select(path: string): void {
				if (path !== this.selected) {
					this.compareFrom = this.compareTo = this.focusItem = null; this.fromChosen = false; this.fontOpen = false; this.compareSides = [null, null];
					const aside = this.content.querySelector('.saga-le-aside'); if (aside) aside.scrollTop = 0;
				}
				this.selected = path; this.draw();
			}
			private selectable(row: HTMLElement, path: string): void {
				row.tabIndex = 0;
				row.toggleClass('is-selected', path === this.selected);
				row.setAttribute('aria-selected', String(path === this.selected));
				row.addEventListener('click', () => this.select(path));
				row.addEventListener('keydown', event => {
					if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); this.select(path); }
				});
			}

			private pager(parent: HTMLElement, total: number): [number, number] {
				const pages = Math.max(1, Math.ceil(total / this.pageSize));
				this.page = Math.min(this.page, pages - 1);
				const from = this.page * this.pageSize, to = Math.min(total, from + this.pageSize);
				const footer = parent.createDiv({ cls: 'saga-le-footer' });
				footer.createSpan({ text: `${total.toLocaleString()} ${total === 1 ? 'result' : 'results'}` });
				const controls = footer.createDiv({ cls: 'saga-le-pager' });
				const size = controls.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Rows per page' } });
				for (const option of PAGE_SIZES) size.createEl('option', { value: String(option), text: `${option} per page` });
				size.value = String(this.pageSize);
				size.addEventListener('change', () => { this.pageSize = Number(size.value); this.page = 0; this.persistTableOptions(); this.draw(); });
				if (pages > 1) {
					controls.createSpan({ text: `${(from + 1).toLocaleString()}–${to.toLocaleString()} of ${total.toLocaleString()}` });
					this.button(controls, '', () => { this.page--; this.draw(); }, { icon: 'chevron-left', tip: 'Previous page' }).disabled = this.page === 0;
					this.button(controls, '', () => { this.page++; this.draw(); }, { icon: 'chevron-right', tip: 'Next page' }).disabled = this.page >= pages - 1;
				}
				return [from, to];
			}

			// ── Values ────────────────────────────────────────────────────

			private value(parent: HTMLElement, property: LorePropertyValue | undefined, sourcePath: string): void {
				if (!property) { parent.createSpan({ cls: 'saga-ps-muted', text: '—', attr: { 'aria-label': 'Missing' } }); return; }
				if (property.type === 'unsupported') {
					const raw = parent.createSpan({ cls: 'saga-le-raw', text: property.raw });
					setTooltip(raw, 'Unsupported value; edit it in native Properties/YAML.'); return;
				}
				if (emptyLoreValue(property)) { parent.createSpan({ cls: 'saga-ps-muted', text: Array.isArray(property.value) ? 'Empty list' : 'Empty' }); return; }
				this.plain(parent, property.value, sourcePath);
			}
			private plain(parent: HTMLElement, value: unknown, sourcePath: string): void {
				if (Array.isArray(value)) {
					const list = parent.createSpan({ cls: 'saga-le-values' });
					for (const item of value) this.plain(list.createSpan({ cls: 'saga-le-value-chip' }), item, sourcePath);
					return;
				}
				const link = typeof value === 'string' ? wikilinkOf(value) : null;
				if (link) {
					const target = this.app.metadataCache.getFirstLinkpathDest(link.target, sourcePath);
					const button = parent.createEl('button', { cls: `saga-ps-link${target ? '' : ' is-unresolved'}`, text: link.label, attr: { type: 'button' } });
					setTooltip(button, target ? `Open ${target.path}` : `${link.target} (not created yet)`);
					button.addEventListener('click', event => { event.stopPropagation(); void this.app.workspace.openLinkText(link.target, sourcePath, event.ctrlKey || event.metaKey ? 'tab' : false); });
					return;
				}
				parent.appendText(loreValueText(value));
			}
			private emptyHistory(value: ItemValue | null): boolean {
				return !value || value.presence === 'absent' || value.value === null || value.value === '' || Array.isArray(value.value) && !value.value.length;
			}
			private historyValue(parent: HTMLElement, value: ItemValue | null, sourcePath: string): void {
				if (this.emptyHistory(value)) { parent.createSpan({ cls: 'saga-ps-muted', text: historyValueText(value) }); return; }
				if (value!.presence === 'present' && value!.type === 'markdown') { parent.appendText(sectionExcerpt(String(value!.value), 80).text); return; }
				if (value!.presence === 'present') this.plain(parent, value!.value, sourcePath);
			}
			private certainty(parent: HTMLElement, certainty: LoreCertainty | 'none' | 'untracked', reason = ''): HTMLElement {
				const badge = parent.createSpan({ cls: `saga-le-certainty is-${certainty}`, text: LORE_CERTAINTY_LABELS[certainty] });
				if (reason) setTooltip(badge, reason);
				return badge;
			}
			private image(parent: HTMLElement, note: LoreExplorerNote, cls: string): boolean {
				if (!note.images?.paths.length) return false;
				const file = resolveActiveLoreImage(this.app, { paths: note.images.paths, active: note.images.active, token: '', editable: false }).file;
				if (!file) return false;
				parent.createEl('img', { cls, attr: { src: this.app.vault.getResourcePath(file), alt: note.title, loading: 'lazy', draggable: 'false' } });
				return true;
			}

			// ── Lore tab ──────────────────────────────────────────────────

			private drawLore(parent: HTMLElement): void {
				const notes = this.filtered(), columns = this.visibleColumns();
				const { main, aside } = this.layout(parent);
				if (!notes.length) main.createDiv({ cls: 'saga-ps-message', text: this.emptyText() });
				else if (this.presentation === 'table') this.loreTable(main, notes, this.visibleTableColumns());
				else this.loreCards(main, notes, columns);
				this.loreDetails(aside);
			}
			private emptyText(): string {
				const model = this.model!;
				if (!model.all.length) return 'The Lore root has no notes yet. Add Lore to start exploring it.';
				if (!model.shown.length) return 'The Base filters exclude every Lore note.';
				if (this.scopes.length === 1 && this.scopes[0] === 'applies' && !model.shown.some(note => note.scope === 'applies'))
					return 'No Lore note applies to this book yet. Choose another applicability above to see unclassified or other notes.';
				if (this.book && !model.shown.some(note => loreAppliesToBook(note, this.book!)))
					return 'No Lore note applies to this book yet: none is Series-wide or lists it. Choose All books to see every note.';
				return 'No Lore note matches these filters.';
			}

			private sortHeader(row: HTMLElement, label: string, column: string): HTMLElement {
				const cell = row.createEl('th', { attr: { scope: 'col' } });
				const active = this.sort.column === column;
				cell.setAttribute('aria-sort', active ? this.sort.direction === 1 ? 'ascending' : 'descending' : 'none');
				const button = this.button(cell, label, () => {
					this.sort = active ? { column, direction: this.sort.direction === 1 ? -1 : 1 } : { column, direction: 1 }; this.persistTableOptions(); this.draw();
				}, { cls: 'saga-le-sort', icon: active ? this.sort.direction === 1 ? 'chevron-up' : 'chevron-down' : undefined, tip: `Sort by ${label}` });
				button.toggleClass('is-active', active);
				return cell;
			}

			private columnWidths(): Record<string, number> {
				const value = this.config?.get(COLUMN_WIDTHS_KEY), widths: Record<string, number> = {};
				if (value && typeof value === 'object' && !Array.isArray(value)) for (const [id, width] of Object.entries(value)) {
					if (typeof width === 'number' && Number.isFinite(width) && width >= MIN_COLUMN_WIDTH && width <= MAX_COLUMN_WIDTH) widths[id] = width;
				}
				return widths;
			}

			private loreTable(parent: HTMLElement, notes: readonly LoreExplorerNote[], columns: readonly TableColumn[]): void {
				const body = this.tableBody(parent, columns, 'Lore notes');
				const [from, to] = this.pager(parent, notes.length);
				if (!body) return;
				for (const note of notes.slice(from, to)) {
					const row = body.createEl('tr', { cls: 'saga-le-row' });
					this.selectable(row, note.path);
					row.setAttribute('aria-label', note.title);
					for (const column of columns) {
						const cell = row.createEl('td');
						if (this.builtinCell(cell, note, column.id)) continue;
						if (note.propertyError) { cell.createSpan({ cls: 'saga-ps-muted', text: 'Needs repair' }); setTooltip(cell, note.propertyError); }
						else this.value(cell, note.properties.get(column.id), note.path);
					}
				}
			}
			private builtinCell(cell: HTMLElement, note: LoreExplorerNote, id: string): boolean {
				if (id === 'name') { cell.addClass('saga-le-name-cell'); this.noteLink(cell, note); }
				else if (id === 'type') { cell.addClass('saga-le-type'); cell.setText(note.typeLabel); }
				else if (id === 'applies') this.applicability(cell, note);
				else if (id === 'history') { cell.addClass('saga-ps-muted'); cell.setText(note.historyId ? 'Has history' : '—'); }
				else return false;
				return true;
			}
			/** Both tables use the same scroll viewport, headers, width persistence and drag lifetime. */
			private tableBody(parent: HTMLElement, columns: readonly TableColumn[], label: string): HTMLTableSectionElement | null {
				if (!columns.length) { parent.createDiv({ cls: 'saga-ps-note', text: 'All columns are hidden. Choose columns in Properties or reset the selection.' }); return null; }
				const wrap = parent.createDiv({ cls: 'saga-le-table-wrap saga-le-lore-table-wrap', attr: { tabindex: '0', 'aria-label': label } });
				const table = wrap.createEl('table', { cls: 'saga-le-table saga-le-lore-table' });
				const stored = this.columnWidths();
				const widths = columns.map(column => stored[column.id] ?? (column.id === 'name' ? 220 : column.id === 'history' ? 130 : 170));
				const cols = table.createEl('colgroup');
				const elements = columns.map(() => cols.createEl('col'));
				const applyWidth = (index: number, width: number) => {
					widths[index] = Math.round(Math.max(MIN_COLUMN_WIDTH, Math.min(MAX_COLUMN_WIDTH, width)));
					elements[index]!.setCssProps({ width: `${widths[index]}px` });
					table.setCssProps({ width: `${widths.reduce((sum, value) => sum + value, 0)}px` });
				};
				const head = table.createEl('thead').createEl('tr');
				columns.forEach((column, index) => {
					applyWidth(index, widths[index]!);
					const cell = column.id === 'applies' || column.id === 'history' || column.id === 'status'
						? head.createEl('th', { text: column.label, attr: { scope: 'col' } }) : this.sortHeader(head, column.label, column.id);
					const handle = cell.createDiv({ cls: 'saga-le-column-resize', attr: { role: 'separator', tabindex: '0', 'aria-orientation': 'vertical', 'aria-label': `Resize ${column.label}`, 'aria-valuemin': String(MIN_COLUMN_WIDTH), 'aria-valuemax': String(MAX_COLUMN_WIDTH) } });
					const update = (width: number) => { applyWidth(index, width); handle.setAttribute('aria-valuenow', String(widths[index])); };
					update(widths[index]!);
					const save = () => this.storeViewPreference(COLUMN_WIDTHS_KEY, { ...this.columnWidths(), [column.id]: widths[index]! });
					handle.addEventListener('click', event => event.stopPropagation());
					handle.addEventListener('keydown', event => {
						if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
						event.preventDefault(); event.stopPropagation();
						update(widths[index]! + (event.key === 'ArrowRight' ? 1 : -1) * (event.shiftKey ? 1 : 16)); save();
					});
					handle.addEventListener('pointerdown', event => {
						if (event.button !== 0) return;
						event.preventDefault(); event.stopPropagation(); this.stopColumnResize?.();
						const startX = event.clientX, startWidth = widths[index]!, pointer = event.pointerId;
						handle.setPointerCapture(pointer); handle.focus();
						const move = (next: PointerEvent) => { if (next.pointerId === pointer) update(startWidth + next.clientX - startX); };
						const cleanup = () => {
							handle.removeEventListener('pointermove', move); handle.removeEventListener('pointerup', finish); handle.removeEventListener('pointercancel', finish); handle.removeEventListener('lostpointercapture', finish);
							if (handle.hasPointerCapture(pointer)) handle.releasePointerCapture(pointer);
							this.stopColumnResize = null;
						};
						const finish = (next: PointerEvent) => { if (next.pointerId === pointer) { cleanup(); save(); } };
						this.stopColumnResize = cleanup;
						handle.addEventListener('pointermove', move); handle.addEventListener('pointerup', finish); handle.addEventListener('pointercancel', finish); handle.addEventListener('lostpointercapture', finish);
					});
				});
				this.bindColumnReordering(head, columns);
				return table.createEl('tbody');
			}
			private bindColumnReordering(head: HTMLElement, columns: readonly TableColumn[]): void {
				let dragged: { id: string; cell: HTMLElement } | null = null;
				let marker: { cell: HTMLElement; after: boolean } | null = null;
				const clearMarker = () => { marker?.cell.removeClass('is-drop-before', 'is-drop-after'); marker = null; };
				const clear = () => {
					clearMarker(); dragged?.cell.removeClass('is-dragging'); dragged = null;
					if (this.stopColumnDrag === clear) this.stopColumnDrag = null;
				};
				Array.from(head.querySelectorAll<HTMLElement>('th')).forEach((cell, index) => {
					const column = columns[index]!;
					cell.setAttribute('draggable', 'true'); cell.setAttribute('data-column', column.id); cell.tabIndex = 0;
					cell.setAttribute('aria-keyshortcuts', 'Alt+ArrowLeft Alt+ArrowRight');
					setTooltip(cell, `Drag to move ${column.label}. Alt+Left/Right moves it one column.`);
					const after = (event: DragEvent) => { const rect = cell.getBoundingClientRect(); return event.clientX >= rect.left + rect.width / 2; };
					cell.addEventListener('dragstart', event => {
						if (this.stopColumnResize || !event.dataTransfer) { event.preventDefault(); return; }
						this.stopColumnDrag?.(); dragged = { id: column.id, cell }; this.stopColumnDrag = clear;
						event.dataTransfer.effectAllowed = 'move'; event.dataTransfer.setData('application/x-saga-lore-column', column.id);
						cell.addClass('is-dragging'); event.stopPropagation();
					});
					cell.addEventListener('dragover', event => {
						if (!dragged) return;
						event.preventDefault(); event.stopPropagation(); if (event.dataTransfer) event.dataTransfer.dropEffect = 'move';
						if (dragged.id === column.id) { clearMarker(); return; }
						const trailing = after(event);
						if (marker?.cell === cell && marker.after === trailing) return;
						clearMarker(); marker = { cell, after: trailing }; cell.addClass(trailing ? 'is-drop-after' : 'is-drop-before');
					});
					cell.addEventListener('dragleave', event => {
						if (event.relatedTarget && 'nodeType' in event.relatedTarget && cell.contains(event.relatedTarget as Node)) return;
						if (marker?.cell === cell) clearMarker();
					});
					cell.addEventListener('drop', event => {
						if (!dragged) return;
						event.preventDefault(); event.stopPropagation();
						const source = dragged.id, trailing = after(event); clear(); this.moveColumn(source, column.id, trailing);
					});
					cell.addEventListener('dragend', clear);
					cell.addEventListener('keydown', event => {
						if (!event.altKey || (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight')) return;
						event.preventDefault(); event.stopPropagation();
						const target = columns[index + (event.key === 'ArrowRight' ? 1 : -1)];
						if (target) this.moveColumn(column.id, target.id, event.key === 'ArrowRight');
					});
				});
			}

			private loreCards(parent: HTMLElement, notes: readonly LoreExplorerNote[], columns: readonly LorePropertyColumn[]): void {
				const grid = parent.createDiv({ cls: 'saga-le-cards' });
				const shown = columns.slice(0, LORE_CARD_PROPERTY_LIMIT);
				const [from, to] = this.pager(parent, notes.length);
				for (const note of notes.slice(from, to)) {
					const card = grid.createDiv({ cls: 'saga-le-card' });
					this.selectable(card, note.path);
					const media = card.createDiv({ cls: 'saga-le-card-media' });
					if (!this.image(media, note, 'saga-le-card-image')) { media.addClass('is-empty'); setIcon(media.createSpan({ attr: { 'aria-hidden': 'true' } }), 'image-off'); }
					const body = card.createDiv({ cls: 'saga-le-card-body' });
					this.noteLink(body, note);
					body.createDiv({ cls: 'saga-le-card-type', text: this.model?.scope.kind === 'series' ? `${note.typeLabel} · ${this.applicabilityText(note)}` : note.typeLabel });
					const list = body.createEl('dl', { cls: 'saga-le-card-properties' });
					if (note.propertyError) list.createEl('dd', { cls: 'saga-ps-muted', text: 'Its frontmatter needs repair.' });
					else for (const column of shown) {
						const property = note.properties.get(column.id);
						if (!property) continue;
						list.createEl('dt', { text: column.label });
						this.value(list.createEl('dd'), property, note.path);
					}
				}
			}

			/** Series-wide, the member books it lists (Series order) or its classification; muted unless it applies. */
			private applicabilityText(note: LoreExplorerNote): string { return loreApplicabilityText(note, this.model?.scope.members ?? []); }
			private applicability(cell: HTMLElement, note: LoreExplorerNote): void {
				const text = this.applicabilityText(note);
				if (note.scope === 'series' || note.scope === 'books') cell.appendText(text);
				else cell.createSpan({ cls: 'saga-ps-muted', text });
				if (note.scopeMessage) setTooltip(cell, note.scopeMessage);
			}

			private selectedNote(): LoreExplorerNote | null { return this.model?.all.find(note => note.path === this.selected) ?? null; }

			/** The note's profile: image, name, type and applicability, aliases and quiet actions. */
			private profile(parent: HTMLElement, note: LoreExplorerNote, stateId?: string): void {
				const card = parent.createDiv({ cls: 'saga-le-profile' });
				const media = card.createDiv({ cls: 'saga-le-profile-media' });
				if (!this.image(media, note, 'saga-le-profile-image')) { media.addClass('is-empty'); setIcon(media.createSpan({ attr: { 'aria-hidden': 'true' } }), 'image-off'); }
				const titles = card.createDiv({ cls: 'saga-le-profile-titles' });
				titles.createEl('h3', { text: note.title });
				titles.createDiv({ cls: 'saga-ps-subtitle', text: `${note.typeLabel} · ${this.applicabilityText(note)}` });
				if (note.aliases.length) {
					const aliases = titles.createDiv({ cls: 'saga-le-values saga-le-aliases', attr: { 'aria-label': 'Aliases' } });
					for (const alias of note.aliases) aliases.createSpan({ cls: 'saga-le-value-chip', text: alias });
				}
				if (note.scopeMessage) titles.createDiv({ cls: 'saga-ps-note', text: note.scopeMessage });
				const actions = card.createDiv({ cls: 'saga-le-profile-actions' });
				this.button(actions, '', () => this.open(note.path), { icon: 'file-text', cls: 'saga-le-icon-button', tip: 'Open note (Lore Details opens beside it)' });
				if (note.historyId) this.button(actions, '', () => this.openHistory(note.path, stateId), { icon: 'history', cls: 'saga-le-icon-button',
					tip: stateId ? 'Open History at this state' : 'Open History' });
				{
					const anchor = actions.createDiv({ cls: 'saga-le-font-anchor' });
					const button = this.button(anchor, '', () => {
						if (this.fontOpen) this.closeFont();
						else { this.fontOpen = true; this.fontController(anchor, parent); button.setAttribute('aria-expanded', 'true'); anchor.querySelector('input')?.focus(); }
					}, { icon: 'type', cls: 'saga-le-icon-button', tip: 'Preview text size' });
					button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', String(this.fontOpen));
					if (this.fontOpen) this.fontController(anchor, parent);
				}
			}

			private previewFontSize(): number | null {
				const value = this.config?.get(PREVIEW_FONT_KEY);
				return typeof value === 'number' && Number.isFinite(value) && value >= 10 && value <= 64 ? value : null;
			}
			private applyPreviewFont(aside: HTMLElement): void {
				const size = this.previewFontSize();
				aside.setCssProps({ '--saga-le-preview-font': size ? `${size}px` : 'var(--font-text-size)' });
			}
			private closeFont(focus = false): void {
				this.fontOpen = false;
				const anchor = this.root.querySelector('.saga-le-font-anchor');
				anchor?.querySelector('.saga-le-font-popover')?.remove();
				const button = anchor?.querySelector('button'); button?.setAttribute('aria-expanded', 'false');
				if (focus) button?.focus();
			}
			private fontController(anchor: HTMLElement, aside: HTMLElement): void {
				const panel = anchor.createDiv({ cls: 'saga-le-font-popover', attr: { role: 'dialog', 'aria-label': 'Preview text size' } });
				panel.createDiv({ cls: 'saga-le-properties-title', text: 'Preview text size' });
				const label = panel.createDiv({ cls: 'saga-ps-muted' });
				const range = panel.createEl('input', { type: 'range', attr: { min: '10', max: '64', step: '1', 'aria-label': 'Preview font size' } });
				const current = this.previewFontSize();
				const reading = Number.parseFloat(aside.ownerDocument.defaultView?.getComputedStyle(aside).fontSize ?? '') || 16;
				range.value = String(current ?? Math.max(10, Math.min(64, Math.round(reading))));
				label.setText(current ? `${current} px` : 'Obsidian text size');
				range.addEventListener('input', () => {
					const size = Number(range.value);
					aside.setCssProps({ '--saga-le-preview-font': `${size}px` }); label.setText(`${size} px`);
				});
				range.addEventListener('change', () => this.storeViewPreference(PREVIEW_FONT_KEY, Number(range.value)));
				this.button(panel, 'Use Obsidian text size', () => { this.storeViewPreference(PREVIEW_FONT_KEY, 0); this.applyPreviewFont(aside); this.closeFont(true); }, { cls: 'saga-le-quiet-start' });
			}

			private loreDetails(aside: HTMLElement): void {
				const note = this.selectedNote();
				if (!note) { aside.createDiv({ cls: 'saga-ps-note', text: 'Select a Lore note to see its properties and content.' }); return; }
				this.profile(aside, note);
				if (note.propertyError) aside.createDiv({ cls: 'saga-ps-note', text: `Its properties need repair in native Properties/YAML: ${note.propertyError}` });
				else {
					const context = this.model!.scope.context;
					const properties = [...note.properties.values()].filter(property => propertyKey(property.key) !== 'aliases' && lorePropertyKind(property.key, context));
					const filled = properties.filter(property => !emptyLoreValue(property)), empty = properties.filter(property => emptyLoreValue(property));
					const panel = aside.createDiv({ cls: 'saga-le-panel' });
					if (!filled.length) panel.createDiv({ cls: 'saga-ps-note', text: properties.length ? 'Every property is empty.' : 'This note has no presentable properties.' });
					const grid = panel.createDiv({ cls: 'saga-le-pairs' });
					for (const property of filled) {
						const kind = lorePropertyKind(property.key, context)!;
						const pair = grid.createDiv({ cls: 'saga-le-pair' });
						const term = pair.createDiv({ cls: 'saga-le-pair-label', text: kind.label });
						if (kind.kind === 'saga') { term.addClass('is-saga'); setTooltip(term, 'A Saga field without current configuration'); }
						const value = pair.createDiv({ cls: 'saga-le-pair-value' });
						if (kind.kind === 'associated' && typeof property.value === 'string') value.createSpan({ cls: 'saga-le-pill', text: property.value });
						else this.value(value, property, note.path);
					}
					if (empty.length) {
						const more = panel.createEl('details', { cls: 'saga-le-empty-properties' });
						more.createEl('summary', { text: `${empty.length.toLocaleString()} empty ${empty.length === 1 ? 'property' : 'properties'}` });
						more.createDiv({ cls: 'saga-ps-muted', text: empty.map(property => lorePropertyKind(property.key, context)!.label).join(', ') });
					}
				}
				this.noteBody(aside, note);
			}

			/** The note's body below its frontmatter, rendered once per content revision and kept across draws. */
			private noteBody(parent: HTMLElement, note: LoreExplorerNote): void {
				const content = host.loreIndex.content(note.path);
				const markdown = content === undefined ? '' : content.slice(getFrontMatterInfo(content).contentStart).trim();
				if (!markdown) { parent.createDiv({ cls: 'saga-ps-note', text: 'The note has no body text.' }); return; }
				const key = `${note.path}\n${host.loreIndex.contentRevision(note.path) ?? -1}`;
				if (this.body?.key !== key) {
					if (this.body) this.removeChild(this.body.component);
					const component = this.addChild(new Component());
					const element = parent.createDiv({ cls: 'saga-le-panel saga-le-body' });
					this.body = { key, element, component };
					this.markdown(element, markdown, note.path, component);
				}
				parent.appendChild(this.body.element);
			}

			// ── Chronology ────────────────────────────────────────────────

			private historyNotes(): { notes: LoreExplorerNote[]; without: number } {
				const notes = this.filtered(this.sort.column.startsWith('p:') ? { column: 'name', direction: 1 } : this.sort);
				return { notes: notes.filter(note => note.historyId), without: notes.filter(note => !note.historyId).length };
			}
			private entry(path: string): LoreHistoryEntry | undefined { return this.model?.entries?.get(path); }
			/** Historical property columns discovered from the shown notes' History configuration. */
			private historyColumns(): LorePropertyColumn[] {
				const columns = new Map<string, LorePropertyColumn & { count: number }>();
				const context = this.model?.scope.context;
				for (const note of this.typed()) {
					const entry = this.entry(note.path);
					if (entry?.status !== 'ready') continue;
					for (const item of entry.document.items) {
						if (item.kind !== 'property' || !item.enabled) continue;
						const id = propertyColumnId(item.storedKey), kind = context ? lorePropertyKind(item.storedKey, context) : null;
						const column = columns.get(id) ?? { id, label: kind?.label ?? item.storedKey, kind: kind?.kind ?? 'ordinary', count: 0, types: [] };
						column.count++; columns.set(id, column);
					}
				}
				return [...columns.values()].sort((a, b) => b.count - a.count || a.label.localeCompare(b.label));
			}
			private visibleHistoryColumns(): LorePropertyColumn[] {
				const columns = this.historyColumns(), stored = this.choices()[`history:${typeSelectionKey(this.types)}`];
				if (!stored) return columns.slice(0, 5);
				const known = new Map(this.tableColumns(true).filter((column): column is LorePropertyColumn => column.kind !== 'builtin').map(column => [column.id, column]));
				return stored.map(id => known.get(id)!).filter(Boolean);
			}

			private drawChronology(parent: HTMLElement): void {
				const model = this.model!;
				if (!model.scope.owner) { parent.createDiv({ cls: 'saga-ps-message', text: `History is unavailable: the ${model.scope.kind === 'series' ? 'Series' : 'project'} needs ready Lore and Planning roots. The Lore tab still shows current Lore.` }); return; }
				if (!model.chronology || !model.entries) { parent.createDiv({ cls: 'saga-ps-message', text: 'Reading Lore history…' }); return; }
				if (model.chronology.error) parent.createDiv({ cls: 'saga-ps-filter', text: `Timeline positions are unavailable: ${model.chronology.error} Saved states remain readable.` });
				const excluded = this.axis === 'world' ? chronologyExclusionText(model.chronology.chronology?.calendar) : null;
				if (excluded) parent.createDiv({ cls: 'saga-ps-note saga-calendar-excluded-note', text: excluded.detail });
				if (this.chronologyMode === 'point') this.drawAtPoint(parent);
				else if (this.chronologyMode === 'lore') this.drawByLore(parent);
				else this.drawCompare(parent);
			}

			private stops(): HistoryNavigationStop[] { return historyNavigationStops(this.model?.chronology?.chronology ?? null, this.axis); }
			private cursorIndex(stops: readonly HistoryNavigationStop[]): number {
				const index = stops.findIndex(stop => stop.key === this.stopKey);
				return index >= 0 ? index : stops.length - 1;
			}
			private cursor(stops: readonly HistoryNavigationStop[]): HistoryCursor | null {
				const stop = stops[this.cursorIndex(stops)];
				if (!stop) return null;
				if (this.exactEvent && this.axis === 'world' && stop.events.some(item => item.event.path === this.exactEvent!.path && item.event.project?.id === this.exactEvent!.projectId))
					return { kind: 'event', projectId: this.exactEvent.projectId, path: this.exactEvent.path, side: 'after' };
				return stop.cursor;
			}

			/**
			 * The History slider: axis stops, Previous/Next, a jump list and the exact Events at a World time. Moving
			 * updates these controls in place and calls `moved`, so a drag keeps its pointer capture on the range.
			 */
			private navigation(parent: HTMLElement, stops: readonly HistoryNavigationStop[], moved: () => void): void {
				const panel = parent.createDiv({ cls: 'saga-maps-timeline saga-le-timeline' });
				if (!stops.length) {
					panel.createDiv({ cls: 'saga-ps-note', text: this.axis === 'world' ? 'No dated Timeline events: World time has no positions yet.' : 'The manuscript has no scenes: Manuscript order has no positions yet.' });
					return;
				}
				const scrub = panel.createDiv({ cls: 'saga-maps-timeline-scrub' });
				const previous = this.button(scrub, this.axis === 'world' ? 'Previous date/time' : 'Previous scene', () => go(this.cursorIndex(stops) - 1), { icon: 'chevron-left', cls: 'saga-maps-button' });
				const range = scrub.createEl('input', { type: 'range', attr: { min: '0', max: String(stops.length - 1), step: '1', 'aria-label': 'Chronological position' } });
				range.disabled = stops.length < 2;
				const next = this.button(scrub, this.axis === 'world' ? 'Next date/time' : 'Next scene', () => go(this.cursorIndex(stops) + 1), { icon: 'chevron-right', cls: 'saga-maps-button saga-maps-step-next' });
				const row = panel.createDiv({ cls: 'saga-le-position' });
				const label = row.createEl('output', { cls: 'saga-maps-timeline-anchor' });
				const jump = row.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Go to position' } });
				// Several books: Manuscript order keeps each book's scenes under its own heading, in Series order.
				const books = this.model?.chronology?.chronology?.projects ?? [];
				let group: HTMLElement = jump, groupProject: string | null = null;
				stops.forEach((entry, i) => {
					const project = entry.cursor.kind === 'scene-stop' && books.length > 1 ? entry.cursor.projectId : null;
					if (project && project !== groupProject) {
						groupProject = project;
						group = jump.createEl('optgroup', { attr: { label: books.find(book => book.id === project)?.name ?? project } });
					}
					group.createEl('option', { value: String(i), text: entry.label });
				});
				const events = this.axis === 'world' ? row.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': 'Event at this time' } }) : null;
				if (events) setTooltip(events, 'Choose one Event to read exactly at it; ties between Events at one time stay unresolved.');
				const sync = () => {
					const index = this.cursorIndex(stops), stop = stops[index]!;
					range.value = String(index); range.setAttribute('aria-valuetext', stop.label);
					previous.disabled = index <= 0; next.disabled = index >= stops.length - 1;
					label.setText(stop.label); jump.value = String(index);
					if (!events) return;
					events.empty();
					events.createEl('option', { value: '', text: stop.events.length === 1 ? `Event: ${stop.events[0]!.event.title}` : stop.events.length ? `All ${stop.events.length} events at this time` : 'No event at this time' });
					if (stop.events.length > 1) stop.events.forEach((item, i) => events.createEl('option', { value: String(i), text: `${item.event.title}${this.bookSuffix(item.event.project?.id)}` }));
					const exact = this.exactEvent ? stop.events.findIndex(item => item.event.path === this.exactEvent!.path && item.event.project?.id === this.exactEvent!.projectId) : -1;
					events.value = exact >= 0 ? String(exact) : '';
					events.disabled = stop.events.length < 2;
				};
				const go = (index: number) => {
					const stop = stops[Math.max(0, Math.min(stops.length - 1, index))];
					if (!stop || stop.key === this.stopKey && !this.exactEvent) return;
					this.stopKey = stop.key; this.exactEvent = null;
					sync(); moved();
				};
				range.addEventListener('input', () => go(Number(range.value)));
				jump.addEventListener('change', () => go(Number(jump.value)));
				events?.addEventListener('change', () => {
					const stop = stops[this.cursorIndex(stops)]!, item = events.value ? stop.events[Number(events.value)] : null;
					this.exactEvent = item?.event.project ? { projectId: item.event.project.id, path: item.event.path } : null;
					moved();
				});
				sync();
			}

			/** Per note: its resolution at the cursor and the item → column map, or why it has none. */
			private resolveAt(note: LoreExplorerNote, cursor: HistoryCursor | null): { result: HistoryResolution; columns: Map<string, HistoryItemResolution> } | { error: string } {
				const entry = this.entry(note.path);
				if (!entry) return { error: 'History was not read.' };
				if (entry.status === 'error') return { error: entry.message };
				if (!cursor) return { error: 'No chronological position on this axis.' };
				const result = entry.resolver.resolve(this.axis, cursor);
				const columns = new Map<string, HistoryItemResolution>();
				for (const item of result.items) {
					const definition = entry.document.items.find(candidate => candidate.id === item.itemId);
					if (definition?.kind === 'property') columns.set(propertyColumnId(definition.storedKey), item);
				}
				return { result, columns };
			}

			private drawAtPoint(parent: HTMLElement): void {
				const stops = this.stops();
				let results: HTMLElement | null = null;
				// Slider moves repaint only the results, once per frame; the slider itself keeps the drag.
				this.navigation(parent, stops, () => {
					if (this.frame !== null) return;
					this.frame = window.requestAnimationFrame(() => {
						this.frame = null;
						if (!results) return;
						const scrolls = ['.saga-le-table-wrap', '.saga-le-aside'].map(selector => {
							const element = results?.querySelector(selector);
							return { selector, left: element?.scrollLeft ?? 0, top: element?.scrollTop ?? 0 };
						});
						this.stopColumnResize?.(); this.stopColumnDrag?.(); results.empty(); this.freshDetails(); this.pointResults(results, this.cursor(stops));
						for (const scroll of scrolls) {
							const element = results.querySelector(scroll.selector); if (element) { element.scrollLeft = scroll.left; element.scrollTop = scroll.top; }
						}
					});
				});
				results = parent.createDiv({ cls: 'saga-le-results' });
				this.pointResults(results, this.cursor(stops));
			}

			private pointResults(parent: HTMLElement, cursor: HistoryCursor | null): void {
				const { notes, without } = this.historyNotes(), columns = this.visibleTableColumns(true);
				const readings = new Map<string, ReturnType<LoreExplorerView['resolveAt']>>();
				const read = (note: LoreExplorerNote) => {
					let value = readings.get(note.path); if (!value) { value = this.resolveAt(note, cursor); readings.set(note.path, value); } return value;
				};
				if (this.sort.column.startsWith('p:')) {
					const value = (note: LoreExplorerNote) => { const reading = read(note); return 'error' in reading ? null : reading.columns.get(this.sort.column)?.value ?? null; };
					notes.sort((a, b) => {
						const va = value(a), vb = value(b), ea = this.emptyHistory(va), eb = this.emptyHistory(vb);
						const tie = a.title.localeCompare(b.title, undefined, { numeric: true, sensitivity: 'base' }) || a.path.localeCompare(b.path);
						if (ea || eb) return ea === eb ? tie : ea ? 1 : -1;
						const compare = va?.presence === 'present' && vb?.presence === 'present' && typeof va.value === 'number' && typeof vb.value === 'number'
							? va.value - vb.value : historyValueText(va).localeCompare(historyValueText(vb), undefined, { numeric: true, sensitivity: 'base' });
						return this.sort.direction * compare || tie;
					});
				}
				const { main, aside } = this.layout(parent);
				if (without) main.createDiv({ cls: 'saga-ps-note', text: `${without.toLocaleString()} matching ${without === 1 ? 'note has' : 'notes have'} no History; ${without === 1 ? 'it remains' : 'they remain'} in the Lore tab.` });
				if (!notes.length) main.createDiv({ cls: 'saga-ps-message', text: 'No matching Lore note has History yet. Open a note’s History from Lore Details to start one.' });
				else {
					const body = this.tableBody(main, columns, 'Lore at this point');
					const [from, to] = this.pager(main, notes.length);
					for (const note of body ? notes.slice(from, to) : []) {
						const row = body!.createEl('tr', { cls: 'saga-le-row' });
						this.selectable(row, note.path);
						row.setAttribute('aria-label', note.title);
						const reading = read(note);
						for (const column of columns) {
							const cell = row.createEl('td');
							if (this.builtinCell(cell, note, column.id)) continue;
							if (column.id === 'status') {
								if ('error' in reading) this.certainty(cell, 'repair', reading.error);
								else this.certainty(cell, noteCertainty(reading.result.items), reading.result.reason);
								continue;
							}
							if ('error' in reading) { cell.createSpan({ cls: 'saga-ps-muted', text: '—' }); continue; }
							const item = reading.columns.get(column.id);
							if (!item) { this.certainty(cell, 'untracked', 'This property is not historically tracked for this note.'); continue; }
							this.historyValue(cell, item.value, note.path);
							const certainty = itemCertainty(item);
							if (certainty !== 'confirmed') this.certainty(cell, certainty, item.reason).addClass('is-inline');
						}
					}
				}
				this.pointDetails(aside, cursor);
			}

			private stateLabel(entry: ReadyEntry, stateId: string): string {
				const found = stateEntry(entry, stateId);
				return `${found?.label ?? 'State'}${found?.current ? ' · Current' : ''}`;
			}
			/** The Event, Scene or Chapter a state is assigned to, with a link when its note still resolves. */
			private anchor(parent: HTMLElement, state: HistoryState): void {
				const chronology = this.model?.chronology?.chronology ?? null, anchor = state.anchor;
				if (state.kind === 'baseline') { parent.createSpan({ cls: 'saga-ps-muted', text: 'Recorded baseline; not dated' }); return; }
				if (anchor.kind === 'unanchored') { parent.createSpan({ cls: 'saga-ps-muted', text: 'Unassigned' }); return; }
				const project = chronology?.projects.find(candidate => candidate.id === anchor.projectId);
				const path = anchor.kind === 'event' ? project?.eventIds.get(anchor.eventId) : anchor.kind === 'scene' ? project?.sceneIds.get(anchor.sceneId) : null;
				const kind = anchor.kind === 'event' ? 'Event' : anchor.kind === 'scene' ? 'Scene' : 'Chapter';
				parent.createSpan({ cls: 'saga-ps-muted', text: `${kind}: ` });
				if (anchor.kind === 'chapter') { parent.appendText(`${anchor.relativeFolderPath.split('/').pop() ?? anchor.relativeFolderPath}${this.bookSuffix(anchor.projectId)}`); return; }
				if (!path) { parent.createSpan({ cls: 'saga-ps-muted', text: 'Missing target (repair in History)' }); return; }
				const event = anchor.kind === 'event' ? chronology?.events.find(item => item.event.path === path && item.event.project?.id === anchor.projectId) : null;
				this.noteLink(parent, { path, title: event?.event.title ?? path.split('/').pop()!.replace(/\.md$/iu, '') });
				if (event?.event.dateText) parent.createSpan({ cls: 'saga-ps-muted', text: ` · ${chronologyDateText(event.event)}${event.event.timeText ? ` ${event.event.timeText}` : ''}` });
				const book = this.bookSuffix(anchor.projectId);
				if (book) parent.createSpan({ cls: 'saga-ps-muted', text: book });
			}
			/** " · Book name" when the chronology spans several books (a Series owner), so positions keep their book. */
			private bookSuffix(projectId: string | undefined): string {
				const projects = this.model?.chronology?.chronology?.projects ?? [];
				if (projects.length < 2 || !projectId) return '';
				return ` · ${projects.find(candidate => candidate.id === projectId)?.name ?? projectId}`;
			}

			private noHistory(parent: HTMLElement, note: LoreExplorerNote): boolean {
				if (note.historyId) return false;
				parent.createDiv({ cls: 'saga-ps-note', text: 'This note has no History. Its current properties are in the Lore tab; start History from Lore Details (History, then New state).' });
				return true;
			}

			private pointDetails(aside: HTMLElement, cursor: HistoryCursor | null): void {
				const note = this.selectedNote();
				if (!note) { aside.createDiv({ cls: 'saga-ps-note', text: 'Select a note to read its historical properties and sections at this point.' }); return; }
				const entry = this.entry(note.path), reading = this.resolveAt(note, cursor);
				const establishing = 'error' in reading ? [] : [...new Map(reading.result.items.filter(item => !item.persistent).flatMap(item => item.establishing).map(state => [state.id, state])).values()];
				this.profile(aside, note, establishing.length === 1 ? establishing[0]!.id : undefined);
				if (this.noHistory(aside, note)) return;
				if ('error' in reading || entry?.status !== 'ready') { aside.createDiv({ cls: 'saga-ps-note', text: 'error' in reading ? reading.error : 'History was not read.' }); return; }
				const status = aside.createDiv({ cls: 'saga-le-detail-status' });
				status.createSpan({ text: 'Status at this point ' });
				this.certainty(status, noteCertainty(reading.result.items), reading.result.reason);
				if (establishing.length) {
					const by = aside.createDiv({ cls: 'saga-le-detail-by' });
					by.createSpan({ cls: 'saga-ps-muted', text: establishing.length === 1 ? 'Established by ' : 'Established by several states: ' });
					establishing.forEach((state, i) => { if (i) by.appendText('; '); by.appendText(`${this.stateLabel(entry, state.id)} · `); this.anchor(by, state); });
				}
				this.historyItems(aside, entry, reading.result);
				if (reading.result.unpositioned.length)
					aside.createDiv({ cls: 'saga-ps-note', text: `${reading.result.unpositioned.length.toLocaleString()} saved ${reading.result.unpositioned.length === 1 ? 'state has' : 'states have'} no position on this axis and ${reading.result.unpositioned.length === 1 ? 'is' : 'are'} not used here.` });
			}

			/** Historical properties and sections of one resolution, with certainty; Persistent fields read the current note. */
			private historyItems(parent: HTMLElement, entry: ReadyEntry, result: HistoryResolution): void {
				const units = entry.compose(result);
				const properties = units.filter(unit => unit.item?.kind === 'property' && unit.resolution);
				const sections = units.filter(unit => unit.item?.kind === 'section' && unit.resolution);
				const persistent = units.filter(unit => !unit.item && unit.heading && !unit.key.startsWith('property:')).map(unit => headingLabel(unit.heading));
				const panel = parent.createDiv({ cls: 'saga-le-panel' });
				panel.createDiv({ cls: 'saga-le-detail-section', text: 'Historical properties' });
				if (!properties.length) panel.createDiv({ cls: 'saga-ps-note', text: 'No historical properties are tracked.' });
				else {
					const grid = panel.createDiv({ cls: 'saga-le-pairs' });
					for (const unit of properties) {
						const resolution = unit.resolution!, pair = grid.createDiv({ cls: 'saga-le-pair' });
						pair.createDiv({ cls: 'saga-le-pair-label', text: itemLabel(unit.item!, this.model?.scope) });
						const value = pair.createDiv({ cls: 'saga-le-pair-value' });
						this.historyValue(value, resolution.value, unit.sourcePath);
						const certainty = itemCertainty(resolution);
						if (certainty !== 'confirmed') this.certainty(value, certainty, resolution.reason).addClass('is-inline');
					}
				}
				if (sections.length) {
					const prose = parent.createDiv({ cls: 'saga-le-panel saga-le-body' });
					for (const unit of sections) {
						const resolution = unit.resolution!;
						const heading = prose.createDiv({ cls: 'saga-le-section-heading' });
						heading.createSpan({ text: headingLabel(unit.heading) || 'Untitled section' });
						if (unit.detached) heading.createSpan({ cls: 'saga-ps-muted', text: ' · detached' });
						const certainty = itemCertainty(resolution);
						if (certainty !== 'confirmed') this.certainty(heading, certainty, resolution.reason).addClass('is-inline');
						const markdown = unit.value?.presence === 'present' && typeof unit.value.value === 'string' ? unit.value.value : '';
						if (markdown) this.markdown(prose.createDiv({ cls: 'saga-le-section-prose' }), markdown, unit.sourcePath);
						else prose.createDiv({ cls: 'saga-ps-muted', text: historyValueText(unit.value) });
					}
				} else parent.createDiv({ cls: 'saga-ps-note', text: 'No historical sections are tracked.' });
				if (persistent.length) parent.createDiv({ cls: 'saga-ps-note', text: `Persistent (read from the current note, not historical): ${persistent.join(', ')}.` });
			}

			// ── By lore ───────────────────────────────────────────────────

			/** Reads one note's states once: records, readings at their own stops and confirmed changes between neighbours. */
			private stateSet(entry: ReadyEntry): StateSet {
				const timeline = loreStateTimeline(entry.document, this.model?.chronology?.chronology ?? null, this.axis);
				const order = [...timeline.baseline ? [timeline.baseline] : [], ...timeline.positioned.flatMap(group => group.states), ...timeline.unpositioned, ...timeline.unassigned];
				const records = new Map(order.map(state => [state.state.id, historyRecordResolution({ document: entry.document, resolver: entry.resolver }, state.state)]));
				const readings = new Map<string, HistoryResolution>(), group = new Map<string, number>(), changes = new Map<string, LoreComparisonItem[]>();
				timeline.positioned.forEach((positioned, index) => {
					const reading = entry.resolver.resolve(this.axis, positioned.stop.cursor);
					for (const state of positioned.states) { readings.set(state.state.id, reading); group.set(state.state.id, index); }
				});
				const side = (stateId: string): LoreComparisonSide => ({ stateId, record: records.get(stateId)!, at: readings.get(stateId) ?? null });
				timeline.positioned.forEach((positioned, index) => {
					const previous = timeline.positioned[index - 1];
					// Neighbouring single-state stops only: states sharing a stop have no established order.
					if (!previous || previous.states.length !== 1 || positioned.states.length !== 1) return;
					changes.set(positioned.states[0]!.state.id, loreStateComparison(side(previous.states[0]!.state.id), side(positioned.states[0]!.state.id), true));
				});
				const items = entry.document.items.filter(item => item.enabled || order.some(state => records.get(state.state.id)!.items.some(value => value.itemId === item.id)));
				return { entry, timeline, order, records, readings, group, changes, items };
			}
			private side(set: StateSet, stateId: string): LoreComparisonSide { return { stateId, record: set.records.get(stateId)!, at: set.readings.get(stateId) ?? null }; }
			/** Only distinct positioned stops establish which compared state is earlier. */
			private ordered(set: StateSet, from: string, to: string): boolean {
				const a = set.group.get(from), b = set.group.get(to);
				return a !== undefined && b !== undefined && a < b;
			}
			/** Defaults: the latest positioned state, compared with the positioned state before it (else the Initial state). */
			private comparePair(set: StateSet, chosen: { from: string | null; to: string | null } = { from: this.fromChosen ? this.compareFrom : null, to: this.compareTo }): { from: string | null; to: string | null } {
				const ids = new Set(set.order.map(state => state.state.id));
				const positioned = set.timeline.positioned.flatMap(group => group.states.map(state => state.state.id));
				const to = chosen.to && ids.has(chosen.to) ? chosen.to : positioned.at(-1) ?? set.order[0]?.state.id ?? null;
				let from = chosen.from && ids.has(chosen.from) ? chosen.from : null;
				if (!from && to) {
					const index = positioned.indexOf(to);
					from = index > 0 ? positioned[index - 1]! : set.timeline.baseline && set.timeline.baseline.state.id !== to ? set.timeline.baseline.state.id : null;
				}
				return { from, to };
			}
			private chooseState(stateId: string, as: 'from' | 'to'): void {
				if (as === 'from') { this.compareFrom = stateId; this.fromChosen = true; }
				else { this.compareTo = stateId; if (this.compareFrom === stateId) this.fromChosen = false; }
				this.focusItem = null; this.draw();
			}

			/** By lore's and Compare's note picker over the shown notes, with Previous/Next; null (with a message) when none match. */
			private noteBar(parent: HTMLElement): LoreExplorerNote | null {
				const notes = this.filtered();
				if (!notes.length) { parent.createDiv({ cls: 'saga-ps-message', text: this.emptyText() }); return null; }
				if (!this.selected || !notes.some(note => note.path === this.selected)) this.selected = (notes.find(note => note.historyId) ?? notes[0]!).path;
				const index = notes.findIndex(note => note.path === this.selected), note = notes[index]!;
				const bar = parent.createDiv({ cls: 'saga-le-note-bar' });
				this.button(bar, '', () => this.select(notes[index - 1]!.path), { icon: 'chevron-left', tip: 'Previous note' }).disabled = index <= 0;
				// Saga's searchable dropdown over the notes the view's type, applicability and search filters show.
				const field = bar.createDiv({ cls: 'saga-le-note-field' });
				setIcon(field.createSpan({ cls: 'saga-le-icon', attr: { 'aria-hidden': 'true' } }), 'search');
				const input = field.createEl('input', { type: 'search', attr: { 'aria-label': 'Lore note', placeholder: 'Search the shown lore notes…', autocomplete: 'off' } });
				input.value = note.title;
				input.addEventListener('focus', () => input.select());
				this.picker?.dispose();
				this.picker = bindSearchDropdown(field, input, 'lore-explorer-note', () => notes.map(candidate => ({ title: candidate.title, path: candidate.path,
					...candidate.historyId ? { indicator: { icon: 'history', label: 'Has History' } } : {} })), candidate => this.select(candidate.path));
				bar.createSpan({ cls: 'saga-ps-muted saga-le-note-count', text: `${(index + 1).toLocaleString()} of ${notes.length.toLocaleString()}` });
				this.button(bar, '', () => this.select(notes[index + 1]!.path), { icon: 'chevron-right', tip: 'Next note' }).disabled = index >= notes.length - 1;
				return note;
			}

			private drawByLore(parent: HTMLElement): void {
				const note = this.noteBar(parent);
				if (!note) return;
				const entry = this.entry(note.path);
				const { main, aside } = this.layout(parent, true);
				if (this.noHistory(main, note)) { this.profile(aside, note); return; }
				if (entry?.status !== 'ready') { this.profile(aside, note); main.createDiv({ cls: 'saga-ps-note', text: entry?.status === 'error' ? entry.message : 'History was not read.' }); return; }
				const set = this.stateSet(entry), pair = this.comparePair(set);
				this.compareBar(main, set, pair);
				this.chronicle(main, set, pair);
				const item = this.focusItem ? set.items.find(candidate => candidate.id === this.focusItem) : undefined;
				if (item) this.itemDetail(aside, note, set, item);
				else this.comparison(aside, note, set, pair);
			}

			/**
			 * The note's chronicle: a thin strip with every positioned state at its actual axis position, then one
			 * column per state in axis order (evenly spaced, so labels never collide) and a band per tracked item whose
			 * unchanged spans merge, so each change is a visible boundary. Unplaced states follow, never merged.
			 */
			private chronicle(parent: HTMLElement, set: StateSet, pair: { from: string | null; to: string | null }): void {
				const panel = parent.createDiv({ cls: 'saga-le-panel' });
				const head = panel.createDiv({ cls: 'saga-le-panel-head' });
				head.createSpan({ cls: 'saga-le-panel-title', text: this.axis === 'world' ? 'History in World time' : 'History in Manuscript order' });
				head.createSpan({ cls: 'saga-ps-subtitle', text: 'Click a state to compare it; Shift-click to choose the state it is compared with.' });
				const { stops, positioned } = set.timeline;
				const pick = (element: HTMLElement, id: string) => element.addEventListener('click', event => this.chooseState(id, event.shiftKey ? 'from' : 'to'));
				// The note's own span: from its first to its last positioned state (proportional World time, ordinal
				// scenes), after a short untracked part for everything before it, where the not-dated Initial state sits.
				if (positioned.length) {
					const BEFORE = 14;
					const value = (index: number) => { const stop = stops[index]!; return this.axis === 'world' && stop.cursor.kind === 'world-stop' && Number.isFinite(stop.cursor.at) ? stop.cursor.at : index; };
					const values = positioned.map(group => value(group.index)), min = values[0]!, max = values.at(-1)!;
					// Close states keep a minimum gap so neighbours never cover each other; order is preserved.
					const gap = positioned.length > 1 ? Math.min(0.06, 0.9 / (positioned.length - 1)) : 0;
					const spread: number[] = [];
					values.forEach((entry, i) => spread.push(positioned.length === 1 ? 0.5 : Math.max(max === min ? i / (positioned.length - 1) : (entry - min) / (max - min), i ? spread[i - 1]! + gap : 0)));
					const last = Math.max(1, spread.at(-1) ?? 1);
					const strip = panel.createDiv({ cls: 'saga-le-strip' });
					strip.setCssProps({ '--saga-le-before': `${BEFORE}%` });
					strip.createDiv({ cls: 'saga-le-strip-before' });
					strip.createDiv({ cls: 'saga-le-strip-line' });
					const dot = (x: number, cls: string, tip: string, id: string | null, selected: boolean) => {
						const button = strip.createEl('button', { cls: `saga-le-strip-dot ${cls}`, attr: { type: 'button', 'aria-label': tip } });
						button.setCssProps({ '--saga-le-x': `${x}%` });
						button.toggleClass('is-selected', selected);
						setTooltip(button, tip);
						if (id) pick(button, id); else button.disabled = true;
					};
					const baseline = set.timeline.baseline;
					if (baseline) dot(0, 'is-initial', 'Initial state · recorded baseline, not dated', baseline.state.id, baseline.state.id === pair.to || baseline.state.id === pair.from);
					positioned.forEach((group, i) => dot(BEFORE + (100 - BEFORE) * spread[i]! / last, group.states.length > 1 ? 'is-unordered' : '',
						`${group.stop.label}: ${group.states.map(state => state.label).join(', ')}${group.states.length > 1 ? ' (order not established)' : ''}`,
						group.states.at(-1)!.state.id, group.states.some(state => state.state.id === pair.to || state.state.id === pair.from)));
					const ends = panel.createDiv({ cls: 'saga-le-strip-ends' });
					ends.setCssProps({ '--saga-le-before': `${BEFORE}%` });
					ends.createSpan({ cls: 'is-before', text: 'Untracked before' });
					ends.createSpan({ text: positioned[0]!.stop.label });
					if (positioned.length > 1) ends.createSpan({ cls: 'is-last', text: positioned.at(-1)!.stop.label });
				} else panel.createDiv({ cls: 'saga-ps-note', text: stops.length ? 'No saved state has a position on this axis.'
					: this.axis === 'world' ? 'No dated Timeline events: World time has no positions yet.' : 'The manuscript has no scenes yet.' });

				// The Initial state leads (a not-dated predecessor, never merged), then the positioned run, then unplaced states.
				const initial = set.timeline.baseline ? [set.timeline.baseline] : [];
				const placed = positioned.flatMap(group => group.states), loose = [...set.timeline.unpositioned, ...set.timeline.unassigned];
				const columns = [...initial, ...placed, ...loose], lead = initial.length, run = lead + placed.length;
				const wrap = panel.createDiv({ cls: 'saga-le-chronicle-wrap' });
				const grid = wrap.createDiv({ cls: 'saga-le-chronicle', attr: { role: 'grid', 'aria-label': 'States and their historical values' } });
				grid.setCssProps({ '--saga-le-columns': String(columns.length) });
				const cell = (cls: string, row: number, column: number, span = 1) => {
					const element = grid.createDiv({ cls });
					element.setCssProps({ '--saga-le-row': String(row), '--saga-le-col': String(column + 2), '--saga-le-span': String(span) });
					return element;
				};
				// One continuous sticky rail behind the item column, so scrolled columns slide under a single edge.
				const rail = grid.createDiv({ cls: 'saga-le-chronicle-rail', attr: { 'aria-hidden': 'true' } });
				rail.setCssProps({ '--saga-le-row': `1 / span ${set.items.length + 2}` });
				// Row 1: positions (several states at one stop share a dashed header); row 2: the states.
				const corner = grid.createDiv({ cls: 'saga-le-chronicle-corner' });
				corner.setCssProps({ '--saga-le-row': '1 / span 2' });
				corner.setText('Item');
				let column = 0;
				if (lead) { const header = cell('saga-le-chronicle-stop is-loose', 1, column, 1); header.setText('Not dated'); setTooltip(header, 'The Initial state: a recorded baseline, not dated'); column += 1; }
				for (const group of positioned) {
					const header = cell(`saga-le-chronicle-stop${group.states.length > 1 ? ' is-unordered' : ''}`, 1, column, group.states.length);
					header.setText(group.stop.label); setTooltip(header, group.states.length > 1 ? `${group.stop.label}: these states’ order is not established` : group.stop.label);
					column += group.states.length;
				}
				if (loose.length) cell('saga-le-chronicle-stop is-loose', 1, column, loose.length).setText('Not positioned on this axis');
				columns.forEach((state, i) => {
					const id = state.state.id, changed = set.changes.get(id)?.some(item => item.confirmed) ?? false;
					const button = cell('saga-le-chronicle-state', 2, i).createEl('button', { cls: 'saga-le-state-pill', attr: { type: 'button' } });
					button.toggleClass('is-to', id === pair.to); button.toggleClass('is-from', id === pair.from); button.toggleClass('is-changed', changed);
					button.createSpan({ cls: 'saga-le-state-dot', attr: { 'aria-hidden': 'true' } });
					button.createSpan({ text: state.label });
					if (state.current) button.createSpan({ cls: 'saga-le-state-badge', text: 'Current' });
					if (id === pair.to || id === pair.from) button.createSpan({ cls: 'saga-le-state-badge is-role', text: id === pair.to ? 'To' : 'From' });
					const where = i >= lead && i < run ? '' : state.state.kind === 'baseline' ? 'Initial state, not dated' : state.state.anchor.kind === 'unanchored' ? 'Unassigned' : 'Assigned, but not on this axis';
					button.setAttribute('aria-label', `${state.label}${state.current ? ', current' : ''}${where ? `, ${where}` : ''}${changed ? ', confirmed change' : ''}`);
					setTooltip(button, `${state.label}${where ? ` · ${where}` : ''}${changed ? ' · confirmed change from the previous state' : ''}`);
					pick(button, id);
				});
				if (!set.items.length) { panel.createDiv({ cls: 'saga-ps-note', text: 'This note tracks no historical properties or sections yet.' }); return; }
				set.items.forEach((item, row) => {
					const label = grid.createDiv({ cls: 'saga-le-chronicle-item' });
					label.setCssProps({ '--saga-le-row': String(row + 3) });
					const button = label.createEl('button', { cls: 'saga-ps-link', text: itemLabel(item, this.model?.scope), attr: { type: 'button' } });
					setTooltip(button, 'Show this item across all states');
					button.addEventListener('click', () => { this.focusItem = item.id; this.draw(); });
					if (item.kind === 'section') label.createSpan({ cls: 'saga-ps-muted', text: 'Section' });
					const value = (index: number) => set.records.get(columns[index]!.state.id)!.items.find(entry => entry.itemId === item.id);
					const key = (index: number) => { const entry = value(index); return entry ? JSON.stringify([entry.persistent ?? false, entry.value]) : 'none'; };
					for (let start = 0; start < columns.length;) {
						// Unchanged neighbours merge within the positioned run; unplaced states are always their own band.
						let end = start + 1;
						if (start >= lead && start < run) while (end < run && key(end) === key(start)) end++;
						const entry = value(start), state = columns[start]!.state;
						const change = set.changes.get(state.id)?.find(candidate => candidate.itemId === item.id);
						const band = cell('saga-le-band', row + 3, start, end - start);
						band.toggleClass('is-loose', start < lead || start >= run);
						if (start > lead && start < run) band.addClass(change?.confirmed ? 'is-changed' : 'is-differs');
						band.toggleClass('is-to', columns.slice(start, end).some(column => column.state.id === pair.to));
						if (!entry) band.createSpan({ cls: 'saga-ps-muted', text: 'Not recorded' });
						else if (entry.persistent) this.certainty(band, 'persistent', entry.reason);
						else if (item.kind === 'section') band.createSpan({ cls: 'saga-le-band-excerpt', text: entry.value?.presence === 'present' && typeof entry.value.value === 'string' && entry.value.value.trim()
							? sectionExcerpt(entry.value.value, 70).text : historyValueText(entry.value) });
						else this.historyValue(band, entry.value, this.selected ?? '');
						const span = columns.slice(start, end).map(column => column.label);
						setTooltip(band, `${span.length > 1 ? `${span[0]} – ${span.at(-1)}` : span[0]}${start > lead && start < run ? change?.confirmed ? ' · confirmed change' : ' · differs from the previous state; no confirmed change' : ''}`);
						band.addEventListener('click', () => { this.focusItem = item.id; this.compareTo = state.id; if (this.compareFrom === state.id) this.fromChosen = false; this.draw(); });
						start = end;
					}
				});
				const legend = panel.createDiv({ cls: 'saga-le-legend' });
				for (const [cls, text] of [['is-changed', 'Confirmed change'], ['is-differs', 'Differs, change not confirmed'], ['is-unordered', 'Order not established']] as const) {
					const entry = legend.createSpan({ cls: 'saga-le-legend-entry' });
					entry.createSpan({ cls: `saga-le-legend-mark ${cls}` }); entry.appendText(text);
				}
			}

			private compareBar(parent: HTMLElement, set: StateSet, pair: { from: string | null; to: string | null }): void {
				const bar = parent.createDiv({ cls: 'saga-le-compare-bar' });
				const picker = (label: string, value: string | null, as: 'from' | 'to') => {
					const wrap = bar.createEl('label', { cls: 'saga-le-compare-pick' });
					wrap.createSpan({ cls: 'saga-ps-muted', text: label });
					const select = this.stateSelect(wrap, set, `${label} state`, value);
					select.addEventListener('change', () => this.chooseState(select.value, as));
				};
				picker('Compare', pair.from, 'from');
				this.button(bar, '', () => { if (!pair.from || !pair.to) return; this.compareFrom = pair.to; this.compareTo = pair.from; this.fromChosen = true; this.focusItem = null; this.draw(); },
					{ icon: 'arrow-left-right', tip: 'Swap the compared states' });
				picker('with', pair.to, 'to');
			}

			/** Every state in presentation order, each with its stop on this axis (or why it has none). */
			private stateSelect(parent: HTMLElement, set: StateSet, label: string, value: string | null): HTMLSelectElement {
				const select = parent.createEl('select', { cls: 'dropdown saga-le-select', attr: { 'aria-label': label } });
				for (const state of set.order) select.createEl('option', { value: state.state.id, text: `${state.label}${state.current ? ' · Current' : ''} · ${this.statePlace(set, state)}` });
				if (value) select.value = value;
				return select;
			}
			private statePlace(set: StateSet, state: LoreStateEntry): string {
				return set.group.has(state.state.id) ? set.timeline.positioned[set.group.get(state.state.id)!]!.stop.label
					: state.state.kind === 'baseline' ? 'not dated' : state.state.anchor.kind === 'unanchored' ? 'unassigned' : 'not on this axis';
			}

			/** The selected pair: properties before/after and sections as formatted prose side by side. */
			private comparison(aside: HTMLElement, note: LoreExplorerNote, set: StateSet, pair: { from: string | null; to: string | null }): void {
				this.profile(aside, note, pair.to ?? undefined);
				if (!pair.to) { aside.createDiv({ cls: 'saga-ps-note', text: 'This note has no saved states yet.' }); return; }
				const to = set.entry.document.states.find(state => state.id === pair.to)!, from = pair.from ? set.entry.document.states.find(state => state.id === pair.from) : null;
				const head = aside.createDiv({ cls: 'saga-le-compare-head' });
				const side = (state: HistoryState, label: string) => {
					const block = head.createDiv({ cls: 'saga-le-compare-side' });
					block.createDiv({ cls: 'saga-ps-muted', text: label });
					block.createDiv({ cls: 'saga-le-compare-state', text: this.stateLabel(set.entry, state.id) });
					this.anchor(block.createDiv(), state);
				};
				if (from) side(from, 'From');
				side(to, from ? 'To' : 'State');
				if (!from) {
					aside.createDiv({ cls: 'saga-ps-note', text: 'Choose a second state to compare. Its saved values are shown.' });
					this.historyItems(aside, set.entry, set.records.get(to.id)!);
					return;
				}
				const ordered = this.ordered(set, from.id, to.id);
				aside.createDiv({ cls: 'saga-ps-note', text: ordered
					? 'From is at an earlier position on this axis. Highlighted differences are confirmed changes.'
					: 'These states have no established order on this axis, so differences are shown but are not confirmed changes.' });
				const items = loreStateComparison(this.side(set, from.id), this.side(set, to.id), ordered);
				const definitions = new Map(set.items.map(item => [item.id, item]));
				const properties = items.filter(item => definitions.get(item.itemId)?.kind === 'property');
				const sections = items.filter(item => definitions.get(item.itemId)?.kind === 'section');
				if (properties.length) {
					const panel = aside.createDiv({ cls: 'saga-le-panel' });
					panel.createDiv({ cls: 'saga-le-detail-section', text: 'Historical properties' });
					const table = panel.createEl('table', { cls: 'saga-le-table saga-le-compare-table' });
					const header = table.createEl('thead').createEl('tr');
					for (const label of ['Property', 'From', 'To']) header.createEl('th', { text: label, attr: { scope: 'col' } });
					const body = table.createEl('tbody');
					for (const item of properties) {
						const row = body.createEl('tr');
						row.toggleClass('is-changed', item.confirmed); row.toggleClass('is-different', item.differs && !item.confirmed);
						const label = row.createEl('th', { attr: { scope: 'row' } });
						const button = label.createEl('button', { cls: 'saga-ps-link', text: itemLabel(definitions.get(item.itemId)!, this.model?.scope), attr: { type: 'button' } });
						button.addEventListener('click', () => { this.focusItem = item.itemId; this.draw(); });
						if (item.persistent) { const cell = row.createEl('td', { attr: { colspan: '2' } }); this.certainty(cell, 'persistent', 'Persistent at one of these states: both read the current note.'); continue; }
						this.historyValue(row.createEl('td', { cls: 'saga-le-before-cell' }), item.before, note.path);
						const after = row.createEl('td');
						this.historyValue(after, item.after, note.path);
						if (item.confirmed) after.createSpan({ cls: 'saga-le-changed', text: 'Changed' });
						else if (item.differs) after.createSpan({ cls: 'saga-ps-muted', text: ' · differs' });
					}
				}
				for (const item of sections) this.sectionComparison(aside, definitions.get(item.itemId)!, item, note.path);
				if (!items.length) aside.createDiv({ cls: 'saga-ps-note', text: 'No historical items are recorded in these states.' });
			}

			/** One section's two versions as formatted prose: unchanged paragraphs once, changed ones side by side. */
			private sectionComparison(parent: HTMLElement, item: HistoryItem, comparison: LoreComparisonItem, sourcePath: string): void {
				const panel = parent.createDiv({ cls: 'saga-le-panel saga-le-prose-compare' });
				const head = panel.createDiv({ cls: 'saga-le-section-heading' });
				const title = head.createEl('button', { cls: 'saga-ps-link', text: itemLabel(item, this.model?.scope), attr: { type: 'button' } });
				title.addEventListener('click', () => { this.focusItem = item.id; this.draw(); });
				if (comparison.persistent) { this.certainty(head, 'persistent', 'Persistent at one of these states: both read the current note.').addClass('is-inline'); return; }
				const text = (value: ItemValue | null) => value?.presence === 'present' && typeof value.value === 'string' ? value.value : '';
				const before = text(comparison.before), after = text(comparison.after);
				if (comparison.confirmed) head.createSpan({ cls: 'saga-le-changed', text: 'Changed' });
				else if (comparison.differs) head.createSpan({ cls: 'saga-ps-muted', text: ' · differs' });
				else head.createSpan({ cls: 'saga-ps-muted', text: ' · unchanged' });
				if (!comparison.differs) {
					const same = panel.createEl('details');
					same.createEl('summary', { cls: 'saga-ps-muted', text: 'Show text' });
					if (after) this.markdown(same.createDiv({ cls: 'saga-le-section-prose' }), after, sourcePath);
					else same.createDiv({ cls: 'saga-ps-muted', text: historyValueText(comparison.after) });
					return;
				}
				if (!before || !after) {
					const grid = panel.createDiv({ cls: 'saga-le-prose-grid' });
					for (const [value, markdown, cls] of [[comparison.before, before, 'is-removed'], [comparison.after, after, 'is-added']] as const) {
						const cell = grid.createDiv({ cls: `saga-le-prose-cell ${markdown ? cls : ''}` });
						if (markdown) this.markdown(cell, markdown, sourcePath); else cell.createSpan({ cls: 'saga-ps-muted', text: historyValueText(value) });
					}
					return;
				}
				const grid = panel.createDiv({ cls: 'saga-le-prose-grid' });
				grid.createDiv({ cls: 'saga-le-prose-label', text: 'From' }); grid.createDiv({ cls: 'saga-le-prose-label', text: 'To' });
				for (const block of diffProse(before, after)) {
					if (block.kind === 'same') {
						this.markdown(grid.createDiv({ cls: 'saga-le-prose-cell is-same' }), block.text, sourcePath);
						this.markdown(grid.createDiv({ cls: 'saga-le-prose-cell is-same' }), block.text, sourcePath);
					} else if (block.kind === 'changed') {
						const marked = markWordChanges(block.before, block.after);
						this.markdown(grid.createDiv({ cls: `saga-le-prose-cell is-removed${marked ? ' has-marks' : ''}` }), marked?.before ?? block.before, sourcePath);
						this.markdown(grid.createDiv({ cls: `saga-le-prose-cell is-added${marked ? ' has-marks' : ''}` }), marked?.after ?? block.after, sourcePath);
					} else if (block.kind === 'removed') {
						this.markdown(grid.createDiv({ cls: 'saga-le-prose-cell is-removed' }), block.before, sourcePath);
						grid.createDiv({ cls: 'saga-le-prose-cell is-gap' });
					} else {
						grid.createDiv({ cls: 'saga-le-prose-cell is-gap' });
						this.markdown(grid.createDiv({ cls: 'saga-le-prose-cell is-added' }), block.after, sourcePath);
					}
				}
			}

			/** One historical item across every state, in axis order, with its confirmed changes. */
			private itemDetail(aside: HTMLElement, note: LoreExplorerNote, set: StateSet, item: HistoryItem): void {
				this.profile(aside, note);
				const head = aside.createDiv({ cls: 'saga-le-section-heading' });
				this.button(head, 'Comparison', () => { this.focusItem = null; this.draw(); }, { icon: 'arrow-left', cls: 'saga-le-quiet-start', tip: 'Back to the state comparison' });
				head.createSpan({ cls: 'saga-le-panel-title', text: itemLabel(item, this.model?.scope) });
				const list = aside.createDiv({ cls: 'saga-le-item-history' });
				for (const state of set.order) {
					const value = set.records.get(state.state.id)!.items.find(entry => entry.itemId === item.id);
					const change = set.changes.get(state.state.id)?.find(entry => entry.itemId === item.id);
					const block = list.createDiv({ cls: `saga-le-item-state${change?.confirmed ? ' is-changed' : ''}` });
					const title = block.createDiv({ cls: 'saga-le-item-state-head' });
					const pick = title.createEl('button', { cls: 'saga-ps-link', text: this.stateLabel(set.entry, state.state.id), attr: { type: 'button' } });
					setTooltip(pick, 'Compare this state');
					pick.addEventListener('click', () => this.chooseState(state.state.id, 'to'));
					title.appendText(' · '); this.anchor(title, state.state);
					if (change?.confirmed) title.createSpan({ cls: 'saga-le-changed', text: 'Changed' });
					if (!value) { block.createDiv({ cls: 'saga-ps-muted', text: 'Not recorded' }); continue; }
					if (value.persistent) { this.certainty(block, 'persistent', value.reason); continue; }
					const markdown = item.kind === 'section' && value.value?.presence === 'present' && typeof value.value.value === 'string' ? value.value.value : '';
					if (markdown) this.markdown(block.createDiv({ cls: 'saga-le-section-prose' }), markdown, note.path);
					else this.historyValue(block.createDiv(), value.value, note.path);
				}
			}

			// ── Compare ───────────────────────────────────────────────────

			/**
			 * Chosen fields of one note in two columns, each at its own saved state: the state's saved values (its record,
			 * as By lore compares them), History's certainty at the state's own stop, and the relation between the columns
			 * from `loreStateComparison`. Sections are rendered in full on both sides, unchanged ones included.
			 */
			private drawCompare(parent: HTMLElement): void {
				const note = this.noteBar(parent);
				if (!note) return;
				const area = parent.createDiv({ cls: 'saga-le-preview saga-le-field-compare' });
				this.applyPreviewFont(area);
				this.profile(area, note);
				if (this.noHistory(area, note)) return;
				const entry = this.entry(note.path);
				if (entry?.status !== 'ready') { area.createDiv({ cls: 'saga-ps-note', text: entry?.status === 'error' ? entry.message : 'History was not read.' }); return; }
				const set = this.stateSet(entry);
				const fields = new Map<string, { label: string; kind: HistoryItem['kind']; items: HistoryItem[] }>();
				for (const item of set.items) {
					const key = loreFieldKey(item), field = fields.get(key) ?? { label: itemLabel(item, this.model?.scope), kind: item.kind, items: [] };
					field.items.push(item); fields.set(key, field);
				}
				this.fieldChooser(area, fields);
				if (!set.order.length) { area.createDiv({ cls: 'saga-ps-note', text: 'This note has no saved states yet.' }); return; }
				const pair = this.comparePair(set, { from: this.compareSides[0], to: this.compareSides[1] });
				const sides = [pair.from ?? pair.to!, pair.to!] as const;
				// The relation between the columns: a confirmed change needs the earlier column's stop to precede the later one's.
				const [a, b] = sides, ga = set.group.get(a), gb = set.group.get(b), reversed = ga !== undefined && gb !== undefined && gb < ga;
				const relation = new Map((reversed ? loreStateComparison(this.side(set, b), this.side(set, a), true)
					: loreStateComparison(this.side(set, a), this.side(set, b), this.ordered(set, a, b))).map(item => [item.itemId, item]));
				const grid = area.createDiv({ cls: 'saga-le-field-grid', attr: { role: 'group', 'aria-label': 'Compared states' } });
				sides.forEach((id, column) => {
					const state = set.order.find(candidate => candidate.state.id === id)!;
					const head = grid.createDiv({ cls: 'saga-le-field-state' });
					const pick = head.createEl('label', { cls: 'saga-le-compare-pick' });
					pick.createSpan({ cls: 'saga-ps-muted', text: 'State' });
					const select = this.stateSelect(pick, set, column ? 'Right state' : 'Left state', id);
					select.addEventListener('change', () => { const next = [...this.compareSides] as [string | null, string | null]; next[column] = select.value; this.compareSides = next; this.draw(); });
					this.button(head, '', () => this.openHistory(note.path, id), { icon: 'history', cls: 'saga-le-icon-button', tip: 'Open History at this state' });
					const where = head.createDiv({ cls: 'saga-le-field-where' });
					this.anchor(where, state.state);
					if (!set.group.has(id)) where.createDiv({ cls: 'saga-ps-muted', text: 'Not positioned on this axis: saved values, without a certainty reading.' });
				});
				if (!this.compareFields.length) {
					area.createDiv({ cls: 'saga-ps-note', text: fields.size ? 'Choose one or more properties or sections to compare.' : 'This note tracks no historical properties or sections yet.' });
					return;
				}
				for (const key of this.compareFields) {
					const field = fields.get(key), label = field?.label ?? this.fieldLabels.get(key) ?? key;
					for (const item of field?.items ?? [null]) {
						const readings = sides.map(id => item ? loreStateItemCertainty(this.side(set, id), item.id) : null);
						sides.forEach((id, column) => {
							const cell = grid.createDiv({ cls: 'saga-le-field-cell' });
							const head = cell.createDiv({ cls: 'saga-le-field-head' });
							head.createSpan({ cls: 'saga-le-field-label', text: label });
							if (!item) { this.certainty(head, 'untracked', 'This field is not tracked in this note’s History.'); return; }
							const value = set.records.get(id)!.items.find(entry => entry.itemId === item.id);
							const mark = column ? relation.get(item.id) : undefined;
							if (mark && !mark.persistent) {
								if (mark.confirmed) head.createSpan({ cls: 'saga-le-changed', text: 'Changed' });
								else head.createSpan({ cls: 'saga-ps-muted', text: mark.differs ? '· differs' : '· unchanged' });
							}
							// Confirmed stays plain unless the other column's reading of this field is less certain.
							const certainty = readings[column], other = readings[1 - column];
							if (certainty && (certainty.certainty !== 'confirmed' || other && other.certainty !== 'confirmed')) this.certainty(head, certainty.certainty, certainty.reason);
							if (!value) { cell.createDiv({ cls: 'saga-ps-muted', text: 'Not recorded in this state' }); return; }
							const markdown = item.kind === 'section' && value.value?.presence === 'present' && typeof value.value.value === 'string' ? value.value.value : '';
							if (markdown.trim()) this.markdown(cell.createDiv({ cls: 'saga-le-section-prose' }), markdown, note.path);
							else this.historyValue(cell.createDiv({ cls: 'saga-le-field-value' }), value.value, note.path);
						});
					}
				}
				area.createDiv({ cls: 'saga-ps-note', text: 'Each column shows its state’s saved values. Certainty is History’s reading at that state’s own position on this axis; a difference is a confirmed change only when the earlier state’s position precedes the later one’s.' });
			}

			/** Chosen fields as removable chips, then Saga's searchable dropdown over the note's other tracked fields. */
			private fieldChooser(parent: HTMLElement, fields: ReadonlyMap<string, { label: string; kind: HistoryItem['kind'] }>): void {
				const row = parent.createDiv({ cls: 'saga-le-field-chooser' });
				row.createSpan({ cls: 'saga-ps-muted', text: 'Fields to compare' });
				const box = row.createDiv({ cls: 'saga-le-field-box' });
				for (const key of this.compareFields) {
					const field = fields.get(key), label = field?.label ?? this.fieldLabels.get(key) ?? key;
					const chip = box.createSpan({ cls: `saga-le-field-chip${field ? '' : ' is-missing'}` });
					chip.createSpan({ text: label });
					if (!field) setTooltip(chip, 'Not tracked in this note’s History');
					this.button(chip, '', () => { this.compareFields = this.compareFields.filter(candidate => candidate !== key); this.draw(); },
						{ icon: 'x', cls: 'saga-le-icon-button', tip: `Remove ${label}` });
				}
				const input = box.createEl('input', { type: 'search', attr: { 'aria-label': 'Add a field to compare', placeholder: this.compareFields.length ? 'Add a field…' : 'Choose properties or sections…', autocomplete: 'off' } });
				const kindLabel = (kind: HistoryItem['kind']) => kind === 'section' ? 'Section' : 'Property';
				this.fieldPicker = bindSearchDropdown(box, input, 'lore-explorer-field', () => [...fields].filter(([key]) => !this.compareFields.includes(key))
					.map(([key, field]) => ({ key, title: field.label, path: `${kindLabel(field.kind)} · ${field.label}`, indicator: { icon: field.kind === 'section' ? 'heading' : 'list', label: kindLabel(field.kind) } })),
				candidate => {
					this.compareFields = [...this.compareFields, candidate.key]; this.fieldLabels.set(candidate.key, candidate.title); this.draw();
					this.content.querySelector('.saga-le-field-box')?.querySelector('input')?.focus({ preventScroll: true });
				});
			}
		}

		return plugin.registerBasesView(LORE_EXPLORER_VIEW, {
			name: 'Lore explorer',
			icon: 'library',
			factory: (controller, containerEl) => new LoreExplorerView(controller, containerEl),
		});
	}
	return false;
}

const sameList = <T>(a: readonly T[], b: readonly T[]) => a.length === b.length && a.every((item, i) => item === b[i]);
/** Whether two reads would draw the same: the source reuses unchanged note and History objects, so identity suffices. */
function sameModel(a: Model, b: Model): boolean {
	const scope = (model: Model) => JSON.stringify([model.scope.kind, model.scope.projectId, model.scope.seriesId, model.scope.members, model.scope.owner, model.scope.catalog?.loreTypes, [...model.scope.context.associated],
		[...model.scope.context.sceneProperties], [...model.registry].sort()]);
	if (!sameList(a.all, b.all) || !sameList(a.shown, b.shown) || scope(a) !== scope(b)) return false;
	if (a.chronology?.chronology !== b.chronology?.chronology || a.chronology?.error !== b.chronology?.error) return false;
	if (!a.entries !== !b.entries) return false;
	return !a.entries || a.entries.size === b.entries!.size && [...a.entries].every(([path, entry]) => b.entries!.get(path) === entry);
}

/** Capture numbering per prepared document (the History surface's "State n"), computed once per document. */
const stateEntries = new WeakMap<object, LoreStateEntry[]>();
function stateEntry(entry: ReadyEntry, stateId: string): LoreStateEntry | undefined {
	let entries = stateEntries.get(entry.document);
	if (!entries) { entries = loreStateEntries(entry.document); stateEntries.set(entry.document, entries); }
	return entries.find(state => state.state.id === stateId);
}
