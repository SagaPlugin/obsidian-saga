import { ItemView, Menu, Modal, Notice, Setting, setIcon, TFile, type ViewStateResult, type Workspace, type WorkspaceLeaf } from 'obsidian';
import type SagaPlugin from '../main';
import { actionButton, actionIconButton } from '../shared/action-button';
import { bindSearchDropdown, type SearchDropdownBinding } from '../shared/search-dropdown';
import { confirmAction } from '../shared/confirm-action';
import { configuredPathContains, effectiveLoreTypes, isProjectCoverExtension, orderedSeriesProjects } from '../core/projects';
import { LORE_ACTIVE_IMAGE_PROPERTY, LORE_IMAGES_PROPERTY } from '../lore/images/lore-images';
import { loreScopeClass, type LoreScopeClass } from '../lore/explorer/lore-explorer';
import { relationshipChain, relationshipPathKey, typeInUse, type LoreRelationship, type RelationshipChange, type RelationshipCollection, type RelationshipType } from '../lore/relationships/relationship-model';
import { projectRelationships, type RelationshipPoint, type RelationshipPointState, type RelationshipProjection } from '../lore/relationships/relationship-history';
import { anchorPhrase, anchorTitles, periodLabel, type AnchorTitle } from '../lore/relationships/relationship-history-ui';
import {
	LATEST, RelationshipChronology, changePlacement, changePoint, openRelationshipPointDialog, parseWorkspacePoint, pointEvent, pointStops, stopPoint, type WorkspacePoint
} from '../lore/relationships/relationship-point';
import type { RelationshipMapEntry, RelationshipSnapshot } from '../lore/relationships/relationship-storage';
import { mapName, newMap, type RelationshipMap, type RelationshipMapMode } from '../lore/relationships/relationship-map';
import { structuredLayout, structuredRole, type StructuredLayout, type StructuredMode } from '../lore/relationships/relationship-structure';
import { GRAPH_LIMITS, NODE_WIDTH, arrange, edgesAmong, explore, graphLinks, type ExploredNote, type GraphLink, type GraphPosition } from '../lore/relationships/relationship-graph';
import { RelationshipSurface, selectedKeys, selectionOf, type SurfaceEdge, type SurfaceNode, type SurfaceSelection } from '../lore/relationships/relationship-surface';
import { RELATIONSHIP_SCOPES, filterChanges, openRelationshipFilter, type RelationshipFilter } from '../lore/relationships/relationship-filter';
import {
	applicabilityCue, deleteRelationship, loreTitle, openRelationshipDialog, openRelationshipNote, relationshipIssue, reviewRelationshipRecovery,
	type RelationshipContext
} from '../lore/relationships/relationship-dialogs';

export const VIEW_TYPE_RELATIONSHIPS = 'saga-relationships';
/** Opens (or reveals) the one Relationships leaf, focused on a Lore note when one is given, and at a point in time when one
 * is given (Lore History's **Open in Relationships at this point**). */
export async function openRelationships(workspace: Workspace, focus?: string, point?: WorkspacePoint): Promise<void> {
	const existing = workspace.getLeavesOfType(VIEW_TYPE_RELATIONSHIPS)[0], leaf = existing ?? workspace.getLeaf('tab');
	if (!existing) await leaf.setViewState({ type: VIEW_TYPE_RELATIONSHIPS, active: true });
	await workspace.revealLeaf(leaf);
	if (!(leaf.view instanceof RelationshipsView)) return;
	if (focus) leaf.view.focusOn(focus);
	if (point) leaf.view.showAt(point);
}

/** What the view shows: an exploration around a centre note, or a named map's membership. */
interface ViewSource {
	notes: Map<string, ExploredNote>;
	beyond: Map<string, number>;
	omitted: number;
	/** Relationships hidden in the open map. */
	hiddenRelationships: ReadonlySet<string>;
	filter: RelationshipFilter;
	map: RelationshipMap | null;
}

/** A small name dialog: the native modal with one field and labelled Cancel / save. */
function askName(plugin: SagaPlugin, title: string, initial: string, save: string): Promise<string | null> {
	return new Promise(resolve => {
		const modal = new Modal(plugin.app);
		let value = initial, done = false;
		const finish = (result: string | null) => { if (done) return; done = true; resolve(result); modal.close(); };
		modal.titleEl.setText(title); modal.modalEl.addClass('saga-knowledge-form', 'saga-relationship-form');
		new Setting(modal.contentEl).setName('Name').addText(text => {
			text.setValue(initial).onChange(next => { value = next; });
			text.inputEl.addEventListener('keydown', event => { if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); if (mapName(value)) finish(mapName(value)); } });
			window.setTimeout(() => text.inputEl.select(), 0);
		});
		new Setting(modal.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => finish(null)))
			.addButton(button => button.setCta().setButtonText(save).onClick(() => { if (mapName(value)) finish(mapName(value)); }));
		modal.onClose = () => { modal.contentEl.empty(); finish(null); };
		modal.open();
	});
}

/**
 * The Relationships workspace (docs/lore-relationships.md). It shows either an **exploration** derived from a centre note —
 * every note within the chosen layers, through the connections and to the notes the filter allows — or a **named map**:
 * a saved presentation whose membership is an explicit list of notes, with its own filter, hidden relationships and one
 * saved arrangement per mode. Relationships among shown notes appear by themselves in both. Explorations are transient;
 * a map saves only itself (positions when a move ends), never the relationship facts. It reads the cached snapshot and
 * the map list through the storage subscriptions. A hidden leaf marks itself dirty and redraws once when shown.
 */
export class RelationshipsView extends ItemView {
	private surface?: RelationshipSurface;
	private snapshot: RelationshipSnapshot | null = null;
	private project = '';
	private focusPath: string | null = null;
	private history: string[] = [];
	private layers = 1;
	private filter: RelationshipFilter = { types: null, loreTypes: null, scopes: null };
	/** Notes hidden for the session, by key, with their paths so the filter can name them. */
	private hidden = new Map<string, string>();
	private included = new Map<string, string>();
	private positions = new Map<string, GraphPosition>();
	/** Notes the author placed (moved or dropped); automatic placement keeps them where they are until Arrange. */
	private placed = new Set<string>();
	private rearrange = true;
	private fitNext = false;
	private labels = true;
	/** Network, Family tree and Hierarchy draw the view; List is their keyboard and assistive-technology equivalent. */
	private mode: RelationshipMapMode | 'list' = 'network';
	/** An exploration's horizontal places the author chose in Family tree and Hierarchy (rows come from the data). */
	private structuredSaved: Record<StructuredMode, Map<string, { x: number }>> = { family: new Map(), hierarchy: new Map() };
	/** The last structured layout drawn, for keeping a dragged card on its row. */
	private structured: StructuredLayout | null = null;
	private listScope: 'view' | 'all' = 'view';
	private listQuery = '';
	private selection: SurfaceSelection = null;
	private source: ViewSource | null = null;
	private links: { collection: RelationshipCollection; links: Map<string, GraphLink[]> } | null = null;
	/** The owner's maps, and the open one (null: the exploration). */
	private maps: RelationshipMapEntry[] = [];
	private mapId: string | null = null;
	/** Positions moved in the open map, per mode, whose save is still on its way. */
	private mapMoves = new Map<string, GraphPosition>();
	private structuredMoves: Record<StructuredMode, Map<string, GraphPosition>> = { family: new Map(), hierarchy: new Map() };
	private mapWrite: Promise<void> = Promise.resolve();
	private mapMessage = '';
	/** A map was just opened: its saved presentation applies as soon as its document is read, whichever way it opened. */
	private applyMapMode = false;
	private dirty = true;
	private frame: number | undefined;
	private generation = 0;
	private closed = false;
	private removals: (() => void)[] = [];
	private search?: SearchDropdownBinding;
	private inspectorBindings: SearchDropdownBinding[] = [];
	private closeFilter?: (focus: boolean) => void;
	/** The point in time shown (Latest by default), the chronology acquired for it, and its toolbar controls. */
	private point: WorkspacePoint = LATEST;
	private chronology!: RelationshipChronology;
	private closePoint?: (focus: boolean) => void;
	private chronologyTimer: number | undefined;
	/** Former relationships: hidden, or shown muted (session state, Filter relationships). */
	private former = false;
	private projected: { key: readonly unknown[]; value: RelationshipProjection<RelationshipCollection> } | null = null;
	private pointButton!: HTMLButtonElement;
	private pointPrevious!: HTMLButtonElement;
	private pointNext!: HTMLButtonElement;
	private caption!: HTMLElement;
	/** The caption's project and Series; the open map's name follows it. */
	private captionBase = '';
	private back!: HTMLButtonElement;
	private mapButton!: HTMLButtonElement;
	private searchInput!: HTMLInputElement;
	private layerInput!: HTMLInputElement;
	private layerValue!: HTMLElement;
	private filterButton!: HTMLButtonElement;
	private labelsButton!: HTMLButtonElement;
	private zoomLabel!: HTMLElement;
	private status!: HTMLElement;
	private inspector!: HTMLElement;
	private message!: HTMLElement;
	private stageHost!: HTMLElement;
	private listHost!: HTMLElement;
	private modeButtons = new Map<RelationshipMapMode | 'list', HTMLButtonElement>();
	private networkOnly: HTMLButtonElement[] = [];
	private graphical(): RelationshipMapMode | null { return this.mode === 'list' ? null : this.mode; }
	private structuredMode(): StructuredMode | null { return this.mode === 'family' || this.mode === 'hierarchy' ? this.mode : null; }
	constructor(leaf: WorkspaceLeaf, private plugin: SagaPlugin) { super(leaf); }
	getViewType() { return VIEW_TYPE_RELATIONSHIPS; }
	getDisplayText() { return 'Relationships'; }
	getIcon() { return 'waypoints'; }
	/** The centre note, the layer count, the open map and the point in time are kept with the leaf; an exploration itself is transient. */
	getState(): Record<string, unknown> {
		const point = this.point.kind === 'at' ? { point: { mode: this.point.mode, cursor: this.point.cursor, label: this.point.label } } : {};
		return { ...super.getState(), ...this.focusPath ? { focus: this.focusPath } : {}, layers: this.layers, ...this.mapId ? { map: this.mapId } : {}, ...point };
	}
	async setState(state: unknown, result: ViewStateResult): Promise<void> {
		const saved = state && typeof state === 'object' ? state as { focus?: unknown; layers?: unknown; map?: unknown; point?: unknown } : {};
		if (typeof saved.layers === 'number' && Number.isInteger(saved.layers)) this.setLayers(saved.layers, false);
		if (saved.point !== undefined && this.point.kind === 'latest') { this.point = parseWorkspacePoint(saved.point); this.refresh(); }
		if (typeof saved.focus === 'string' && !this.focusPath) this.focusOn(saved.focus);
		if (typeof saved.map === 'string' && !this.mapId) { this.mapId = saved.map; this.applyMapMode = true; this.refresh(); }
		await super.setState(state, result);
	}
	/** Makes a note the centre of a new exploration (leaving an open map). `push` lets **Back** return; `back` is Back. */
	focusOn(path: string, mode: 'reset' | 'push' | 'back' = 'reset') {
		if (mode === 'push' && this.focusPath && relationshipPathKey(this.focusPath) !== relationshipPathKey(path) && !this.mapId) this.history.push(this.focusPath);
		if (mode === 'reset') this.history = [];
		this.mapId = null; this.clearMoves(); this.mapMessage = '';
		this.structuredSaved = { family: new Map(), hierarchy: new Map() };
		this.focusPath = path; this.included.clear(); this.hidden.delete(relationshipPathKey(path));
		this.positions.clear(); this.placed.clear(); this.rearrange = true; this.fitNext = true;
		this.selection = { kind: 'node', key: relationshipPathKey(path) };
		this.app.workspace.requestSaveLayout();
		this.refresh();
	}
	/** Shows the relationships at a point in time (Latest needs no chronology). Moving the point recomputes the projection
	 * only: no read, no reacquisition and no re-arrangement of notes the author placed. */
	showAt(point: WorkspacePoint) {
		this.point = point; this.projected = null;
		this.app.workspace.requestSaveLayout();
		// A dragged slider sends many points: draw once per frame, with the latest.
		if (this.pointFrame !== undefined) return;
		const view = this.contentEl.ownerDocument.defaultView ?? window;
		this.pointFrame = view.requestAnimationFrame(() => { this.pointFrame = undefined; this.draw(); });
	}
	private pointFrame: number | undefined;
	private clearMoves() { this.mapMoves.clear(); this.structuredMoves.family.clear(); this.structuredMoves.hierarchy.clear(); }
	private openMap(mapId: string | null) {
		this.mapId = mapId; this.clearMoves(); this.mapMessage = ''; this.selection = null; this.fitNext = true; this.rearrange = !mapId;
		this.applyMapMode = !!mapId;
		this.app.workspace.requestSaveLayout();
		this.draw();
	}
	async onOpen(): Promise<void> {
		this.closed = false;
		const root = this.contentEl; root.empty(); root.addClass('saga-relationships-view');
		const header = root.createDiv('saga-relationships-header');
		header.createEl('h2', { text: 'Relationships' });
		this.caption = header.createDiv('saga-relationships-caption');
		// One toolbar row; transient lists and choices open as menus and dialogs, never panels above the surface.
		const toolbar = root.createDiv({ cls: 'saga-relationships-toolbar', attr: { role: 'toolbar', 'aria-label': 'Relationships' } });
		const modes = toolbar.createDiv({ cls: 'saga-et-mode saga-relationships-modes', attr: { role: 'group', 'aria-label': 'Presentation' } });
		for (const [mode, label] of [['network', 'Network'], ['family', 'Family tree'], ['hierarchy', 'Hierarchy'], ['list', 'List']] as const) {
			const button = modes.createEl('button', { cls: 'saga-et-mode-button', text: label, attr: { type: 'button' } });
			button.addEventListener('click', () => this.setMode(mode));
			this.modeButtons.set(mode, button);
		}
		// Map and Filter are icon-only so the toolbar keeps one row with the zoom group. The open map is named in the caption
		// (opening a tool is not a state); an applied filter keeps the accent outline, its count in the name and tooltip.
		this.mapButton = this.toolButton(toolbar, 'map', 'Map: Exploration', () => this.mapMenu());
		this.mapButton.setAttribute('aria-haspopup', 'menu');
		this.back = this.toolButton(toolbar, 'arrow-left', 'Back', () => { const previous = this.history.pop(); if (previous) this.focusOn(previous, 'back'); }, false);
		const find = toolbar.createDiv('saga-relationships-find');
		this.searchInput = find.createEl('input', { type: 'search', attr: { placeholder: 'Find or centre a Lore note', 'aria-label': 'Find or centre a Lore note', autocomplete: 'off' } });
		this.search = bindSearchDropdown(find, this.searchInput, 'relationships-focus', () => this.candidates(), candidate => { this.searchInput.value = ''; this.searchInput.blur(); this.find(candidate.path); }, undefined, false, false);
		const layers = toolbar.createDiv({ cls: 'saga-relationships-layers', attr: { title: 'How many relationship steps from the centre note to show' } });
		layers.createSpan({ cls: 'saga-relationships-layers-label', text: 'Layers' });
		this.layerInput = layers.createEl('input', { type: 'range', attr: { min: '1', max: String(GRAPH_LIMITS.layers), step: '1', 'aria-label': 'Relationship layers' } });
		this.layerValue = layers.createSpan({ cls: 'saga-relationships-layers-value', attr: { 'aria-hidden': 'true' } });
		this.layerInput.addEventListener('input', () => this.setLayers(Number(this.layerInput.value), true));
		this.filterButton = this.toolButton(toolbar, 'filter', 'Filter relationships', () => this.toggleFilter());
		this.filterButton.setAttribute('aria-haspopup', 'dialog'); this.filterButton.setAttribute('aria-expanded', 'false');
		// The point in time: one button naming it, and quiet Previous/Next that stay in place (disabled at Latest).
		const pointGroup = toolbar.createDiv('saga-relationships-point');
		this.pointPrevious = this.toolButton(pointGroup, 'chevron-left', 'Previous point', () => this.stepPoint(-1));
		this.pointButton = this.toolButton(pointGroup, 'clock', 'Latest', () => this.togglePoint(), true);
		this.pointButton.setAttribute('aria-haspopup', 'dialog'); this.pointButton.setAttribute('aria-expanded', 'false');
		this.pointNext = this.toolButton(pointGroup, 'chevron-right', 'Next point', () => this.stepPoint(1));
		// Arrange and Labels are icon-only to keep the toolbar to one row; their names stay as tooltip and accessible name.
		const arrangeButton = this.toolButton(toolbar, 'layout-dashboard', 'Arrange', () => this.arrangeAll());
		arrangeButton.setAttribute('title', 'Arrange: lay the notes out again automatically; your arrangement is replaced');
		this.labelsButton = this.toolButton(toolbar, 'tag', 'Labels', () => { this.labels = !this.labels; this.syncToolbar(); });
		this.labelsButton.setAttribute('title', 'Labels: show connection labels');
		const zoom = toolbar.createDiv('saga-maps-zoom');
		const zoomOut = this.toolButton(zoom, 'minus', 'Zoom out', () => this.surface?.zoom(1 / 1.25));
		this.zoomLabel = zoom.createSpan({ cls: 'saga-maps-zoom-label', attr: { 'aria-live': 'polite' } });
		const zoomIn = this.toolButton(zoom, 'plus', 'Zoom in', () => this.surface?.zoom(1.25));
		const fit = this.toolButton(zoom, 'maximize', 'Fit', () => this.surface?.fit(), true);
		// The surface's own controls stay in place in List, disabled, so switching never moves the toolbar.
		this.networkOnly = [arrangeButton, this.labelsButton, zoomOut, zoomIn, fit];
		const workspace = root.createDiv('saga-relationships-workspace');
		const stage = this.stageHost = workspace.createDiv('saga-relationships-stage-host');
		this.listHost = workspace.createDiv({ cls: 'saga-relationships-list-host', attr: { role: 'region', 'aria-label': 'Relationships list' } });
		this.surface = new RelationshipSurface(root.ownerDocument, {
			select: selection => { this.selection = selection; this.draw(); },
			focus: key => {
				// In an exploration a double-click re-centres; in a map it only selects, since membership is explicit.
				const note = this.source?.notes.get(key);
				if (this.mapId) { this.selection = { kind: 'node', key }; this.draw(); }
				else if (note && key !== this.focusKey()) this.focusOn(note.path, 'push');
			},
			moved: positions => this.moved(positions),
			// Family tree and Hierarchy keep a dragged card on its row: only its order and spacing change (owner decision O3).
			constrain: (key, x, y) => { const row = this.structuredMode() && this.structured?.positions.get(key); return row ? { x, y: row.y } : { x, y }; },
			connect: (from, to, at) => this.connect(from, to, at),
			dropped: (text, at) => this.dropped(text, at),
			zoomed: percent => this.zoomLabel.setText(percent + '%'),
		});
		stage.append(this.surface.element);
		// Status keeps a fixed footprint over the surface's corner, so nothing moves when it changes.
		this.status = stage.createDiv({ cls: 'saga-relationships-status', attr: { role: 'status', 'aria-live': 'polite' } });
		this.message = stage.createDiv('saga-relationships-message');
		this.inspector = workspace.createEl('aside', { cls: 'saga-relationships-inspector', attr: { 'aria-label': 'Selection' } });
		this.removals.push(
			this.plugin.relationships.subscribe(() => this.refresh()),
			this.plugin.relationships.subscribeMaps(() => this.refresh()),
			this.plugin.subscribeProjectSettings(() => this.refresh()),
			this.plugin.loreIndex.subscribe(paths => { if (!paths || paths.some(path => this.source?.notes.has(relationshipPathKey(path)))) this.refresh(); }),
		);
		this.registerEvent(this.app.vault.on('rename', (file, oldPath) => { this.renamed(oldPath, file.path); this.chronologyTouched(oldPath); this.chronologyTouched(file.path); }));
		// The chronology is acquired only for a point; its sources and the display calendar invalidate it.
		this.chronology = new RelationshipChronology(this.plugin);
		this.registerEvent(this.app.vault.on('create', file => this.chronologyTouched(file.path)));
		this.registerEvent(this.app.vault.on('modify', file => this.chronologyTouched(file.path)));
		this.registerEvent(this.app.vault.on('delete', file => this.chronologyTouched(file.path)));
		this.registerEvent(this.app.metadataCache.on('changed', file => this.chronologyTouched(file.path)));
		this.removals.push(this.plugin.timelineCalendarChoices.subscribeOwner(() => this.snapshot?.owner ?? null, () => this.chronologyChanged()));
		const visibility = () => { if (this.dirty && this.contentEl.isShown()) this.refresh(); };
		this.registerEvent(this.app.workspace.on('layout-change', visibility));
		this.registerEvent(this.app.workspace.on('active-leaf-change', visibility));
		this.syncToolbar();
		this.refresh();
	}
	async onClose(): Promise<void> {
		this.closed = true; this.generation++;
		if (this.frame !== undefined) (this.contentEl.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.frame);
		this.frame = undefined;
		this.closeFilter?.(false); this.closePoint?.(false);
		if (this.pointFrame !== undefined) (this.contentEl.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.pointFrame);
		this.pointFrame = undefined;
		if (this.chronologyTimer !== undefined) window.clearTimeout(this.chronologyTimer);
		this.chronologyTimer = undefined; this.chronology?.reset(); this.projected = null; this.titles = null;
		this.removals.splice(0).forEach(remove => remove());
		this.search?.dispose(); this.search = undefined;
		this.inspectorBindings.splice(0).forEach(binding => binding.dispose());
		this.surface?.dispose(); this.surface = undefined;
		this.snapshot = null; this.source = null; this.links = null; this.maps = []; this.positions.clear(); this.clearMoves(); this.structured = null; this.contentEl.empty();
	}
	private toolButton(parent: HTMLElement, icon: string, label: string, run: () => void, text = false) {
		const button = parent.createEl('button', { cls: 'saga-maps-button saga-relationships-tool' + (text ? '' : ' saga-maps-icon-button'), attr: { type: 'button', title: label, 'aria-label': label } });
		setIcon(button.createSpan('saga-maps-icon'), icon);
		if (text) button.createSpan({ cls: 'saga-relationships-tool-text', text: label });
		button.addEventListener('click', run);
		return button;
	}
	private setLayers(value: number, redraw: boolean) {
		const layers = Math.max(1, Math.min(GRAPH_LIMITS.layers, Math.round(value)));
		if (layers === this.layers && !redraw) return;
		const changed = layers !== this.layers;
		this.layers = layers;
		if (this.layerInput) this.syncToolbar();
		if (changed && redraw) { this.rearrange = true; this.fitNext = true; this.app.workspace.requestSaveLayout(); this.draw(); }
	}
	private defaults(): RelationshipFilter {
		// Series members start with the notes that apply to this book, as Lore explorer does. A standalone project's notes
		// are usually unclassified, so there the default shows them all (owner decision, 2026-12-07).
		const project = this.plugin.getActiveProject();
		return { types: null, loreTypes: null, scopes: project?.seriesId ? ['applies'] : null };
	}
	private openEntry(): RelationshipMapEntry | null { return this.mapId ? this.maps.find(entry => entry.mapId === this.mapId) ?? null : null; }
	private openMapDocument(): RelationshipMap | null { return this.openEntry()?.map ?? null; }
	private activeFilter(): RelationshipFilter {
		const map = this.openMapDocument();
		return map ? { types: map.filter.types, loreTypes: map.filter.loreTypes, scopes: map.filter.scopes as LoreScopeClass[] | null, books: map.filter.books, former: this.former }
			: { ...this.filter, former: this.former };
	}
	private syncToolbar() {
		const map = this.openMapDocument(), back = this.history.at(-1);
		this.contentEl.toggleClass('is-structured', !!this.structuredMode());
		this.back.disabled = !back || !!this.mapId;
		const backLabel = back ? 'Back to ' + this.title(back) : 'Back';
		this.back.setAttribute('aria-label', backLabel); this.back.setAttribute('title', backLabel);
		const mapLabel = map?.name ?? (this.mapId ? 'Map needs repair' : 'Exploration');
		this.mapButton.setAttribute('aria-label', 'Map: ' + mapLabel); this.mapButton.setAttribute('title', `Map: ${mapLabel}. Choose, save or manage relationship maps`);
		this.caption.setText([this.captionBase, this.mapId ? 'Map: ' + mapLabel : ''].filter(Boolean).join(' · '));
		this.layerInput.value = String(this.layers); this.layerInput.disabled = !!this.mapId;
		this.layerValue.setText(String(this.layers));
		this.layerInput.setAttribute('aria-valuetext', this.layers === 1 ? 'Direct relationships only' : `${this.layers} relationship steps from the centre`);
		this.searchInput.placeholder = this.mapId ? 'Find or add a Lore note' : 'Find or centre a Lore note';
		this.searchInput.setAttribute('aria-label', this.searchInput.placeholder);
		const changes = filterChanges(this.activeFilter(), this.defaults());
		const filterLabel = changes ? `Filter relationships · ${changes} changed` : 'Filter relationships';
		this.filterButton.setAttribute('aria-label', filterLabel); this.filterButton.setAttribute('title', filterLabel);
		this.filterButton.toggleClass('has-filter', !!changes);
		const point = this.point, { stops, index } = pointStops(this.chronology?.value ?? null, point);
		const pointLabel = point.kind === 'at' ? 'At: ' + point.label : 'Latest';
		this.pointButton.querySelector('.saga-relationships-tool-text')?.setText(pointLabel);
		this.pointButton.setAttribute('aria-label', 'Point in time: ' + (point.kind === 'at' ? point.label : 'Latest'));
		this.pointButton.setAttribute('title', point.kind === 'at' ? `At ${point.label}. Choose another point in time` : 'Choose a point in time');
		this.pointButton.toggleClass('has-filter', point.kind === 'at');
		this.pointPrevious.disabled = point.kind === 'latest' || index <= 0;
		this.pointNext.disabled = point.kind === 'latest' || index < 0 && !stops.length || index >= stops.length - 1;
		// Labels is a true toggle: its pressed state is the state shown.
		this.labelsButton.setAttribute('aria-pressed', String(this.labels)); this.labelsButton.toggleClass('is-active', this.labels);
		this.surface?.setLabels(this.labels);
		for (const [mode, button] of this.modeButtons) { button.toggleClass('is-active', mode === this.mode); button.setAttribute('aria-pressed', String(mode === this.mode)); }
		for (const button of this.networkOnly) button.disabled = this.mode === 'list';
		// Network, Family tree and Hierarchy all draw on the surface; only List replaces it.
		this.stageHost.hidden = this.mode === 'list'; this.listHost.hidden = this.mode !== 'list';
	}
	/** Event-driven and coalesced to a frame; a hidden leaf only marks itself dirty. */
	private refresh() {
		if (this.closed) return;
		this.dirty = true;
		if (this.frame !== undefined || !this.contentEl.isShown()) return;
		const view = this.contentEl.ownerDocument.defaultView ?? window;
		this.frame = view.requestAnimationFrame(() => { this.frame = undefined; void this.read(); });
	}
	private async read() {
		if (this.closed) return;
		this.dirty = false;
		const project = this.plugin.getActiveProject(), generation = ++this.generation;
		if (project?.id !== this.project) {
			const first = !this.project;
			this.project = project?.id ?? ''; this.snapshot = null; this.filter = this.defaults(); this.hidden.clear(); this.included.clear(); this.maps = [];
			this.point = LATEST; this.former = false; this.projected = null; this.chronology.reset(); this.closePoint?.(false);
			if (!first) { this.focusPath = null; this.history = []; this.positions.clear(); this.placed.clear(); this.selection = null; this.mapId = null; this.clearMoves();
				this.structuredSaved = { family: new Map(), hierarchy: new Map() }; }
		}
		this.captionBase = project ? [project.name, this.plugin.settings.series.find(s => s.id === project.seriesId)?.name].filter(Boolean).join(' · ') : '';
		this.caption.setText(this.captionBase);
		if (!project) { this.show('Choose an active project to explore its relationships.'); this.draw(); return; }
		try {
			const snapshot = await this.plugin.relationships.snapshot(project.id);
			const maps = await this.plugin.relationships.maps(snapshot);
			if (this.closed || generation !== this.generation) return;
			this.snapshot = snapshot; this.maps = maps; this.show('');
			if (this.mapId && !maps.some(entry => entry.mapId === this.mapId)) {
				// A map saved with the leaf belongs to another owner, or was deleted.
				this.mapMessage = 'That relationship map is not among this project’s maps. Make its project active to open it.';
				this.mapId = null; this.rearrange = true;
			}
		} catch (error) {
			if (this.closed || generation !== this.generation) return;
			this.snapshot = null; this.show(relationshipIssue(error), !!this.plugin.settings.relationshipPending?.length);
		}
		this.draw();
	}
	/** The full collection, for lookups by ID (the inspector, a map's hidden relationships): former relationships included. */
	private full(): RelationshipCollection | null {
		return this.snapshot ? this.plugin.relationships.catalogue(this.snapshot) : null;
	}
	/** The relationships to draw: the collection at the point (Latest by default, so former relationships are hidden unless
	 * shown muted), or before first use the (relationship-free) starter catalogue. Projected once per collection, point,
	 * chronology and former choice; Latest needs no chronology. */
	private collection(): RelationshipCollection | null { return this.projection()?.collection ?? null; }
	private relationshipPoint(): RelationshipPoint {
		const chronology = this.chronology.value;
		return this.point.kind === 'at' && chronology ? { kind: 'at', mode: this.point.mode, cursor: this.point.cursor, chronology } : { kind: 'latest' };
	}
	private projection(): RelationshipProjection<RelationshipCollection> | null {
		const full = this.full();
		if (!full) return null;
		const point = this.relationshipPoint();
		const key = [full, point.kind === 'at' ? point.chronology : null, point.kind === 'at' ? JSON.stringify([point.mode, point.cursor]) : 'latest', this.former];
		if (this.projected && key.every((part, i) => part === this.projected!.key[i])) return this.projected.value;
		const value = projectRelationships(full, point, this.former);
		this.projected = { key, value };
		return value;
	}
	/** A chronology source or the display calendar changed: the next point read reacquires, once the burst settles. */
	private chronologyTouched(path: string) {
		const owner = this.snapshot?.owner;
		if (owner && this.chronology && this.chronology.concerns(owner, path)) this.chronologyChanged();
	}
	private chronologyChanged() {
		this.chronology.invalidate();
		if (this.point.kind === 'latest') return;
		if (this.chronologyTimer !== undefined) window.clearTimeout(this.chronologyTimer);
		this.chronologyTimer = window.setTimeout(() => { this.chronologyTimer = undefined; this.refresh(); }, 400);
	}
	/** Acquires the chronology for a point when it is missing or stale; Latest keeps drawing meanwhile and after a refusal. */
	private ensureChronology() {
		const snapshot = this.snapshot, chronology = this.chronology;
		if (this.point.kind === 'latest' || !snapshot || chronology.value && !chronology.stale || chronology.error) return;
		const revision = chronology.revision;
		void chronology.acquire(snapshot.owner).catch(() => {}).finally(() => { if (!this.closed && revision === chronology.revision) this.draw(); });
	}
	private togglePoint() {
		if (this.closePoint) { this.closePoint(true); return; }
		const snapshot = this.snapshot;
		if (!snapshot) return;
		const close = (focus: boolean) => {
			dispose(); this.closePoint = undefined; this.pointButton.setAttribute('aria-expanded', 'false');
			if (focus) this.pointButton.focus();
		};
		const dispose = openRelationshipPointDialog({ plugin: this.plugin, anchor: this.pointButton, host: this.contentEl, owner: snapshot.owner, chronology: this.chronology,
			point: () => this.point, choose: point => this.showAt(point), close });
		this.closePoint = close;
		this.pointButton.setAttribute('aria-expanded', 'true');
	}
	private stepPoint(by: number) {
		const point = this.point, { stops, index } = pointStops(this.chronology.value, point);
		if (point.kind === 'latest') return;
		const next = stops[index < 0 ? (by > 0 ? 0 : -1) : index + by];
		if (next) this.showAt(stopPoint(point.mode, next));
	}
	private graph(collection: RelationshipCollection) {
		if (this.links?.collection !== collection) this.links = { collection, links: graphLinks(collection) };
		return this.links.links;
	}
	private show(text: string, recovery = false) {
		this.message.empty();
		if (!text) return;
		this.message.createDiv({ text });
		if (recovery) actionButton(this.message, { text: 'Review interrupted operation', icon: 'wrench' }).addEventListener('click', () => reviewRelationshipRecovery(this.plugin));
	}
	private note(text: string) { this.status.setText(text); }
	private title(path: string) { return loreTitle(this.plugin, path); }
	private focusKey() { return this.focusPath ? relationshipPathKey(this.focusPath) : ''; }
	private resolved(path: string) { return this.plugin.loreIndex.get(path)?.path === path && this.app.vault.getAbstractFileByPath(path) instanceof TFile; }
	private context(path: string): RelationshipContext | null {
		const snapshot = this.snapshot, project = this.project;
		return snapshot ? { plugin: this.plugin, snapshot, path, current: () => !this.closed && this.plugin.settings.activeProjectId === project } : null;
	}
	private follows(filter: RelationshipFilter) { const types = filter.types && new Set(filter.types); return (type: RelationshipType) => !types || types.has(type.id); }
	/** Whether a note passes the Lore type, applicability and book filters. A note that is not found is always shown, for repair. */
	private shows(filter: RelationshipFilter) {
		const loreTypes = filter.loreTypes && new Set(filter.loreTypes.map(type => type.toLocaleLowerCase())), scopes = filter.scopes && new Set(filter.scopes);
		const books = filter.books ?? null;
		return (path: string) => {
			const candidate = this.plugin.loreIndex.get(path);
			if (!candidate) return true;
			const applicability = candidate.applicability;
			// A book applies as Lore explorer's `loreAppliesToBook`: Series-wide notes apply to every book; unclassified to none.
			const inBook = !books || applicability.kind === 'series-wide' || books.some(book => applicability.validIds.includes(book));
			return (!loreTypes || loreTypes.has((candidate.loreType ?? '').toLocaleLowerCase())) && (!scopes || scopes.has(loreScopeClass(applicability))) && inBook;
		};
	}
	/** The exploration, or the open map's members that pass its filter, and what each leaves out. In Family tree and
	 * Hierarchy only relationships of those roles are followed and drawn. */
	private derive(collection: RelationshipCollection, filter = this.activeFilter()): ViewSource | null {
		const map = this.openMapDocument(), shows = this.shows(filter), structured = this.structuredMode(), byFilter = this.follows(filter);
		const follows = (type: RelationshipType) => byFilter(type) && (!structured || !!structuredRole(structured, type.role));
		if (map) {
			const notes = new Map<string, ExploredNote>(), links = this.graph(collection), hiddenRelationships = new Set(map.hiddenRelationships);
			for (const note of map.notes) if (note.needsRepair || shows(note.path)) notes.set(relationshipPathKey(note.path), { path: note.path, layer: null });
			const beyond = new Map<string, number>();
			for (const key of notes.keys()) {
				const count = (links.get(key) ?? []).filter(link => follows(link.type) && !notes.has(link.otherKey)).length;
				if (count) beyond.set(key, count);
			}
			return { notes, beyond, omitted: 0, hiddenRelationships, filter, map };
		}
		if (!this.focusPath) return null;
		const exploration = explore(collection, this.focusPath, { layers: this.layers, follows, shows, hidden: this.hidden, included: this.included, title: path => this.title(path) }, this.graph(collection));
		return { ...exploration, hiddenRelationships: new Set(), filter, map: null };
	}
	/** The relationship types drawn: the filter's, and in Family tree and Hierarchy only those of the mode's roles. */
	private drawnTypes(filter: RelationshipFilter) {
		const byFilter = this.follows(filter), structured = this.structuredMode();
		return (type: RelationshipType) => byFilter(type) && (!structured || !!structuredRole(structured, type.role));
	}
	private setMode(mode: RelationshipMapMode | 'list') {
		if (this.mode === mode) return;
		this.mode = mode; this.fitNext = true;
		const map = this.openMapDocument();
		// A map remembers the graphical presentation it was last shown in; positions are kept per mode.
		if (map && mode !== 'list' && map.mode !== mode) this.editMap(next => { next.mode = mode; });
		this.draw();
	}
	/** Whether a shown note is missing: not found, or a map entry marked for repair. */
	private missing(key: string, path: string) {
		return !this.resolved(path) || !!this.openMapDocument()?.notes.find(note => relationshipPathKey(note.path) === key)?.needsRepair;
	}
	private draw() {
		if (this.closed || !this.surface) return;
		// A map opens in the presentation it was saved in (List stays List), once its document is available.
		const opened = this.applyMapMode ? this.openMapDocument() : null;
		if (opened) { this.applyMapMode = false; if (this.mode !== 'list') this.mode = opened.mode; }
		if (!this.mapId) this.applyMapMode = false;
		this.syncToolbar();
		this.ensureChronology();
		const collection = this.collection(), source = collection ? this.derive(collection) : null;
		this.source = source;
		if (this.mapId && !this.openMapDocument() && this.openEntry()) this.show('This map needs repair: ' + (this.openEntry()?.error ?? 'it cannot be read') + '. Fix or delete its file.');
		if (!collection || !source) {
			this.surface.draw([], [], null);
			this.note([this.mapMessage || (collection ? 'Centre on a Lore note with the search above, open a map, or open this view from a note’s Lore details.' : ''), this.pointNote([])].filter(Boolean).join(' '));
			this.drawInspector(); return;
		}
		const keys = source.notes, edges = edgesAmong(collection, keys, this.drawnTypes(source.filter)).filter(edge => !source.hiddenRelationships.has(edge.relationship.id));
		const structured = this.structuredMode();
		this.structured = structured ? this.structuredPositions(structured, source, edges) : null;
		const positions = this.structured?.positions ?? (source.map ? this.mapPositions(source.map, keys, edges) : this.explorationPositions(keys, edges));
		const nodes: SurfaceNode[] = [...keys].map(([key, note]) => {
			const candidate = this.plugin.loreIndex.get(note.path), cue = applicabilityCue(this.plugin, note.path), position = positions.get(key)!;
			const image = this.image(note.path);
			return { key, path: note.path, title: this.title(note.path), type: candidate?.loreType ?? '', x: position.x, y: position.y,
				missing: this.missing(key, note.path), focus: !source.map && key === this.focusKey(), more: source.beyond.get(key), ...cue ? { cue } : {}, ...image ? { image } : {} };
		});
		const drawn: SurfaceEdge[] = edges.map(edge => {
			const a = this.title(edge.relationship.source.path), b = this.title(edge.relationship.target.path);
			const cue = this.edgeCue(edge.relationship.id);
			return { id: edge.relationship.id, source: edge.source, target: edge.target, label: edge.type.label, directional: edge.type.directionality === 'directional',
				...edge.type.color ? { color: edge.type.color } : {}, offset: edge.offset, ...edge.relationship.description ? { description: edge.relationship.description } : {},
				reading: edge.type.directionality === 'mutual' ? `${a} and ${b}: ${edge.type.label}` : `${a} ${edge.type.label} ${b}`, ...cue };
		});
		if (this.selection?.kind === 'node' || this.selection?.kind === 'nodes') this.selection = selectionOf(selectedKeys(this.selection).filter(key => keys.has(key)));
		// A relationship selected from the List may lie outside the view; it stays selected while it exists.
		if (this.selection?.kind === 'edge') { const id = this.selection.id; if (!collection.relationships.some(r => r.id === id)) this.selection = null; }
		this.surface.draw(nodes, drawn, this.selection, this.structured?.bands ?? []);
		if (this.mode === 'list') this.drawList(collection, source);
		this.note([this.mapMessage || this.structuredNote() || (source.omitted ? `${source.omitted} more related notes are not shown: at most ${GRAPH_LIMITS.nodes} notes fit. Lower the layers or filter.`
			: source.map ? (keys.size ? '' : 'This map is empty. Add Lore notes with the search above.')
				: keys.size === 1 && this.point.kind === 'latest' ? 'No relationships shown. Add one by dragging the ring on the card to empty space, or change the filter.' : ''),
			this.pointNote(drawn)].filter(Boolean).join(' '));
		if (this.fitNext) { this.fitNext = false; this.surface.fit(); }
		this.drawInspector();
	}
	/** A relationship's state at the point, or null at Latest for a relationship without history. */
	private stateOf(id: string): RelationshipPointState | null { return this.projection()?.states.get(id) ?? null; }
	/** What a connection discloses at the point: Ended (muted), may have changed or uncertain (cue), and why. */
	private edgeCue(id: string): { former?: boolean; uncertain?: boolean; status?: string } {
		const projection = this.projection(), state = projection?.states.get(id);
		if (!projection || !state) return {};
		const status = this.statusText(id, state, projection);
		return { ...projection.former.has(id) ? { former: true } : {}, ...state.certainty !== 'confirmed' ? { uncertain: true } : {}, ...status ? { status } : {} };
	}
	/** One plain sentence of a relationship's status at the point, with the changes it names. Empty when there is nothing to say. */
	private statusText(id: string, state: RelationshipPointState, projection: RelationshipProjection<RelationshipCollection>, titles?: ReadonlyMap<string, AnchorTitle>): string {
		const named = (changes: readonly RelationshipChange[]) => {
			const known = titles ?? this.projectionTitles(projection);
			return changes.map(change => anchorPhrase(change.anchor, known)).join(', ');
		};
		const at = this.point.kind === 'at';
		const parts = [
			projection.former.has(id) ? (at ? 'Ended at this point.' : 'Former relationship.') : '',
			state.certainty === 'may-have-changed' ? `May have changed here: the change at ${named(state.pending)} cannot be placed at this point.` : '',
			state.certainty === 'uncertain' ? 'Uncertain at this point: ' + (state.pending.length ? `the changes at ${named(state.pending)} remain pending.` : state.reason) : '',
			state.outOfOrder.length ? `Out of order: the timeline places the change at ${named(state.outOfOrder)} before an earlier change; the timeline decides.` : '',
			state.repair.length ? `Needs repair: ${state.repair.map(entry => entry.reason).join(' ')}` : '',
			projection.overlaps.has(id) ? 'Overlaps another relationship of this type between the same notes here.' : '',
		];
		return parts.filter(Boolean).join(' ');
	}
	/** Anchor titles from the metadata cache (no chronology, no file read). */
	private anchorTitlesFor(changes: readonly RelationshipChange[]): ReadonlyMap<string, AnchorTitle> {
		const owner = this.snapshot?.owner;
		return owner ? anchorTitles(this.plugin, owner, changes.map(change => change.anchor)) : new Map();
	}
	private titles: { projection: RelationshipProjection<RelationshipCollection>; titles: ReadonlyMap<string, AnchorTitle> } | null = null;
	/** The titles of every change a projection's cues name, looked up once per projection. */
	private projectionTitles(projection: RelationshipProjection<RelationshipCollection>): ReadonlyMap<string, AnchorTitle> {
		if (this.titles?.projection !== projection)
			this.titles = { projection, titles: this.anchorTitlesFor([...projection.states.values()].flatMap(state => [...state.pending, ...state.outOfOrder])) };
		return this.titles.titles;
	}
	/** The status corner at a point: the point, what it hides and how many connections carry a cue. */
	private pointNote(drawn: readonly SurfaceEdge[]): string {
		if (this.point.kind === 'latest') return '';
		const chronology = this.chronology;
		if (chronology.error) return `The timeline cannot be read, so Latest is shown: ${chronology.error}`;
		if (!chronology.value || chronology.stale) return 'Reading the timeline…';
		const projection = this.projection(), hidden = projection?.hidden ?? { notYet: 0, ended: 0 }, uncertain = drawn.filter(edge => edge.uncertain).length;
		const parts = [hidden.notYet ? `${hidden.notYet} not yet begun` : '', hidden.ended ? `${hidden.ended} ended` : ''].filter(Boolean);
		return [parts.length ? `Hidden at this point: ${parts.join(' and ')}.` : '',
			uncertain ? `${uncertain} connection${uncertain === 1 ? '' : 's'} may have changed here (dashed).` : ''].filter(Boolean).join(' ');
	}
	/** Jumps the point to a change: just after its Event, or the start of its Scene. */
	private async jumpTo(change: RelationshipChange) {
		const snapshot = this.snapshot;
		if (!snapshot) return;
		const chronology = await this.chronology.acquire(snapshot.owner);
		if (this.closed) return;
		const point = changePoint(change, chronology, this.point.kind === 'at' ? this.point.mode : 'world');
		if (!point) { new Notice('This change has no position on the timeline: ' + changePlacement(change, chronology, 'world').reason); return; }
		this.showAt(point);
	}
	/** A relationship's chain in the inspector (its biography): each period with its change, placement or reason, and a jump. */
	private biography(el: HTMLElement, relationship: LoreRelationship, types: readonly RelationshipType[]) {
		if (!relationship.history) return;
		const chain = relationshipChain(relationship), titles = this.anchorTitlesFor(chain.flatMap(period => period.from ? [period.from] : []));
		const chronology = this.point.kind === 'at' && !this.chronology.stale ? this.chronology.value : null, state = this.stateOf(relationship.id);
		el.createDiv({ cls: 'saga-relationships-kind saga-relationships-subheading', text: 'History' });
		const list = el.createDiv('saga-relationships-biography');
		chain.forEach((period, i) => {
			const row = list.createDiv('saga-relationships-biography-row' + (state?.period === period ? ' is-current' : ''));
			const text = row.createDiv('saga-relationships-biography-text');
			text.createSpan({ text: periodLabel(period, 'source', types) });
			text.createSpan({ cls: 'saga-relationships-hint', text: ' · ' + (!period.from ? 'from the start' : (i ? 'at ' : 'from ') + anchorPhrase(period.from.anchor, titles)) });
			const change = period.from;
			if (!change) return;
			if (change.note) text.createSpan({ cls: 'saga-relationships-hint', text: ' — ' + change.note });
			if (chronology && this.point.kind === 'at') {
				const placement = changePlacement(change, chronology, this.point.mode), out = state?.outOfOrder.some(entry => entry.id === change.id);
				const reason = !placement.placed ? placement.reason : out ? 'Out of order: the timeline places it before an earlier change.' : '';
				if (reason) row.createDiv({ cls: 'saga-relationships-hint' + (placement.repair ? ' is-warning' : ''), text: reason });
			}
			const jump = actionIconButton(row, 'locate', 'Show the relationships at this change');
			jump.addEventListener('click', () => { void this.jumpTo(change).catch(error => new Notice(relationshipIssue(error))); });
		});
	}

	/** Family tree or Hierarchy: rows from the data, horizontal places from the author's saved moves. */
	private structuredPositions(mode: StructuredMode, source: ViewSource, edges: ReturnType<typeof edgesAmong>) {
		const saved = new Map<string, { x: number }>(this.structuredSaved[mode]);
		if (source.map) {
			saved.clear();
			for (const note of source.map.notes) { const position = note.positions?.[mode]; if (position) saved.set(relationshipPathKey(note.path), position); }
		}
		for (const [key, position] of this.structuredMoves[mode]) saved.set(key, position);
		const structural = edges.flatMap(edge => { const kind = structuredRole(mode, edge.type.role); return kind ? [{ source: edge.source, target: edge.target, kind }] : []; });
		return structuredLayout([...source.notes.keys()], structural, { mode, saved, title: key => this.title(source.notes.get(key)?.path ?? key) });
	}
	/** What a structured presentation leaves out or cannot align, said plainly in the status corner. */
	private structuredNote(): string {
		const layout = this.structured;
		if (!layout) return '';
		const cycles = [...layout.unplaced.values()].filter(reason => reason === 'cycle').length;
		const parts = [cycles ? `${cycles} note${cycles === 1 ? ' is' : 's are'} in a cycle and shown apart; Network shows them as authored.` : '',
			layout.unaligned ? `${layout.unaligned} partnership${layout.unaligned === 1 ? '' : 's'} could not share a generation.` : ''];
		return parts.filter(Boolean).join(' ');
	}
	/** An exploration's positions: a full arrangement on a new centre, layers, filter or Arrange; otherwise only new notes are placed. */
	private explorationPositions(keys: ReadonlyMap<string, ExploredNote>, edges: readonly { source: string; target: string }[]) {
		for (const key of [...this.positions.keys()]) if (!keys.has(key)) this.positions.delete(key);
		const unplaced = [...keys.keys()].filter(key => !this.positions.has(key));
		if (this.rearrange || unplaced.length) {
			const seed = new Map([...this.positions].filter(([key]) => !this.rearrange || this.placed.has(key)));
			const fixed = new Set(this.rearrange ? this.placed : this.positions.keys());
			this.positions = arrange([...keys].map(([key, note]) => ({ key, layer: note.layer })), edges, { focus: this.focusKey(), seed, fixed, steps: this.rearrange ? 220 : 120 });
			this.rearrange = false;
		}
		return this.positions;
	}
	/**
	 * A map's positions: the saved arrangement (and moves still being saved). A member without a saved position is placed
	 * near the notes it is connected to, without moving any saved one; such placements are shown, not saved, until the
	 * author moves the note or chooses Arrange.
	 */
	private mapPositions(map: RelationshipMap, keys: ReadonlyMap<string, ExploredNote>, edges: readonly { source: string; target: string }[]) {
		const seed = new Map<string, GraphPosition>();
		for (const note of map.notes) { const position = note.positions?.network; if (position) seed.set(relationshipPathKey(note.path), position); }
		for (const [key, position] of this.mapMoves) seed.set(key, position);
		const fixed = new Set([...seed.keys()].filter(key => keys.has(key)));
		const anchor = [...keys.keys()].find(key => seed.has(key)) ?? [...keys.keys()][0] ?? '';
		if (![...keys.keys()].some(key => !seed.has(key))) return seed;
		return arrange([...keys].map(([key]) => ({ key, layer: seed.has(key) ? 0 : 1 })), edges, { focus: anchor, seed, fixed, steps: 120 });
	}
	/** Cards moved together: one session update, or one map write for the whole group when the move ends. */
	private moved(positions: ReadonlyMap<string, GraphPosition>) {
		const structured = this.structuredMode(), mode: RelationshipMapMode = structured ?? 'network';
		if (!this.mapId) {
			// In Family tree and Hierarchy only the horizontal place is the author's; the row stays the data's.
			for (const [key, position] of positions) {
				if (structured) this.structuredSaved[structured].set(key, { x: position.x });
				else { this.positions.set(key, position); this.placed.add(key); }
			}
			return;
		}
		for (const [key, position] of positions) (structured ? this.structuredMoves[structured] : this.mapMoves).set(key, position);
		this.editMap(map => {
			for (const note of map.notes) {
				const position = positions.get(relationshipPathKey(note.path));
				if (position) note.positions = { ...note.positions, [mode]: position };
			}
		});
	}
	private arrangeAll() {
		const structured = this.structuredMode();
		if (structured) {
			// Arrange in Family tree or Hierarchy forgets the author's horizontal places for this mode.
			this.structuredMoves[structured].clear(); this.fitNext = true;
			if (!this.mapId) { this.structuredSaved[structured].clear(); this.draw(); return; }
			this.editMap(map => { for (const note of map.notes) if (note.positions?.[structured]) { const rest = { ...note.positions }; delete rest[structured]; note.positions = rest; } }, () => this.refresh());
			return;
		}
		if (!this.mapId) { this.placed.clear(); this.rearrange = true; this.fitNext = true; this.draw(); return; }
		const collection = this.collection(), source = this.source;
		if (!collection || !source?.map) return;
		const edges = edgesAmong(collection, source.notes, this.follows(source.filter)).filter(edge => !source.hiddenRelationships.has(edge.relationship.id));
		const first = [...source.notes.keys()][0] ?? '';
		const layout = arrange([...source.notes].map(([key]) => ({ key, layer: key === first ? 0 : 1 })), edges, { focus: first, seed: new Map(), fixed: new Set() });
		for (const [key, position] of layout) this.mapMoves.set(key, position);
		this.fitNext = true; this.draw();
		this.editMap(map => { for (const note of map.notes) { const position = layout.get(relationshipPathKey(note.path)); if (position) note.positions = { ...note.positions, network: position }; } });
	}
	/** Queues one guarded write of the open map; writes chain so quick successive moves each build on the last. */
	private editMap(change: (map: RelationshipMap) => void, after?: () => void) {
		const mapId = this.mapId, snapshot = this.snapshot, project = this.project;
		if (!mapId || !snapshot) return;
		this.mapWrite = this.mapWrite.then(async () => {
			const entry = this.maps.find(item => item.mapId === mapId);
			if (!entry?.map || this.closed) return;
			const next = structuredClone(entry.map); change(next);
			const saved = await this.plugin.relationships.saveMap(this.snapshot ?? snapshot, entry, next, () => !this.closed && this.plugin.settings.activeProjectId === project);
			this.maps = this.maps.map(item => item.mapId === mapId ? saved : item);
			after?.();
		}).catch(error => { new Notice(relationshipIssue(error)); this.mapMoves.clear(); this.refresh(); });
	}
	/** Places several dropped notes side by side from the drop point. */
	private dropPoints(count: number, at: GraphPosition) { return Array.from({ length: count }, (_, i) => ({ x: Math.round(at.x + i * (NODE_WIDTH + 28)), y: Math.round(at.y) })); }
	/** Adds notes to the open map (at positions from a drop point when given), within the capacity. */
	private addToMap(paths: readonly string[], at?: GraphPosition) {
		const map = this.openMapDocument();
		if (!map) return;
		const present = new Set(map.notes.map(note => relationshipPathKey(note.path))), adding = paths.filter(path => !present.has(relationshipPathKey(path)));
		if (!adding.length) return;
		if (map.notes.length + adding.length > GRAPH_LIMITS.nodes) { this.note(`A map holds at most ${GRAPH_LIMITS.nodes} notes.`); return; }
		const points = at ? this.dropPoints(adding.length, at) : [];
		adding.forEach((path, i) => { if (points[i]) this.mapMoves.set(relationshipPathKey(path), points[i]); });
		this.editMap(next => { adding.forEach((path, i) => next.notes.push({ path, ...points[i] ? { positions: { network: points[i] } } : {} })); }, () => this.refresh());
		this.selection = { kind: 'node', key: relationshipPathKey(adding[0]!) };
	}
	/**
	 * Lore notes dragged in from the file explorer (or any `obsidian://open` link of this vault): they join the open map,
	 * or the exploration (which they start when it has no centre), where they were dropped. Other files are ignored.
	 */
	private dropped(text: string, at: GraphPosition) {
		const vault = this.app.vault.getName(), paths: string[] = [];
		for (const line of text.split(/\r?\n/u)) {
			let url: URL;
			try { url = new URL(line.trim()); } catch { continue; }
			if (url.protocol !== 'obsidian:' || url.hostname !== 'open' || url.searchParams.get('vault') !== vault) continue;
			const file = url.searchParams.get('file');
			if (!file) continue;
			const path = [file, file + '.md'].find(candidate => this.plugin.loreIndex.get(candidate)?.path === candidate && this.app.vault.getAbstractFileByPath(candidate) instanceof TFile);
			if (path && !paths.includes(path)) paths.push(path);
		}
		if (!paths.length) { new Notice('Only Lore notes of this project can be added to the view.'); return; }
		if (this.mapId) { this.addToMap(paths, at); return; }
		if (!this.focusPath) { this.focusOn(paths[0]!); return; }
		const points = this.dropPoints(paths.length, at), room = GRAPH_LIMITS.nodes - (this.source?.notes.size ?? 0);
		paths.slice(0, Math.max(0, room)).forEach((path, i) => {
			const key = relationshipPathKey(path);
			this.hidden.delete(key);
			if (!this.source?.notes.has(key)) { this.included.set(key, path); this.positions.set(key, points[i]!); this.placed.add(key); }
		});
		if (paths.length > room) this.note(`At most ${GRAPH_LIMITS.nodes} notes are shown; ${paths.length - Math.max(0, room)} dropped notes were left out.`);
		this.selection = { kind: 'node', key: relationshipPathKey(paths[0]!) };
		this.draw();
	}
	/** The note's active image as a resource URL, resolved from the index and metadata cache only when its card is visible. */
	private image(path: string): (() => string | null) | undefined {
		const candidate = this.plugin.loreIndex.get(path), file = this.app.vault.getAbstractFileByPath(path);
		if (!candidate || !(file instanceof TFile)) return undefined;
		const active = candidate.sagaProperties[LORE_ACTIVE_IMAGE_PROPERTY]?.value ?? null;
		const listed = this.app.metadataCache.getFileCache(file)?.frontmatter?.[LORE_IMAGES_PROPERTY] as unknown;
		const first = Array.isArray(listed) ? listed.find((item): item is string => typeof item === 'string') : undefined;
		const source = active ?? first;
		if (!source) return undefined;
		return () => {
			const image = this.app.vault.getAbstractFileByPath(source);
			return image instanceof TFile && isProjectCoverExtension(image.extension) ? this.app.vault.getResourcePath(image) : null;
		};
	}
	/** The contextual inspector: the selected note with all its relationships, or the selected relationship. */
	private drawInspector() {
		this.inspectorBindings.splice(0).forEach(binding => binding.dispose());
		const el = this.inspector; el.empty();
		const collection = this.collection(), selection = this.selection, source = this.source, map = source?.map ?? null;
		if (!collection || !selection || !source) {
			el.createDiv({ cls: 'saga-relationships-hint', text: map ? 'Select a note or a relationship to see its details.'
				: 'Select a note or a relationship to see its details. Double-click a note to centre on it.' });
			return;
		}
		const run = (button: HTMLButtonElement, action: () => void | Promise<unknown>) => button.addEventListener('click', () => {
			void Promise.resolve().then(action).catch(error => new Notice(relationshipIssue(error)));
		});
		if (selection.kind === 'nodes') { this.multipleInspector(el, selection.keys, source); return; }
		if (selection.kind === 'node') {
			const note = source.notes.get(selection.key);
			if (!note) return;
			const path = note.path, candidate = this.plugin.loreIndex.get(path), cue = applicabilityCue(this.plugin, path), focus = !map && selection.key === this.focusKey();
			const missing = this.missing(selection.key, path);
			el.createDiv({ cls: 'saga-relationships-kind', text: focus ? 'Centre note' : 'Lore note' });
			el.createEl('h3', { cls: 'saga-relationships-title', text: this.title(path) });
			const structured = this.structuredMode(), level = this.structured?.rows.get(selection.key), apart = this.structured?.unplaced.get(selection.key);
			const placement = !structured ? '' : level !== undefined ? `${structured === 'family' ? 'Generation' : 'Level'} ${level + 1} of its branch`
				: apart === 'cycle' ? 'Shown apart: in a cycle, unchanged' : apart ? 'Shown apart: no ' + (structured === 'family' ? 'parentage or partnership' : 'Hierarchy relationship') + ' here' : '';
			if (placement) el.createDiv({ cls: 'saga-relationships-hint', text: placement });
			el.createDiv({ cls: 'saga-relationships-hint', text: !missing ? [candidate?.loreType ?? 'Unclassified', cue?.label, map ? '' :
				note.layer ? (note.layer === 1 ? '1 step from the centre' : `${note.layer} steps from the centre`) : focus ? '' : 'Added to this view'].filter(Boolean).join(' · ')
				: (this.resolved(path) ? 'Needs repair: moved where Saga could not follow it. Last known path: ' : 'Not found: ') + path });
			const row = el.createDiv('saga-relationships-actions'), ctx = this.context(path);
			if (!missing) run(actionButton(row, { text: 'Open note', icon: 'file-text', accent: true }), () => openRelationshipNote(this.plugin, path));
			if (!focus && !missing) run(actionButton(row, { text: map ? 'Explore from here' : 'Centre here', icon: 'locate-fixed' }), () => this.focusOn(path, map ? 'reset' : 'push'));
			if (ctx && !missing) run(actionButton(row, { text: 'Add relationship', icon: 'plus' }), () => openRelationshipDialog(ctx, { saved: saved => this.adopt(saved, path) }));
			if (map) run(actionButton(row, { text: 'Remove from map', icon: 'eye-off' }),
				() => { this.editMap(next => { next.notes = next.notes.filter(entry => relationshipPathKey(entry.path) !== selection.key); }, () => this.refresh()); this.selection = null; });
			else if (!focus) run(actionButton(row, { text: 'Hide from view', icon: 'eye-off' }), () => { this.hidden.set(selection.key, path); this.included.delete(selection.key); this.selection = null; this.draw(); });
			if (map && missing) this.reconnect(el, selection.key);
			// At one Event, cross-navigation to the note's History state there (HistoryEventFocus); never a nearby Event.
			const event = pointEvent(this.chronology.stale ? null : this.chronology.value, this.point);
			if (event && !missing) {
				const open = actionButton(row, { text: 'Open History at this Event', icon: 'history' });
				if (!event.focus) { open.disabled = true; open.setAttribute('title', `“${event.title}” has no ID yet, so History has no state there.`); }
				else run(open, async () => {
					await openRelationshipNote(this.plugin, path);
					const file = this.app.vault.getAbstractFileByPath(path);
					if (file instanceof TFile) await this.plugin.historyUI.open(file, event.focus!);
				});
			}
			this.relationshipList(el, path, collection, source);
			this.noteChanges(el, path);
			return;
		}
		const all = this.full() ?? collection;
		const relationship = all.relationships.find(r => r.id === selection.id), type = relationship && all.types.find(t => t.id === relationship.typeId);
		if (!relationship || !type) return;
		const a = this.title(relationship.source.path), b = this.title(relationship.target.path);
		el.createDiv({ cls: 'saga-relationships-kind', text: 'Relationship' });
		el.createEl('h3', { cls: 'saga-relationships-title', text: type.directionality === 'mutual' ? `${a} and ${b}` : `${a} ${type.label} ${b}` });
		el.createDiv({ cls: 'saga-relationships-hint', text: type.directionality === 'mutual' ? type.label + ' · mutual'
			: [type.reverseLabel ? `${b} ${type.reverseLabel} ${a}` : '', 'Directional'].filter(Boolean).join(' · ') });
		if (relationship.description) el.createDiv({ cls: 'saga-relationships-description', text: relationship.description });
		const projection = this.projection(), state = this.stateOf(relationship.id);
		if (projection && state) {
			const shown = projection.collection.relationships.find(r => r.id === relationship.id), shownType = shown && all.types.find(t => t.id === shown.typeId);
			const here = this.point.kind === 'at' ? (state.status === 'not-yet' ? 'Not yet begun' : state.status === 'ended' ? 'Ended' : shownType ? shownType.label : 'Active') : '';
			const text = [here ? `At ${this.point.kind === 'at' ? this.point.label : 'Latest'}: ${here}.` : '', this.statusText(relationship.id, state, projection)].filter(Boolean).join(' ');
			if (text) el.createDiv({ cls: 'saga-relationships-hint saga-relationships-point-status', text });
		}
		const row = el.createDiv('saga-relationships-actions'), ctx = this.context(relationship.source.path);
		if (ctx) run(actionButton(row, { text: 'Edit', icon: 'pencil', accent: true }), () => openRelationshipDialog(ctx, { relationship }));
		// Hiding is presentation: the relationship stays, everywhere else included.
		if (map) run(actionButton(row, { text: 'Hide in this map', icon: 'eye-off' }), () => {
			this.editMap(next => { if (!next.hiddenRelationships.includes(relationship.id)) next.hiddenRelationships.push(relationship.id); }, () => this.refresh());
			this.selection = null;
		});
		if (ctx) run(actionButton(row, { text: 'Delete relationship', icon: 'trash-2', cls: 'saga-relationship-danger' }), () => deleteRelationship(ctx, relationship, type));
		this.biography(el, relationship, all.types);
	}
	/** A selected note's relationships' changes, each with a jump to its point. */
	private noteChanges(el: HTMLElement, path: string) {
		const full = this.full(), key = relationshipPathKey(path);
		if (!full) return;
		const types = full.types, records = full.relationships.filter(r => r.history && [r.source.path, r.target.path].some(end => relationshipPathKey(end) === key));
		if (!records.length) return;
		const changes = records.flatMap(record => { const chain = relationshipChain(record); return chain.flatMap((period, i) => period.from ? [{ record, period, before: i ? chain[i - 1]! : null }] : []); });
		const titles = this.anchorTitlesFor(changes.map(entry => entry.period.from!));
		el.createDiv({ cls: 'saga-relationships-kind saga-relationships-subheading', text: `Changes (${changes.length})` });
		const list = el.createDiv('saga-relationships-biography');
		for (const { record, period, before } of changes) {
			const row = list.createDiv('saga-relationships-biography-row'), text = row.createDiv('saga-relationships-biography-text');
			const a = this.title(record.source.path), b = this.title(record.target.path), after = periodLabel(period, 'source', types);
			text.createSpan({ text: before ? `${a} — ${periodLabel(before, 'source', types)} → ${after} — ${b}` : `${a} — ${after} — ${b} · starts` });
			text.createSpan({ cls: 'saga-relationships-hint', text: ' · at ' + anchorPhrase(period.from!.anchor, titles) });
			const jump = actionIconButton(row, 'locate', 'Show the relationships at this change');
			jump.addEventListener('click', () => { void this.jumpTo(period.from!).catch(error => new Notice(relationshipIssue(error))); });
		}
	}
	/** Several selected notes: their names, and removing or hiding them together. */
	private multipleInspector(el: HTMLElement, keys: readonly string[], source: ViewSource) {
		const map = source.map, notes = keys.flatMap(key => { const note = source.notes.get(key); return note ? [{ key, path: note.path }] : []; });
		el.createDiv({ cls: 'saga-relationships-kind', text: 'Selection' });
		el.createEl('h3', { cls: 'saga-relationships-title', text: `${notes.length} notes selected` });
		el.createDiv({ cls: 'saga-relationships-hint', text: 'Drag any selected card to move them together. Shift-click adds or removes a card.' });
		const row = el.createDiv('saga-relationships-actions');
		const removable = notes.filter(note => map || note.key !== this.focusKey());
		if (removable.length) actionButton(row, { text: map ? 'Remove from map' : 'Hide from view', icon: 'eye-off' }).addEventListener('click', () => {
			const gone = new Set(removable.map(note => note.key));
			if (map) this.editMap(next => { next.notes = next.notes.filter(entry => !gone.has(relationshipPathKey(entry.path))); }, () => this.refresh());
			else { for (const note of removable) { this.hidden.set(note.key, note.path); this.included.delete(note.key); } }
			this.selection = null; this.draw();
		});
		const list = el.createDiv('saga-relationships-list-values saga-relationships-selection');
		for (const note of notes.sort((a, b) => this.title(a.path).localeCompare(this.title(b.path)))) {
			const button = list.createEl('button', { cls: 'saga-relationships-link', text: this.title(note.path), attr: { type: 'button', title: 'Select only this note' } });
			button.addEventListener('click', () => { this.selection = { kind: 'node', key: note.key }; this.draw(); this.surface?.focusNode(note.key); });
		}
	}
	/** Repair of a map note that is not found: an explicit choice of the note it should be, never a match by name. */
	private reconnect(el: HTMLElement, key: string) {
		const field = el.createDiv('saga-relationships-reconnect');
		field.createDiv({ cls: 'saga-relationships-kind', text: 'Reconnect' });
		const input = field.createEl('input', { type: 'search', attr: { placeholder: 'Choose the Lore note it should be', 'aria-label': 'Reconnect to a Lore note', autocomplete: 'off' } });
		const members = new Set(this.openMapDocument()?.notes.map(note => relationshipPathKey(note.path)) ?? []);
		this.inspectorBindings.push(bindSearchDropdown(field, input, 'relationships-reconnect', () => [...this.plugin.loreIndex.all()]
			.filter(note => !members.has(relationshipPathKey(note.path))).sort((a, b) => a.title.localeCompare(b.title))
			.map(note => ({ title: note.title, path: note.path, detail: note.loreType ?? 'Unclassified' })), candidate => {
			this.editMap(map => {
				const note = map.notes.find(entry => relationshipPathKey(entry.path) === key);
				if (note) { note.path = candidate.path; delete note.needsRepair; }
			}, () => this.refresh());
			const position = this.mapMoves.get(key);
			if (position) this.mapMoves.set(relationshipPathKey(candidate.path), position);
			this.selection = { kind: 'node', key: relationshipPathKey(candidate.path) };
		}, undefined, false, false));
	}
	/** Every relationship of the selected note, as Lore Details groups them; one outside the view can be added from here. */
	private relationshipList(el: HTMLElement, path: string, collection: RelationshipCollection, source: ViewSource) {
		const links = this.graph(collection).get(relationshipPathKey(path)) ?? [];
		el.createDiv({ cls: 'saga-relationships-kind saga-relationships-subheading', text: links.length ? `Relationships (${links.length})` : 'No relationships yet' });
		const groups = new Map<string, GraphLink[]>();
		for (const link of links) groups.set(link.label, [...groups.get(link.label) ?? [], link]);
		const follows = this.follows(source.filter);
		for (const [label, group] of [...groups].sort(([a], [b]) => a.localeCompare(b))) {
			const row = el.createDiv('saga-relationships-list-row');
			row.createDiv({ cls: 'saga-relationships-list-label', text: label });
			const values = row.createDiv('saga-relationships-list-values');
			for (const link of group.sort((a, b) => this.title(a.other).localeCompare(this.title(b.other)))) {
				const shown = source.notes.has(link.otherKey), filtered = !follows(link.type);
				const reason = shown ? 'Select in the view' : filtered ? 'This relationship type is filtered out' : source.map ? 'Not in this map; choose to add it'
					: this.hidden.has(link.otherKey) ? 'Hidden from view; choose to show it' : 'Not in the view; choose to add it';
				const button = values.createEl('button', { cls: 'saga-relationships-link' + (shown ? '' : ' is-outside'), text: this.title(link.other), attr: { type: 'button', title: reason } });
				button.disabled = !shown && filtered;
				button.addEventListener('click', () => {
					if (!shown && source.map) { this.addToMap([link.other]); return; }
					if (!shown) { this.hidden.delete(link.otherKey); this.included.set(link.otherKey, link.other); }
					this.selection = { kind: 'node', key: link.otherKey }; this.draw(); this.surface?.focusNode(link.otherKey);
				});
			}
		}
	}
	/** A relationship just added from a shown note: its other note joins the view near it (or where it was dropped). */
	private adopt(saved: LoreRelationship, from: string, at?: GraphPosition) {
		const fromKey = relationshipPathKey(from), other = relationshipPathKey(saved.source.path) === fromKey ? saved.target.path : saved.source.path, key = relationshipPathKey(other);
		if (this.mapId) { this.addToMap([other], at); this.selection = { kind: 'edge', id: saved.id }; return; }
		this.hidden.delete(key);
		if (!this.source?.notes.has(key)) this.included.set(key, other);
		if (at && !this.positions.has(key)) { this.positions.set(key, at); this.placed.add(key); }
		this.selection = { kind: 'edge', id: saved.id };
		this.refresh();
	}
	/** Notes in the view first (marked), then the others; notes applying to the active book before the rest. */
	private candidates() {
		const shown = this.source?.notes;
		return [...this.plugin.loreIndex.all()]
			.sort((a, b) => Number(!!shown?.has(relationshipPathKey(b.path))) - Number(!!shown?.has(relationshipPathKey(a.path)))
				|| Number(b.applicability.applicable) - Number(a.applicability.applicable) || a.title.localeCompare(b.title) || a.path.localeCompare(b.path))
			.map(note => ({ title: note.title, path: note.path, detail: note.loreType ?? 'Unclassified',
				...shown?.has(relationshipPathKey(note.path)) ? { indicator: { icon: 'locate', label: 'In this view: select it' } } : {} }));
	}
	/** A note in the view is selected and brought into sight; any other becomes the centre, or joins the open map. */
	private find(path: string) {
		const key = relationshipPathKey(path);
		if (!this.source?.notes.has(key)) { if (this.mapId) this.addToMap([path]); else this.focusOn(path, 'push'); return; }
		this.selection = { kind: 'node', key };
		if (this.mode === 'list') this.mode = 'network';
		this.draw(); this.surface?.reveal(key);
	}
	/** The map menu: the exploration, every map of this owner, and saving or managing maps. */
	private mapMenu() {
		const menu = new Menu(), open = this.openEntry();
		menu.addItem(item => item.setTitle('Exploration').setIcon('waypoints').setChecked(!this.mapId).onClick(() => {
			if (this.mapId) { this.openMap(null); if (!this.focusPath) this.note('Centre on a Lore note with the search above.'); }
		}));
		for (const entry of this.maps) menu.addItem(item => item.setTitle(entry.map?.name ?? entry.mapId + ' (needs repair)').setIcon('map').setChecked(entry.mapId === this.mapId)
			.onClick(() => this.openMap(entry.mapId)));
		menu.addSeparator();
		menu.addItem(item => item.setTitle(this.mapId ? 'Save as a new map…' : 'Save this view as a map…').setIcon('save').setDisabled(!this.source?.notes.size).onClick(() => { void this.saveAsMap(); }));
		if (open?.map) {
			const entry = open, map = open.map;
			menu.addItem(item => item.setTitle('Rename map…').setIcon('pencil').onClick(() => {
				void askName(this.plugin, 'Rename map', map.name, 'Rename').then(name => { if (name) this.editMap(next => { next.name = name; }, () => this.refresh()); });
			}));
			menu.addItem(item => item.setTitle('Delete map…').setIcon('trash-2').onClick(() => { void this.deleteMap(entry, map); }));
		} else if (open) menu.addItem(item => item.setTitle('Delete map…').setIcon('trash-2').onClick(() => { void this.deleteMap(open, null); }));
		const box = this.mapButton.getBoundingClientRect();
		menu.showAtPosition({ x: box.left, y: box.bottom });
	}
	/** Saves what is shown as a new map: its notes (an exploration keeps the notes it currently shows), positions, filter. */
	private async saveAsMap() {
		const snapshot = this.snapshot, source = this.source, collection = this.collection();
		if (!snapshot || !source || !collection) return;
		const name = await askName(this.plugin, 'Save as map', source.map ? source.map.name + ' (copy)' : this.focusPath ? this.title(this.focusPath) : 'Relationship map', 'Save map');
		if (!name || this.closed) return;
		const positions = source.map ? this.mapPositions(source.map, source.notes, []) : this.positions, structured = this.structuredMode();
		const notes = (source.map ? source.map.notes.map(note => note.path) : [...source.notes.values()].map(note => note.path)).map(path => {
			const key = relationshipPathKey(path), network = positions.get(key), here = structured ? this.structured?.positions.get(key) : undefined;
			return { path, ...network || here ? { positions: { ...network ? { network } : {}, ...structured && here ? { [structured]: here } : {} } } : {} };
		});
		const filter = source.filter;
		const map = newMap(snapshot.owner, collection.collectionId, name, notes, { types: filter.types, loreTypes: filter.loreTypes, scopes: filter.scopes, books: filter.books ?? null },
			this.graphical() ?? 'network');
		if (source.map) map.hiddenRelationships = [...source.map.hiddenRelationships];
		try {
			const saved = await this.plugin.relationships.saveMap(snapshot, null, map, () => !this.closed && this.plugin.settings.activeProjectId === snapshot.projectId);
			this.maps = [...this.maps.filter(entry => entry.mapId !== saved.mapId), saved];
			this.openMap(saved.mapId);
			new Notice(`Saved the map “${name}”.`);
		} catch (error) { new Notice(relationshipIssue(error)); }
	}
	private async deleteMap(entry: RelationshipMapEntry, map: RelationshipMap | null) {
		const snapshot = this.snapshot;
		if (!snapshot) return;
		if (!await confirmAction(this.plugin.app, 'Delete map', `Delete the map “${map?.name ?? entry.mapId}”?`, 'Delete map',
			{ destructive: true, detail: 'Only this saved presentation is removed. Its notes and relationships are kept.' })) return;
		try {
			await this.plugin.relationships.deleteMap(snapshot, entry, () => !this.closed && this.plugin.settings.activeProjectId === snapshot.projectId);
			this.maps = this.maps.filter(item => item.mapId !== entry.mapId);
			if (this.mapId === entry.mapId) this.openMap(null);
		} catch (error) { new Notice(relationshipIssue(error)); }
	}
	/**
	 * The List presentation: the relationships of this view, or of the whole collection, as a table of native buttons.
	 * The same filter applies; a search narrows rows by note, label or description. Selection is shared with Network.
	 */
	private drawList(collection: RelationshipCollection, source: ViewSource) {
		const host = this.listHost; host.empty();
		const head = host.createDiv('saga-relationships-list-head');
		const scope = head.createDiv({ cls: 'saga-et-mode', attr: { role: 'group', 'aria-label': 'Relationships listed' } });
		for (const [value, label] of [['view', source.map ? 'This map' : 'This view'], ['all', 'All relationships']] as const) {
			const button = scope.createEl('button', { text: label, cls: 'saga-et-mode-button' + (this.listScope === value ? ' is-active' : ''), attr: { type: 'button', 'aria-pressed': String(this.listScope === value) } });
			button.addEventListener('click', () => { this.listScope = value; this.draw(); });
		}
		const search = head.createEl('input', { type: 'search', value: this.listQuery, attr: { placeholder: 'Search relationships', 'aria-label': 'Search relationships' } });
		const types = new Map(collection.types.map(type => [type.id, type])), follows = this.follows(source.filter), shows = this.shows(source.filter);
		const records = this.listScope === 'view'
			? edgesAmong(collection, source.notes, follows).map(edge => edge.relationship).filter(r => !source.hiddenRelationships.has(r.id))
			: collection.relationships.filter(r => follows(types.get(r.typeId)!) && shows(r.source.path) && shows(r.target.path));
		const count = head.createSpan({ cls: 'saga-relationships-hint', attr: { role: 'status' } });
		const body = host.createDiv('saga-relationships-table-frame');
		const render = () => {
			body.empty();
			const query = this.listQuery.trim().toLocaleLowerCase();
			const rows = records.map(relationship => ({ relationship, type: types.get(relationship.typeId)!, from: this.title(relationship.source.path), to: this.title(relationship.target.path) }))
				.filter(row => !query || [row.from, row.to, row.type.label, row.type.reverseLabel ?? '', row.relationship.description ?? ''].some(text => text.toLocaleLowerCase().includes(query)))
				.sort((a, b) => a.from.localeCompare(b.from) || a.type.label.localeCompare(b.type.label) || a.to.localeCompare(b.to));
			const limit = 500;
			count.setText(rows.length > limit ? `Showing ${limit} of ${rows.length}; search to narrow` : rows.length + (rows.length === 1 ? ' relationship' : ' relationships'));
			if (!rows.length) { body.createDiv({ cls: 'saga-relationships-hint', text: records.length ? 'No relationship matches the search.' : 'No relationships to list.' }); return; }
			const table = body.createEl('table', { cls: 'saga-relationships-table' });
			const header = table.createEl('thead').createEl('tr');
			const atPoint = this.point.kind === 'at';
			for (const label of ['From', 'Relationship', 'To', ...atPoint ? ['Status'] : [], 'Description', '']) header.createEl('th', { text: label, attr: { scope: 'col' } });
			const tbody = table.createEl('tbody');
			for (const row of rows.slice(0, limit)) {
				const selected = this.selection?.kind === 'edge' && this.selection.id === row.relationship.id;
				const tr = tbody.createEl('tr', { cls: selected ? 'is-selected' : '', attr: { 'aria-selected': String(selected) } });
				this.noteCell(tr.createEl('td'), row.relationship.source.path);
				const label = tr.createEl('td').createEl('button', { cls: 'saga-relationships-link saga-relationships-reading', attr: { type: 'button', title: 'Select this relationship' } });
				if (row.type.color) label.createSpan({ cls: 'saga-relationship-dot', attr: { 'aria-hidden': 'true' } }).setCssProps({ '--saga-relationship-color': row.type.color });
				label.createSpan({ text: row.type.label + (row.type.directionality === 'mutual' ? ' (mutual)' : '') });
				label.addEventListener('click', () => { this.selection = { kind: 'edge', id: row.relationship.id }; this.draw(); });
				this.noteCell(tr.createEl('td'), row.relationship.target.path);
				if (atPoint) {
					const state = this.stateOf(row.relationship.id), projection = this.projection();
					const short = !state ? '' : projection?.former.has(row.relationship.id) ? 'Ended' : state.certainty === 'may-have-changed' ? 'May have changed' : state.certainty === 'uncertain' ? 'Uncertain' : 'Active';
					tr.createEl('td', { cls: 'saga-relationships-status-cell', text: short, attr: { title: state && projection ? this.statusText(row.relationship.id, state, projection) : '' } });
				}
				tr.createEl('td', { cls: 'saga-relationships-description-cell', text: row.relationship.description ?? '' });
				const actions = tr.createEl('td', { cls: 'saga-relationships-row-actions' }), ctx = this.context(row.relationship.source.path);
				if (ctx) {
					actionIconButton(actions, 'pencil', `Edit ${row.from} ${row.type.label} ${row.to}`).addEventListener('click', () => openRelationshipDialog(ctx, { relationship: row.relationship }));
					const remove = actionIconButton(actions, 'trash-2', `Delete ${row.from} ${row.type.label} ${row.to}`, { cls: 'saga-relationship-danger' });
					remove.addEventListener('click', () => { void deleteRelationship(ctx, row.relationship, row.type).catch(error => new Notice(relationshipIssue(error))); });
				}
			}
		};
		search.addEventListener('input', () => { this.listQuery = search.value; render(); });
		render();
	}
	/** A note in a List row: selects it when it is in the view; otherwise centres the exploration on it, or adds it to the map. */
	private noteCell(cell: HTMLElement, path: string) {
		const key = relationshipPathKey(path), shown = !!this.source?.notes.has(key);
		const button = cell.createEl('button', { cls: 'saga-relationships-link' + (this.resolved(path) ? '' : ' is-outside'), text: this.title(path),
			attr: { type: 'button', title: shown ? 'Select this note' : this.mapId ? 'Add this note to the map' : 'Centre the view on this note' } });
		button.addEventListener('click', () => {
			if (shown) { this.selection = { kind: 'node', key }; this.draw(); }
			else if (this.mapId) this.addToMap([path]);
			else this.focusOn(path, 'push');
		});
	}
	/** Draw-to-connect: Add relationship from the first note, with the second chosen or, from empty space, to be chosen. */
	private connect(from: string, to: string | null, at: GraphPosition) {
		const source = this.source?.notes.get(from), target = to ? this.source?.notes.get(to) : null;
		if (!source || to && !target) return;
		if (this.missing(from, source.path) || target && this.missing(to!, target.path)) { new Notice('Both notes must exist to connect them.'); return; }
		const ctx = this.context(source.path);
		if (ctx) openRelationshipDialog(ctx, { ...target ? { counterpart: target.path } : {}, saved: saved => this.adopt(saved, source.path, target ? undefined : at) });
	}
	private toggleFilter() {
		if (this.closeFilter) { this.closeFilter(true); return; }
		const collection = this.collection();
		if (!collection) return;
		const project = this.plugin.getActiveProject(), map = this.openMapDocument();
		const all = this.full() ?? collection;
		const hidden = map ? map.hiddenRelationships.flatMap(id => {
			const relationship = all.relationships.find(r => r.id === id), type = relationship && all.types.find(t => t.id === relationship.typeId);
			return relationship && type ? [{ key: id, title: `${this.title(relationship.source.path)} ${type.label} ${this.title(relationship.target.path)}` }] : [];
		}) : [...this.hidden].map(([key, path]) => ({ key, title: this.title(path) }));
		const close = (focus: boolean) => {
			dispose(); this.closeFilter = undefined; this.filterButton.setAttribute('aria-expanded', 'false');
			if (focus) this.filterButton.focus();
		};
		const dispose = openRelationshipFilter({
			anchor: this.filterButton, host: this.contentEl, applied: this.activeFilter(), defaults: this.defaults(),
			types: collection.types.map(type => ({ type, count: typeInUse(collection, type.id) })),
			loreTypes: [...effectiveLoreTypes(this.plugin.settings, project?.id ?? null), ''],
			scopes: RELATIONSHIP_SCOPES,
			books: project?.seriesId ? orderedSeriesProjects(this.plugin.settings.projects, project.seriesId).map(member => ({ id: member.id, name: member.name })) : null,
			hidden, ...map ? { hiddenTitle: 'Hidden in this map', description: 'Choose which of this map’s notes and connections show. The map keeps its notes; filters only hide them.' } : {},
			unhide: key => {
				if (map) this.editMap(next => { next.hiddenRelationships = key ? next.hiddenRelationships.filter(id => id !== key) : []; }, () => this.refresh());
				else { if (key) this.hidden.delete(key); else this.hidden.clear(); this.draw(); }
			},
			count: filter => this.derive(collection, filter)?.notes.size ?? 0,
			apply: filter => {
				// Former relationships are session state, never saved in a map (D8).
				this.former = !!filter.former; this.projected = null;
				if (map) this.editMap(next => { next.filter = { types: filter.types, loreTypes: filter.loreTypes, scopes: filter.scopes, books: filter.books ?? null }; }, () => this.refresh());
				else { const { former: _former, ...rest } = filter; void _former; this.filter = rest; this.rearrange = true; this.fitNext = true; this.draw(); }
			},
			close,
		});
		this.closeFilter = close;
		this.filterButton.setAttribute('aria-expanded', 'true');
	}
	/** A native rename keeps a shown note in place under its new path (presentation only; a map's own maintenance follows). */
	private renamed(oldPath: string, newPath: string) {
		const move = (path: string) => configuredPathContains(oldPath, path) ? newPath + path.slice(oldPath.length) : path;
		let changed = false;
		for (const notes of [this.included, this.hidden]) for (const [key, path] of [...notes])
			if (move(path) !== path) { notes.delete(key); notes.set(relationshipPathKey(move(path)), move(path)); changed = true; }
		for (const positions of [this.positions, this.mapMoves]) for (const [key, position] of [...positions]) {
			const note = this.source?.notes.get(key);
			if (!note || move(note.path) === note.path) continue;
			const next = relationshipPathKey(move(note.path));
			positions.delete(key); positions.set(next, position);
			if (positions === this.positions && this.placed.delete(key)) this.placed.add(next);
			if (selectedKeys(this.selection).includes(key)) this.selection = selectionOf(selectedKeys(this.selection).map(item => item === key ? next : item));
			changed = true;
		}
		if (this.focusPath && move(this.focusPath) !== this.focusPath) { this.focusPath = move(this.focusPath); changed = true; }
		this.history = this.history.map(move);
		if (changed) this.refresh();
	}
}
