import { Menu, setIcon } from 'obsidian';
import type { AtlasLocalSource } from './maps-atlas-stage';
import { AtlasAuthoring, roadCredit, type AtlasAuthoringHost } from './maps-atlas-authoring';
import { ATLAS_AREA_KINDS, ATLAS_BASEMAPS, ATLAS_LAYERS, ATLAS_ROAD_PROFILES, atlasAreaKm2, emptyAtlas, atlasCameraOf, atlasContinue, atlasFrameOf, atlasLengthKm, atlasRounded, atlasRouteCurrent, atlasSamePlace, type AtlasArea, type AtlasAreaRole, type AtlasBasemap, type AtlasDocument, type AtlasFocus, type AtlasLayer, type AtlasLocation, type AtlasPoint, type AtlasRoadProfile, type AtlasRoute, type AtlasTilt, type AtlasView } from './maps-atlas-model';
import { AtlasJourneyReader, atlasFromPlane, atlasJourneyMap, atlasJourneyPlaces, atlasToPlane, type AtlasJourneyMap } from './maps-atlas-journeys';
import { TravelPlanner } from '../rendering/maps-travel-planner';
import type { PlannedEnd } from '../routes/maps-travel-estimate';
import { ROAD_PROFILE_LABELS, requestRoadCourse } from './maps-atlas-roads';
import type { CheckpointRoads, MapsTimelineOverlay } from '../timeline/maps-timeline-overlay';
import type { MapPoint } from '../maps-model';
import type { TimelineJourney } from '../timeline/maps-timeline-journeys';
import { formatKm, mapMarkerStyle } from '../rendering/maps-presentation';
import { ATLAS_BASEMAP_LABELS, atlasLiveRenderers, ATLAS_WORLD_CAMERA, MapsAtlasStage, type AtlasBasemapChoice, type AtlasPin, type AtlasShape, type AtlasStageStatus } from './maps-atlas-stage';
import { mapsSelect } from '../rendering/maps-select';
import { MapsToolbar, toolbarAnchor } from '../rendering/maps-toolbar';
import { renderRouteTravel, type RouteTravel } from '../routes/maps-route-travel';
import { routeTravelBasis, type TravelDistance } from '../timeline/maps-journey-transportation';
import { bindSearchDropdown } from '../../shared/search-dropdown';

/** The Atlas's Maps workspace: the normal toolbar, inspector and Locations table over a stage that stays mounted while
 * its data changes. Selection, origin and camera belong to this leaf. Only the Location actions write, through the host. */
export interface AtlasLoreFacts { title: string; kind: string; parent: string; population: string; applicable: boolean; missing: boolean; }
export interface AtlasPrimaryMap { mapId: string; label: string; }
/** `saved`: an Atlas file exists, so it holds the basemap choice rather than this leaf. */
export interface AtlasData { locations: readonly AtlasLocation[]; primaries: ReadonlyMap<string, AtlasPrimaryMap>; saved?: boolean; basemap?: AtlasBasemap; areas?: readonly AtlasArea[]; routes?: readonly AtlasRoute[]; views?: readonly AtlasView[]; document?: AtlasDocument; }
export interface AtlasLeafState { camera?: AtlasFocus; selected?: string; origin?: string; fromMap?: string; tilt?: AtlasTilt; basemap?: AtlasBasemapChoice; view?: string; }
/** What the Atlas hands the Timeline overlay. Selection is the workspace's, as on any map. */
export interface AtlasTimelineOptions { selection: { get: () => string; select: (key: string) => void; refresh: () => void }; map: () => AtlasJourneyMap | null; canAssign: () => boolean; journeyActions: (panel: HTMLElement, journey: TimelineJourney) => void; checkpointRoads: CheckpointRoads; }
/** What moving a saved road course would change: other journeys following it now, and authored travel routes saved on it. */
export interface AtlasRouteUsers { journeys: readonly string[]; authored: readonly string[]; }
export interface AtlasHost extends AtlasAuthoringHost {
	/** Whether the online map is on, without asking. */
	connectionAllowed?(): boolean;
	/** On, or turned on now through its disclosure. */
	askConnection?(): Promise<boolean>;
	/** The local map to read, when that's the chosen source. */
	localSource?(): AtlasLocalSource | null;
	/** Saves this view as an area of the local map. */
	saveAreaOffline?(bounds: [number, number, number, number], saving?: () => void): void;
	/** Agrees to one look at the online map in this tab. Records nothing. */
	lookOnline?(): Promise<boolean>;
	/** Cached tiles from a look say where the author looked, so they go when it ends. */
	forgetLook?(): void;
	timeline?(options: AtlasTimelineOptions): { overlay: MapsTimelineOverlay; bind(mapId: string): void };
	/** The leaf's travel estimate for a selected route of this length. Without it, route details show no travel time. */
	routeTravel?(route: string, distance: TravelDistance | null): RouteTravel;
	/** The style a shape's Apply stores along with the Atlas if that also creates it. */
	heldBasemap?(choice: AtlasBasemap | undefined): void;
	removeArea(area: AtlasArea, title: string): void;
	removeRoute(route: AtlasRoute, title: string): void;
	saveView(view: AtlasView): Promise<void>;
	popover(parent: HTMLElement, label: string, icon: string, key: string): { disclosure: HTMLDetailsElement; summary: HTMLElement; body: HTMLElement };
	layoutDetails(panel: HTMLElement): void;
	bindGallery(element: HTMLElement | null, path: string | null): void;
	facts(path: string): AtlasLoreFacts;
	openLore(path: string): void;
	editPopulation?(path: string, anchor: HTMLElement): void;
	changeIcon?(location: AtlasLocation): void;
	resetIcon?(location: AtlasLocation): void;
	removeContent?(kind: 'routes' | 'locations' | 'areas', expected: AtlasDocument): void;
	openPrimaryMap(map: AtlasPrimaryMap): void;
	backToMap(mapId: string): void;
	/** Offers existing Location notes and making a new one. `offer` starts a new note off to suit what it's for. */
	chooseLocation(known: readonly string[], message: string, offer?: { required?: 'Region' | 'Country' | 'Continent'; suggested?: string; name?: string }): Promise<string | null>;
	/** Answers the linked Location's ID, or null having said why not. */
	linkArea(area: AtlasArea, path: string): Promise<string | null>;
	unlinkArea(area: AtlasArea): void;
	place(path: string, focus: AtlasFocus, primary: boolean, firstBasemap?: AtlasBasemap): Promise<AtlasLocation | null>;

	setBasemap(basemap: AtlasBasemap | null): Promise<void>;
	/** A road course through a journey's checkpoints whose route others use: update that route for all, keep it and save another, or cancel. */
	chooseSharedRoute?(route: string, users: AtlasRouteUsers): Promise<'update' | 'new' | null>;
	setPrimary(path: string, primary: boolean): void;
	remove(path: string): void;
	closeLeaf(): void;
}
interface LocateSession { path: string; camera: AtlasFocus | null; closeOnCancel: boolean; primary: boolean; offered: boolean; }
export interface AtlasLocateOptions { closeOnCancel?: boolean; primary?: boolean; }
const STATES: Record<AtlasStageStatus['state'], string> = { idle: 'Hidden', off: 'Online map off', loading: 'Loading basemap', ready: 'Basemap ready', 'basemap-unavailable': 'Basemap unavailable', 'graphics-unavailable': 'Graphics unavailable' };
const LAYER_LABELS: readonly (readonly [AtlasLayer, string, string])[] = [['pins', 'Location pins', 'map-pin'], ['names', 'Location names', 'type'], ['areas', 'Areas', 'pentagon'], ['routes', 'Routes', 'signpost'], ['other-books', 'Other books’ locations', 'book']];
const kindLabel = (kind: string) => { const words = kind.replace(/-/gu, ' '); return words[0]!.toUpperCase() + words.slice(1); };
/** Plan travel's frame where no Atlas is saved yet: a straight line needs only a plane, never a route reader. */
const UNSAVED_PLAN = atlasJourneyMap(emptyAtlas({ kind: 'project', id: '' }));
/** How near a saved route a Plan travel click must be, on screen. */
const PLAN_REACH_PX = 12;
const positionText = ([lng, lat]: readonly [number, number]) => `${Math.abs(lat).toFixed(3)}° ${lat < 0 ? 'S' : 'N'}, ${Math.abs(lng).toFixed(3)}° ${lng < 0 ? 'W' : 'E'}`;

const BASEMAP_CHOICES: Record<AtlasBasemapChoice, { label: string; icon: string }> = { automatic: { label: 'Automatic', icon: 'sun-moon' }, positron: { label: ATLAS_BASEMAP_LABELS.positron, icon: 'sun' }, bright: { label: ATLAS_BASEMAP_LABELS.bright, icon: 'sun' },
	liberty: { label: ATLAS_BASEMAP_LABELS.liberty, icon: 'sun' }, dark: { label: ATLAS_BASEMAP_LABELS.dark, icon: 'moon' }, fiord: { label: ATLAS_BASEMAP_LABELS.fiord, icon: 'moon' }, '3d': { label: ATLAS_BASEMAP_LABELS['3d'], icon: 'box' } };
export class AtlasWorkspace {
	private stage: MapsAtlasStage;
	private data: AtlasData = { locations: [], primaries: new Map() };
	private selected = '';
	private origin = '';
	private readonly fromMap: string;
	private locate: LocateSession | null = null;
	private placing = false;
	private layers = new Set<AtlasLayer>(ATLAS_LAYERS);
	private layerSyncs: (() => void)[] = [];
	private viewId = '';
	private viewName = '';
	private viewsBody: HTMLElement;
	private authoring: AtlasAuthoring;
	private basemap: AtlasBasemapChoice = 'automatic';
	/** Choice writes in flight. Until they land, an arriving refresh mustn't put the controls back. */
	private basemapWrites = 0;
	private viewWrites = 0;
	private journeyMap: AtlasJourneyMap | null = null;
	private timeline: { overlay: MapsTimelineOverlay; bind(mapId: string): void } | null = null;
	private timelineOn = false;
	private timelineMapId = '';
	private timelineButton: HTMLButtonElement;
	private timelineHost: HTMLElement;
	private networkNote: HTMLElement;
	private active = false;
	private askingRoads = false;
	private looking = false;
	private lookBar: HTMLElement;
	private syncBasemap: () => void = () => {};
	private tiltHint: HTMLElement;
	private surface: HTMLElement;
	private details: HTMLElement;
	private list: HTMLElement;
	private readonly bar: MapsToolbar;
	private originGroup: HTMLElement;
	private zoomLabel: HTMLElement;
	private badge: HTMLElement;
	private status: HTMLElement;
	private overlay: HTMLElement;
	private overlayText: HTMLElement;
	private locateBar: HTMLElement;
	private crosshair: HTMLElement;
	private place: HTMLButtonElement | null = null;
	private find: { (): void; refresh(): void; close(): void; dispose(): void };
	/** Plan travel on the Atlas. Ends are kept in longitude and latitude too, since the plane's frame moves as the Atlas grows. */
	private plan: TravelPlanner | null = null;
	private planButton: HTMLButtonElement | null = null;
	private readonly planPlaces = new WeakMap<PlannedEnd, AtlasPoint>();
	private planReader: { map: AtlasJourneyMap; reader: AtlasJourneyReader } | null = null;
	/** The view root, which carries `is-travel-planning` so Timeline lines and markers let clicks through. */
	private readonly viewRoot: HTMLElement;
	constructor(root: HTMLElement, private host: AtlasHost, state: AtlasLeafState) {
		this.viewRoot = root;
		this.selected = state.selected ?? ''; this.origin = state.origin ?? ''; this.fromMap = state.fromMap ?? ''; this.viewId = state.view ?? '';
		const bar = this.bar = new MapsToolbar(root, 'Atlas controls', (parent, text, icon, action, key) => host.iconButton(parent, text, icon, action, key)), identity = bar.identity;
		if (this.fromMap) host.iconButton(bar.place, 'Back to map', 'corner-up-left', () => host.backToMap(this.fromMap), 'atlas-back');
		setIcon(identity.createSpan({ cls: 'saga-maps-icon', attr: { 'aria-hidden': 'true' } }), 'globe');
		identity.createSpan({ text: 'Atlas' });
		this.badge = identity.createSpan({ cls: 'saga-maps-badge', text: 'OSM' });
		host.button(bar.make, 'Add location', () => { void this.addLocation(); }, 'map-pin-plus', 'atlas-add').addClass('saga-maps-primary-action', 'saga-maps-main-action');
		const messages = host.popover(bar.make, 'Messages', 'triangle-alert', 'messages');
		messages.disclosure.addClass('saga-maps-message-control'); messages.body.addClass('saga-maps-messages');
		this.status = messages.body.createDiv({ attr: { role: 'status', 'data-atlas-status': '' } });
		this.networkNote = messages.body.createDiv({ cls: 'saga-maps-muted' });
		this.tiltHint = messages.body.createDiv({ cls: 'saga-maps-muted saga-atlas-hint', text: 'The 3D style shows buildings from zoom 14. Drag with the right mouse button to turn and tilt.' });
		this.viewsBody = host.popover(bar.view, 'Views', 'bookmark', 'views').body;
		const layers = host.popover(bar.view, 'Layers', 'layers', 'layers').body;
		for (const [layer, label, icon] of LAYER_LABELS) this.layerToggle(layers, label, icon, layer);
		this.basemap = state.basemap ?? 'automatic';
		// The same menu as a City's Style: one pressed choice, and the menu stays open to compare them on the map.
		const style = host.popover(bar.view, 'Map style', 'palette', 'atlas-style'), choices: [AtlasBasemapChoice, HTMLElement][] = [];
		for (const choice of ['automatic', ...ATLAS_BASEMAPS] as const) {
			const toggle = host.button(style.body, BASEMAP_CHOICES[choice].label, () => { if (choice !== this.basemap) this.chooseBasemap(choice); }, BASEMAP_CHOICES[choice].icon, `atlas-style:${choice}`);
			toggle.addClass('saga-maps-layer-toggle'); choices.push([choice, toggle]);
			if (choice === 'automatic') { toggle.removeAttribute('aria-label'); toggle.setAttribute('title', 'Liberty while Obsidian is light, Dark while it is dark.'); }
		}
		this.syncBasemap = () => {
			for (const [choice, toggle] of choices) { toggle.setAttribute('aria-pressed', String(choice === this.basemap)); toggle.toggleClass('is-active', choice === this.basemap); }
			const label = `Map style: ${BASEMAP_CHOICES[this.basemap].label}`; style.summary.setAttribute('aria-label', label); style.summary.setAttribute('title', label);
		}; this.syncBasemap();
		this.timelineButton = host.iconButton(bar.view, 'Timeline', 'calendar-range', () => this.toggleTimeline(), 'atlas-timeline'); this.timelineButton.addClass('saga-maps-toggle');
		const newArea: HTMLButtonElement = host.button(bar.edit, 'New area', () => { const box = toolbarAnchor(newArea), menu = new Menu(); this.areaMenuItems(menu); menu.showAtPosition({ x: box.left, y: box.bottom }); }, 'pentagon', 'atlas-new-area');
		newArea.addClass('saga-maps-icon-button'); newArea.setAttribute('aria-haspopup', 'menu');
		const search = bar.search.createDiv('saga-maps-search saga-atlas-find'); setIcon(search.createSpan('saga-maps-icon'), 'search');
		const input = search.createEl('input', { type: 'search', attr: { placeholder: 'Find location…', 'aria-label': 'Find location on the atlas', 'data-maps-focus': 'atlas-find' } });
		this.find = bindSearchDropdown(search, input, 'atlas-find', () => this.rows().map(row => ({ title: row.facts.title, path: row.location.lorePath })), candidate => {
			input.value = ''; const location = this.data.locations.find(item => item.lorePath === candidate.path);
			if (location) { this.select(location.id); this.focusOn(location); }
		}, undefined, true);
		this.originGroup = bar.search.createDiv({ cls: 'saga-maps-control-group saga-atlas-origin' });
		if (host.removeContent) { const trash = host.iconButton(bar.end, 'Remove map content', 'trash-2', () => {
			const doc = this.data.document; if (!doc) return; const menu = new Menu();
			for (const kind of ['routes', 'locations', 'areas'] as const) if (doc[kind]?.length) menu.addItem(item => item.setTitle(`Remove ${kind}`).setIcon('trash-2').onClick(() => host.removeContent?.(kind, doc)));
			const box = toolbarAnchor(trash); menu.showAtPosition({x: box.left, y: box.bottom});
		}, 'atlas-trash'); trash.setAttribute('aria-haspopup', 'menu'); }
		if (host.routeTravel) { this.planButton = host.iconButton(bar.measure, 'Plan travel', 'route', () => { if (this.plan) this.endPlan(); else this.startPlan(); }, 'atlas-travel-plan'); this.planButton.addClass('saga-maps-toggle'); }
		host.iconButton(bar.zoom, 'Zoom out', 'minus', () => this.stage.zoomBy(-1));
		this.zoomLabel = bar.zoom.createSpan('saga-maps-zoom-label');
		host.iconButton(bar.zoom, 'Zoom in', 'plus', () => this.stage.zoomBy(1));
		host.iconButton(bar.zoom, 'Fit', 'maximize', () => this.stage.jump(ATLAS_WORLD_CAMERA));
		const workspace = root.createDiv('saga-maps-workspace'), stage = workspace.createDiv('saga-maps-stage');
		this.details = workspace.createEl('aside', { cls: 'saga-maps-details saga-maps-panel', attr: { 'aria-label': 'Location details' } });
		this.surface = stage.createDiv('saga-atlas-surface');
		this.overlay = this.surface.createDiv({ cls: 'saga-atlas-message is-empty', attr: { role: 'status' } });
		this.overlayText = this.overlay.createSpan();
		host.button(this.overlay, 'Retry', () => this.stage.retry(), 'refresh-cw', 'atlas-retry').addClass('saga-atlas-retry');
		host.button(this.overlay, 'Turn on', () => { void host.askConnection?.(); }, 'globe', 'atlas-connect').addClass('saga-atlas-connect');
		if (host.lookOnline) host.button(this.overlay, 'Find an area online', () => { void this.beginLook(); }, 'search', 'atlas-look').addClass('saga-atlas-look');
		this.locateBar = this.surface.createDiv({ cls: 'saga-atlas-locate', attr: { role: 'group', 'aria-label': 'Locate on the atlas' } });
		this.crosshair = this.surface.createDiv({ cls: 'saga-atlas-crosshair', attr: { 'aria-hidden': 'true' } });
		const areaBar = this.surface.createDiv({ cls: 'saga-atlas-locate is-hidden', attr: { role: 'group', 'aria-label': 'Draw an area' } });
		this.lookBar = this.surface.createDiv({ cls: 'saga-atlas-locate is-hidden', attr: { role: 'group', 'aria-label': 'Find an area online' } });
		this.timelineHost = root.createDiv('saga-atlas-timeline-host');
		this.list = root.createEl('section', { cls: 'saga-maps-locations saga-maps-panel' });
		this.stage = new MapsAtlasStage(this.surface, state.camera ?? ATLAS_WORLD_CAMERA, status => this.present(status));
		this.applySource();
		this.stage.setBasemap(this.basemap); host.heldBasemap?.(state.basemap && state.basemap !== 'automatic' ? state.basemap : undefined); if (state.tilt) this.stage.restoreTilt(state.tilt);
		this.authoring = new AtlasAuthoring({
			stage: this.stage, host, bar: areaBar, blocked: () => !!this.timeline?.overlay.isAssigning || !!this.plan,
			snaps: editing => ({ pins: this.data.locations.flatMap(item => item.focus ? [item.focus.center] : []), vertices: (this.data.routes ?? []).filter(route => route.id !== editing).flatMap(route => route.points) }),
			changed: () => { this.syncLevel(); this.renderDetails(); },
			finished: selected => { this.syncLevel(); this.selected = selected; this.stage.setSelected(selected); this.renderDetails(); this.markList(); },
		});
		this.stage.onPick = (id, at, screen) => { if (this.plan) { if (at) this.planPick(at, screen); return; } if (!this.locate && !this.authoring.active) this.select(id ?? ''); };
		this.stage.onMenu = (id, event, at) => this.menu(id, event, at);
		host.listen(root, 'keydown', event => { if ((event as KeyboardEvent).key !== 'Escape') return; if (this.locate) { event.preventDefault(); this.cancelLocate(); } else if (this.authoring.active) { event.preventDefault(); this.authoring.cancel(); } else if (this.plan) { event.preventDefault(); this.endPlan(); } });
		this.renderOrigin(); this.renderLocate(); this.present(this.stage.current);
	}
	private rows(): { location: AtlasLocation; facts: AtlasLoreFacts }[] {
		return this.data.locations.map(location => ({ location, facts: this.host.facts(location.lorePath) })).sort((a, b) => a.facts.title.localeCompare(b.facts.title, undefined, { numeric: true, sensitivity: 'base' }));
	}
	private selectedRow() { return this.rows().find(row => row.location.id === this.selected); }
	private pins(): AtlasPin[] {
		return this.rows().flatMap(({ location, facts }) => location.focus && (this.layers.has('other-books') || facts.applicable) ? [{ id: location.id, name: facts.title, icon: location.icon ?? mapMarkerStyle({ kind: facts.kind }).icon, center: location.focus.center, muted: !facts.applicable }] : []);
	}
	/** New accepted data: the stage and camera stay; only pins and panels follow. */
	update(data: AtlasData): void {
		this.data = data;
		if (data.saved && !this.basemapWrites) this.showBasemap(data.basemap ?? 'automatic');
		if (data.saved && !this.viewWrites) { const view = this.currentView(); this.showLayers(view ? view.visibleLayers : ATLAS_LAYERS); }
		this.stage.setShapes(this.shapes());
		this.syncJourneys();
		if (this.selected && !this.selected.startsWith('timeline:') && !this.authoring.active && ![...data.locations, ...(data.areas ?? []), ...(data.routes ?? [])].some(item => item.id === this.selected)) this.selected = '';
		if (this.origin && !data.locations.some(item => item.id === this.origin)) this.origin = '';
		// The frame may have moved: Plan travel places its ends again from longitude and latitude, and plans again.
		this.plan?.refresh(end => {
			if (end.kind === 'location') { const location = data.locations.find(item => item.id === end.objectId); return location?.focus ? this.planEnd(location.focus.center, location) : null; }
			const place = this.planPlaces.get(end); return place ? this.planEnd(place) : end;
		});
		this.stage.setPins(this.pins()); this.stage.setSelected(this.selected);
		this.renderOrigin(); this.renderViews(); this.renderDetails(); this.renderList();
	}
	private currentView(): AtlasView | undefined { return this.data.views?.find(view => view.id === this.viewId) ?? this.data.views?.[0]; }
	private locationOf(id: string | undefined) { return id ? this.data.locations.find(item => item.id === id) : undefined; }
	private areaTitle(area: AtlasArea): string { const location = this.locationOf(area.location); return location ? this.host.facts(location.lorePath).title : area.name ?? `${kindLabel(area.kind)} area`; }
	private routeTitle(route: AtlasRoute): string {
		const end = (id: string | undefined) => { const location = this.locationOf(id); return location ? this.host.facts(location.lorePath).title : ''; }, from = end(route.fromLocation), to = end(route.toLocation);
		return from && to ? `${from} – ${to}` : from || to ? `${kindLabel(route.class)} route at ${from || to}` : `${kindLabel(route.class)} route`;
	}
	/** A shape belonging to another book fades with its Location, and goes with it when that layer is off. */
	private shapes(): AtlasShape[] {
		const otherBook = (id: string | undefined) => { const location = this.locationOf(id); return !!location && !this.host.facts(location.lorePath).applicable; }, showOthers = this.layers.has('other-books');
		const areas = (this.data.areas ?? []).filter(area => showOthers || !otherBook(area.location)).map((area): AtlasShape => ({ selects: area.location ?? area.id, polygons: area.polygons, size: atlasAreaKm2(area.polygons), muted: otherBook(area.location) }));
		const routes = (this.data.routes ?? []).map((route): AtlasShape => ({ selects: route.id, points: route.points, class: route.class, roads: !!route.roads, review: !atlasRouteCurrent(this.data, route) }));
		return [...areas, ...routes];
	}
	private renderViews(): void {
		const body = this.viewsBody; this.host.clear(body); body.empty();
		const views = this.data.views ?? [], current = this.currentView();
		if (views.length) {
			const named = mapsSelect(body, views.map(view => [view.id, view.name] as const), current!.id, { 'aria-label': 'Map view', 'data-maps-focus': 'atlas-view' }, (select, sync) => this.host.listen(select, 'change', sync));
			this.host.listen(named, 'change', () => { this.viewId = named.value; const view = this.currentView(); if (view) this.showLayers(view.visibleLayers); });
		}
		body.createDiv({ cls: 'saga-maps-section-label', text: 'Save view' });
		const form = body.createDiv('saga-maps-save-form'), name = form.createEl('input', { value: this.viewName, attr: { placeholder: 'View name', 'aria-label': 'New view name', 'data-maps-focus': 'atlas-view-name' } });
		this.host.listen(name, 'input', () => { this.viewName = name.value; });
		const save = this.host.button(form, 'Save', () => {
			const title = name.value.trim(); if (!title) return;
			const view: AtlasView = { id: `view-${crypto.randomUUID()}`, name: title, visibleLayers: [...this.layers] };
			this.viewName = ''; this.viewId = view.id; this.writeView(view);
		}, 'check', 'atlas-save-view');
		save.disabled = !this.data.saved;
	}
	/** Layer choices belong to the view, shared across tabs. Before an Atlas exists there is nowhere to keep them, so they stay in this tab. */
	private writeView(view: AtlasView): void {
		if (!this.data.saved) return;
		this.viewWrites++;
		void this.host.saveView(view).catch(() => undefined).finally(() => { this.viewWrites--; });
	}
	private showLayers(layers: readonly AtlasLayer[]): void {
		this.layers = new Set(layers);
		for (const sync of this.layerSyncs) sync();
		this.stage.setLayers(this.layers.has('pins'), this.layers.has('names'), this.layers.has('areas'), this.layers.has('routes'));
		this.stage.setPins(this.pins()); this.stage.setShapes(this.shapes());
	}
	/** Settings or another tab turned the online map on or off. */
	connectionChanged(): void { this.applySource(); this.syncJourneys(); this.renderDetails(); }
	private applySource(): void {
		if (this.looking) { this.stage.setSource(true, null); return; }
		const local = this.host.localSource?.() ?? null; this.stage.setSource(!local && (this.host.connectionAllowed?.() ?? false), local);
	}
	private mapAvailable(): boolean { const local = this.host.localSource?.() ?? null; return local ? !local.problem : this.host.connectionAllowed?.() ?? false; }
	/** Whether this tab is showing the online map for a look, or could offer one because it isn't otherwise online. */
	private canLook(): boolean { return !!this.host.lookOnline && !this.looking && (!!this.host.localSource?.() || !(this.host.connectionAllowed?.() ?? false)); }
	/** The online map in this tab alone, to find an area. No setting changes, and a restart or a hidden tab ends it. */
	private async beginLook(): Promise<void> {
		if (!await this.host.lookOnline?.() || this.looking) return;
		this.looking = true; this.applySource(); this.renderLook(); this.renderDetails();
	}
	private endLook(): void {
		if (!this.looking) return;
		this.looking = false; this.applySource(); this.renderLook(); this.renderDetails(); this.host.forgetLook?.();
	}
	private saveView(): void { const bounds = this.stage.viewBounds(); if (bounds) this.host.saveAreaOffline?.(bounds, () => this.endLook()); }
	private renderLook(): void {
		const bar = this.lookBar; this.host.clear(bar); bar.empty(); bar.toggleClass('is-hidden', !this.looking);
		if (!this.looking) return;
		bar.createSpan({ text: 'Showing the online map in this tab only. Frame the area you want.' });
		this.host.button(bar, 'Save this area offline', () => this.saveView(), 'hard-drive-download', 'atlas-look-save').addClass('saga-maps-primary-action');
		this.host.button(bar, 'Finish', () => this.endLook(), 'x', 'atlas-look-end');
	}
	private syncJourneys(): void {
		const document = this.data.saved ? this.data.document : undefined;
		this.journeyMap = document ? atlasJourneyMap(document) : null;
		if (this.journeyMap) this.stage.setPlaneFrame(this.journeyMap.frame);
		if (this.timelineOn) this.timeline?.overlay.mapChanged();
		const connected = this.mapAvailable();
		this.timelineButton.disabled = (!this.journeyMap || !connected) && !this.timelineOn;
		// Planning needs map clicks. A straight line needs no saved Atlas.
		if (this.planButton) this.planButton.disabled = !connected && !this.plan;
		this.timelineButton.setAttribute('title', !connected ? 'The map is off.' : this.journeyMap ? 'Timeline' : 'Place a location first: the timeline needs an atlas to show.');
		if (this.timelineOn && this.timeline && (this.journeyMap?.mapId ?? '') !== this.timelineMapId) { this.timelineMapId = this.journeyMap?.mapId ?? ''; this.timeline.bind(this.timelineMapId); this.mountTimeline(); }
	}
	/** The same Timeline as any map. It reads the Atlas through a plane over the camera, which can't follow perspective, so the map stays level while it's on. */
	private toggleTimeline(): void {
		if (this.timelineOn) {
			this.timelineOn = false; this.timeline?.overlay.disable(); this.stage.onViewport = null;
			if (this.selected.startsWith('timeline:')) this.selected = '';
		} else {
			if (!this.journeyMap || !this.host.timeline || this.locate || this.authoring.active || this.plan) return;
			this.endLook();
			this.timeline ??= this.host.timeline({
				selection: { get: () => this.selected.startsWith('timeline:') ? this.selected.slice(9) : '', select: key => { this.selected = key ? `timeline:${key}` : ''; this.stage.setSelected(''); this.timeline?.overlay.refreshSelection(); this.renderDetails(); this.markList(); }, refresh: () => { if (this.selected.startsWith('timeline:')) this.renderDetails(); } },
				map: () => this.journeyMap, canAssign: () => !this.locate && !this.authoring.active && !this.plan, journeyActions: (panel, journey) => this.journeyActions(panel, journey),
				checkpointRoads: { render: (panel, journey, points, run, busy) => this.checkpointRoads(panel, journey, points, run, busy) },
			});
			this.timelineOn = true; this.timeline.overlay.enabled = true; this.timelineMapId = this.journeyMap.mapId; this.timeline.bind(this.timelineMapId); this.mountTimeline();
		}
		this.timelineButton.setAttribute('aria-pressed', String(this.timelineOn)); this.timelineButton.toggleClass('is-active', this.timelineOn);
		this.syncLevel(); this.renderDetails();
	}
	private mountTimeline(): void {
		const overlay = this.timeline?.overlay; if (!overlay) return;
		overlay.setActive(this.active); overlay.mount(this.timelineHost, this.stage.timelinePlane());
		this.stage.onViewport = () => overlay.refreshViewport();
	}
	/** A journey with no saved route can ask for a real road. The answer becomes an ordinary Atlas route, which this journey and any other then follow; nothing is written to the Event, and playback never asks again. */
	private journeyActions(panel: HTMLElement, journey: TimelineJourney): void {
		const map = this.journeyMap; if (!map) return;
		const used = journey.status === 'routed' && this.data.routes?.some(route => route.roads && journey.edges.some(edge => edge.edgeId.startsWith(`${route.id}-e`)));
		if (used) roadCredit(panel);
		const places = journey.status === 'routed' || journey.status === 'needs-review' ? null : atlasJourneyPlaces(map, journey.from, journey.to);
		if (!places) return;
		const group = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Follow roads' } });
		group.createDiv({ cls: 'saga-maps-section-label', text: 'Follow roads' });
		const status = group.createDiv({ cls: 'saga-maps-muted', text: 'This saves a route on the atlas that this journey will follow. It sends these two places’ coordinates to FOSSGIS’s road router, which logs requests. No names or notes are sent.' });
		for (const profile of ATLAS_ROAD_PROFILES) {
			const button = this.host.button(group, ROAD_PROFILE_LABELS[profile], () => { void this.followRoads(places, profile, status, group); }, profile === 'car' ? 'car' : profile === 'bike' ? 'bike' : 'footprints', `atlas-roads-${profile}`);
			button.disabled = this.askingRoads;
		}
	}
	private async followRoads(places: [AtlasPoint, AtlasPoint], profile: AtlasRoadProfile, status: HTMLElement, group: HTMLElement): Promise<void> {
		if (this.askingRoads) return;
		this.askingRoads = true; status.setText('Asking the road router…');
		for (const button of Array.from(group.querySelectorAll('button'))) button.disabled = true;
		try {
			if (!await this.host.allowRoads()) { status.setText('Online road routing is off, so nothing was sent.'); return; }
			const points = await requestRoadCourse(places, profile, this.host.roadRequest);
			await this.host.saveRoute({ id: `route-${crypto.randomUUID()}`, class: profile === 'car' ? 'primary' : profile === 'bike' ? 'secondary' : 'trail', points, roads: { profile, waypoints: places } }, null);
		} catch (error) {
			status.setText(error instanceof Error ? error.message : 'The road router could not be reached.'); status.addClass('saga-maps-warning');
		} finally {
			this.askingRoads = false;
			for (const button of Array.from(group.querySelectorAll('button'))) button.disabled = false;
		}
	}
	/** The saved road course a journey follows end to end, when it is one road-following route between the journey's own two places. */
	private journeyRoute(journey: TimelineJourney, places: readonly [AtlasPoint, AtlasPoint]): AtlasRoute | null {
		if (journey.status !== 'routed') return null;
		const ids = new Set(journey.edges.map(edge => edge.edgeId.replace(/-e\d+$/u, ''))), route = ids.size === 1 ? this.data.routes?.find(item => ids.has(item.id)) : undefined;
		const waypoints = route?.roads?.waypoints; if (!route || !waypoints?.length) return null;
		const first = waypoints[0]!, last = waypoints.at(-1)!;
		return atlasSamePlace(first, places[0]) && atlasSamePlace(last, places[1]) || atlasSamePlace(first, places[1]) && atlasSamePlace(last, places[0]) ? route : null;
	}
	/** Who a changed course would move: journeys following the route now (other than this one), and every authored travel route saved on it. */
	private routeUsers(route: AtlasRoute, journey: TimelineJourney): AtlasRouteUsers {
		const overlay = this.timeline?.overlay, uses = (edgeId: string) => edgeId.replace(/-e\d+$/u, '') === route.id && edgeId !== route.id;
		const name = (path: string | null | undefined, fallback: string) => path ? path.replace(/\.md$/u, '').split('/').pop() ?? path : fallback;
		const journeys = (overlay?.journeysOnMap() ?? []).filter(other => other.key !== journey.key && other.status === 'routed' && other.edges.some(edge => uses(edge.edgeId)))
			.map(other => `${other.character.name}: ${name(other.source.location?.path, other.source.location?.name ?? '?')} → ${name(other.destination.location?.path, other.destination.location?.name ?? '?')}`);
		const authored = (overlay?.assignmentsOnMap(uses) ?? []).map(row => `${row.character.replace(/^\[\[|\]\]$/gu, '').split('/').pop()?.replace(/\.md$/u, '') ?? row.character} in ${name(row.event, row.event)}`);
		return { journeys, authored };
	}
	/** A journey checkpoint off the saved roads is a spot to route through, as a route-authoring waypoint is. This asks for a road course through
	 * Start → checkpoints → End with the chosen profile and saves it as an ordinary Atlas route, through the same consent, request slot and guarded
	 * write as Follow roads. The draft then reopens with its checkpoints on that course, for the author to Apply or Cancel. */
	private checkpointRoads(panel: HTMLElement, journey: TimelineJourney, points: readonly MapPoint[], run: (task: (current: () => boolean) => Promise<boolean>) => void, busy: boolean): void {
		const map = this.journeyMap, places = map ? atlasJourneyPlaces(map, journey.from, journey.to) : null;
		const group = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Follow roads through checkpoints' } });
		group.createDiv({ cls: 'saga-maps-section-label', text: 'Follow roads through checkpoints' });
		if (!map || !places) { group.createDiv({ cls: 'saga-maps-hint', text: 'Both ends must be Locations placed on the atlas to fetch a road course. Move the checkpoint onto a road instead.' }); return; }
		const own = this.journeyRoute(journey, places), chosen = own?.roads?.profile ?? 'car';
		group.createDiv({ cls: 'saga-maps-muted', text: `Fetches a course from the start through ${points.length === 1 ? 'the checkpoint' : `the ${points.length} checkpoints`} to the end and saves it on the atlas. ${own ? 'It replaces the road course this journey follows, ' + ROAD_PROFILE_LABELS[chosen].toLowerCase() + ', unless other journeys use it. ' : ''}It sends these places’ coordinates to FOSSGIS’s road router, which logs requests. No names or notes are sent.` });
		for (const profile of ATLAS_ROAD_PROFILES) {
			const button = this.host.button(group, ROAD_PROFILE_LABELS[profile], () => run(current => this.fetchThrough(journey, places, points, profile, current)), profile === 'car' ? 'car' : profile === 'bike' ? 'bike' : 'footprints', `atlas-checkpoint-roads-${profile}`);
			button.disabled = busy || this.askingRoads;
			if (profile === chosen) { button.addClass('saga-maps-primary-action'); button.setAttribute('aria-pressed', 'true'); }
		}
	}
	private async fetchThrough(journey: TimelineJourney, places: readonly [AtlasPoint, AtlasPoint], points: readonly MapPoint[], profile: AtlasRoadProfile, current: () => boolean): Promise<boolean> {
		const stale = 'The journey or the atlas changed while asking. Nothing was saved; try again.';
		if (this.askingRoads) throw new Error('A road course is already being fetched.');
		this.askingRoads = true;
		try {
			const map = this.journeyMap; if (!map || !current()) throw new Error(stale);
			if (!await this.host.allowRoads()) throw new Error('Online road routing is off, so nothing was sent.');
			if (!current() || this.journeyMap !== map) throw new Error(stale);
			// Each checkpoint becomes a waypoint, as on a drawn route: kept as an exact vertex of the course, on the copy of the world beside the start.
			let last = places[0][0];
			const middle = points.map(point => { const [lng, lat] = atlasFromPlane(map.frame, point); last = atlasContinue(last, lng); return atlasRounded([last, lat]); });
			const waypoints: AtlasPoint[] = [[...places[0]], ...middle, [...places[1]]];
			const course = await requestRoadCourse(waypoints, profile, this.host.roadRequest);
			if (!current()) throw new Error(stale);
			const own = this.journeyRoute(journey, places);
			let replace = !!own;
			if (own) {
				const users = this.routeUsers(own, journey);
				if (users.journeys.length || users.authored.length) {
					const choice = await this.host.chooseSharedRoute?.(this.routeTitle(own), users) ?? null;
					if (!choice) return false;
					replace = choice === 'update';
					if (!current()) throw new Error(stale);
				}
			}
			const roadClass = (value: AtlasRoadProfile) => value === 'car' ? 'primary' as const : value === 'bike' ? 'secondary' as const : 'trail' as const;
			const route: AtlasRoute = replace && own ? { ...own, class: own.roads?.profile === profile ? own.class : roadClass(profile), points: course, roads: { profile, waypoints } }
				: { id: `route-${crypto.randomUUID()}`, class: roadClass(profile), points: course, roads: { profile, waypoints } };
			if (!await this.host.saveRoute(route, replace && own ? own : null)) return false;
			// Reopen the draft once the refreshed atlas holds this course, with the checkpoints on its waypoints.
			const saved = JSON.stringify(waypoints);
			this.timeline?.overlay.resumeAssignment(journey.key, () => {
				const now = this.journeyMap, held = this.data.routes?.find(item => item.id === route.id);
				return now && held && JSON.stringify(held.roads?.waypoints) === saved ? middle.map(point => atlasToPlane(now.frame, point)) : null;
			});
			return true;
		} finally { this.askingRoads = false; }
	}
	private syncLevel(): void { this.stage.holdPlane(this.timelineOn); this.stage.setLevel(!!this.locate || this.authoring.active || this.timelineOn); this.surface.toggleClass('is-drawing', this.authoring.active); }
	/** Arrives at a Location without touching anything stored. */
	openFrom(path: string): void {
		const location = this.data.locations.find(item => item.lorePath === path); if (!location) return;
		this.origin = location.id; this.select(location.id); this.renderOrigin();
		if (location.focus) this.stage.jump(atlasCameraOf(location.focus));
	}
	state(): AtlasLeafState {
		const camera = this.stage.focusHere() ?? undefined;
		const tilt = this.stage.currentTilt(), held = !this.data.saved && this.basemap !== 'automatic';
		return { ...(camera ? { camera } : {}), ...(tilt ? { tilt } : {}), ...(held ? { basemap: this.basemap } : {}), ...(this.viewId ? { view: this.viewId } : {}), ...(this.selected ? { selected: this.selected } : {}), ...(this.origin ? { origin: this.origin } : {}), ...(this.fromMap ? { fromMap: this.fromMap } : {}) };
	}
	private showBasemap(choice: AtlasBasemapChoice): void {
		this.basemap = choice; this.host.heldBasemap?.(choice === 'automatic' ? undefined : choice); this.stage.setBasemap(choice);
		this.syncBasemap();
	}
	/** Shown at once. Stored on the owner's Atlas, so every leaf follows; before the first placement this leaf holds it, and that placement stores it. */
	private chooseBasemap(choice: AtlasBasemapChoice): void {
		this.showBasemap(choice);
		if (!this.data.saved) return;
		this.basemapWrites++;
		void this.host.setBasemap(choice === 'automatic' ? null : choice).catch(() => false).then(saved => {
			if (--this.basemapWrites === 0 && saved === false) this.showBasemap(this.data.basemap ?? 'automatic');
		});
	}
	holds(path: string): boolean { return this.data.locations.some(item => item.lorePath === path); }
	private select(id: string): void {
		// While planning, choosing a placed Location (the list, Find) sets the end being picked.
		if (this.plan) { const location = this.data.locations.find(item => item.id === id); if (location?.focus) this.plan.pick(this.planEnd(location.focus.center, location)); return; }
		if (id === this.selected) { if (id) this.renderDetails(); return; }
		this.selected = id; this.stage.setSelected(id); this.timeline?.overlay.refreshSelection();
		this.renderDetails(); this.markList();
	}
	private planMap(): AtlasJourneyMap { return this.journeyMap ?? UNSAVED_PLAN; }
	/** A placed Location is a journey's end; anything else is a point. */
	private planEnd(at: AtlasPoint, location?: AtlasLocation): PlannedEnd {
		const frame = this.planMap().frame, place: AtlasPoint = location?.focus ? [...location.focus.center] : [at[0], at[1]];
		// A click means a few screen pixels, whatever the zoom: in the plane's Mercator metres, 512 × 2^zoom pixels span the world.
		const reachMetres = PLAN_REACH_PX * 40075017 / (512 * 2 ** this.stage.zoomNow());
		const end: PlannedEnd = location?.focus ? { kind: 'location', objectId: location.id, name: this.host.facts(location.lorePath).title, point: atlasToPlane(frame, place) } : { kind: 'point', point: atlasToPlane(frame, place), reachMetres };
		this.planPlaces.set(end, place); return end;
	}
	/** A click picks the nearest visible pin within 10 px on screen, else the point itself. */
	private planPick(at: AtlasPoint, screen?: { x: number; y: number }): void {
		let near: AtlasLocation | undefined, best = 10;
		if (screen) for (const pin of this.pins()) {
			const point = this.stage.screenOf(pin.center); if (!point) continue;
			const px = Math.hypot(point.x - screen.x, point.y - screen.y);
			if (px <= best) { best = px; near = this.data.locations.find(item => item.id === pin.id); }
		}
		this.plan?.pick(this.planEnd(at, near));
	}
	/** Starts Plan travel. Refused while locating, drawing or setting a journey's route, as those refuse each other. */
	private startPlan(from?: { at: AtlasPoint; location?: AtlasLocation }): void {
		if (!this.host.routeTravel || this.plan || this.locate || this.authoring.active || this.timeline?.overlay.isAssigning) return;
		this.endLook();
		const plan: TravelPlanner = new TravelPlanner({
			document: () => this.planMap(),
			// Only saved Atlas routes are searched: nothing here asks the road service.
			reader: () => { const map = this.journeyMap; if (!map) return null; if (this.planReader?.map !== map) this.planReader = { map, reader: new AtlasJourneyReader(map) }; return this.planReader.reader; },
			imageReady: () => true,
			travel: distance => this.host.routeTravel!('plan', distance),
			basis: 'atlas',
			button: (parent, text, action, icon, key) => this.host.button(parent, text, action, icon, key),
			listen: (element, type, run) => this.host.listen(element, type, run),
			clear: root => this.host.clear(root),
			changed: () => { if (this.plan === plan) this.showPlan(); },
			close: () => this.endPlan(),
		});
		this.plan = plan; this.viewRoot.addClass('is-travel-planning'); this.timeline?.overlay.setPlanning(true);
		if (from) plan.pick(this.planEnd(from.at, from.location)); else this.showPlan();
	}
	private endPlan(): void { if (!this.plan) return; this.plan = null; this.planReader = null; this.viewRoot.removeClass('is-travel-planning'); this.timeline?.overlay.setPlanning(false); this.showPlan(); }
	/** The preview is the stage's private draft, in longitude and latitude; the inspector follows. */
	private showPlan(): void {
		this.planButton?.toggleClass('is-active', !!this.plan); this.planButton?.setAttribute('aria-pressed', String(!!this.plan));
		const plan = this.plan;
		if (plan) {
			const frame = this.planMap().frame, lngLat = (points: readonly MapPoint[]) => points.map(point => atlasFromPlane(frame, point)), { chosen, others } = plan.preview();
			const ends = [plan.from, plan.to].flatMap(end => { const place = end && this.planPlaces.get(end); return place ? [{ at: place, radius: 6, active: true }] : []; });
			this.stage.setDraft({ polygons: [], lines: [...others.map(points => ({ points: lngLat(points), width: 2, tentative: true })), ...(chosen ? [{ points: lngLat(chosen), width: 4 }] : [])], points: ends });
		} else this.stage.setDraft(null);
		this.renderDetails();
	}
	/** A drawn outline is known ground, so it frames the Location better than a saved viewport does. */
	private focusOn(location: AtlasLocation): void {
		const area = this.data.areas?.find(item => item.location === location.id);
		if (area) this.fit(area.polygons.flatMap(polygon => polygon.outer)); else if (location.focus) this.stage.jump(atlasCameraOf(location.focus));
	}
	private fit(points: readonly AtlasPoint[]): void { this.stage.jump(atlasCameraOf(atlasFrameOf(points))); }
	private layerToggle(parent: HTMLElement, label: string, icon: string, layer: AtlasLayer): void {
		const toggle = this.host.button(parent, label, () => {
			const next = this.layers.has(layer) ? [...this.layers].filter(item => item !== layer) : [...this.layers, layer], view = this.currentView();
			this.showLayers(next);
			this.writeView(view ? { ...view, visibleLayers: next } : { id: this.viewId = `view-${crypto.randomUUID()}`, name: 'Default', visibleLayers: next });
		}, icon);
		const sync = () => { toggle.setAttribute('aria-pressed', String(this.layers.has(layer))); toggle.toggleClass('is-active', this.layers.has(layer)); };
		this.layerSyncs.push(sync); sync();
	}
	private present(status: AtlasStageStatus): void {
		const failed = status.state === 'basemap-unavailable' || status.state === 'graphics-unavailable';
		this.overlayText.setText(status.message); this.overlay.toggleClass('is-empty', !status.message); this.overlay.toggleClass('can-retry', failed); this.overlay.toggleClass('is-off', status.state === 'off' && !status.local); this.overlay.toggleClass('can-look', status.state === 'off');
		this.zoomLabel.setText(`z${status.camera.zoom.toFixed(1)}`);
		this.badge.setText(`${status.local ? 'Local' : 'OSM'} · ${ATLAS_BASEMAP_LABELS[status.basemap]}`);
		this.badge.setAttribute('title', `${status.local ? 'Local OpenStreetMap file' : 'OpenStreetMap basemap'} · ${ATLAS_BASEMAP_LABELS[status.basemap]}`);
		this.networkNote.setText(status.local ? 'The map comes from files on this computer. Nothing is sent.' : 'While this tab is visible and the online map is on, OpenFreeMap and Cloudflare receive your IP address and the areas you view. No notes or map data are sent. Turn it off in Saga’s settings.');
		this.tiltHint.toggleClass('is-hidden', status.basemap !== '3d');
		this.status.setText([STATES[status.state], status.message, status.refused ? `${status.refused} request${status.refused === 1 ? '' : 's'} to other hosts refused` : ''].filter(Boolean).join('. '));
		this.status.setAttribute('data-atlas-live', String(atlasLiveRenderers()));
		// Placing needs to see the ground: a position chosen on a blank map would be a guess.
		if (this.place) this.place.disabled = status.state !== 'ready' || this.placing;
	}
	private renderOrigin(): void {
		const group = this.originGroup; this.host.clear(group); group.empty();
		const location = this.data.locations.find(item => item.id === this.origin);
		group.toggleClass('is-hidden', !location?.focus);
		if (location?.focus) this.host.iconButton(group, `Return to ${this.host.facts(location.lorePath).title}`, 'corner-up-left', () => this.focusOn(location), 'atlas-return');
		this.bar.fit();
	}
	private renderDetails(): void {
		const panel = this.details;
		this.timeline?.overlay.clearDetails(); this.host.clear(panel); panel.empty();
		// Plan travel owns the inspector while it's on, whatever is selected.
		if (this.plan) { this.plan.render(panel); this.host.layoutDetails(panel); return; }
		if (this.selected.startsWith('timeline:') && this.timeline?.overlay.renderDetails(panel, this.selected.slice(9))) { this.host.layoutDetails(panel); return; }
		const row = this.selectedRow(), route = this.data.routes?.find(item => item.id === this.selected), area = this.data.areas?.find(item => item.id === this.selected);
		if (this.authoring.routeDraft) this.authoring.routeDetails(panel);
		else if (route) this.routeDetails(panel, route);
		else if (area) this.areaDetails(panel, area);
		else if (row) this.locationDetails(panel, row.location, row.facts);
		else this.atlasDetails(panel);
		const gallery = panel.querySelector<HTMLElement>('.saga-maps-location-gallery');
		this.host.bindGallery(gallery, gallery?.getAttribute('data-lore-path') ?? null);
		this.host.layoutDetails(panel);
	}
	private fact(facts: HTMLElement, label: string, value: string, icon: string): void {
		const group = facts.createDiv('saga-maps-fact'), term = group.createEl('dt');
		setIcon(term.createSpan('saga-maps-icon'), icon); term.createSpan({ text: label }); group.createEl('dd', { text: value });
	}
	private atlasDetails(panel: HTMLElement): void {
		const identity = panel.createDiv('saga-maps-detail-identity'), heading = identity.createDiv('saga-maps-detail-heading');
		heading.createEl('h2', { text: 'Geographical Atlas' }); heading.createSpan({ cls: 'saga-maps-muted', text: 'One continuous map for this project or series' });
		const placed = this.data.locations.filter(item => item.focus).length, facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
		this.fact(facts, 'Locations', `${placed} placed${this.data.locations.length > placed ? `, ${this.data.locations.length - placed} unplaced` : ''}`, 'map-pin');
		if (this.data.areas?.length) this.fact(facts, 'Areas', String(this.data.areas.length), 'pentagon');
		if (this.data.routes?.length) this.fact(facts, 'Routes', String(this.data.routes.length), 'signpost');
		this.fact(facts, 'Basemap', 'OpenStreetMap data through OpenFreeMap', 'globe');
		if (this.host.saveAreaOffline) {
			const offline = panel.createDiv('saga-maps-detail-actions');
			this.host.button(offline, 'Save this area offline', () => this.saveView(), 'hard-drive-download', 'atlas-save-area').disabled = this.stage.current.state !== 'ready';
			if (this.canLook()) this.host.button(offline, 'Find an area online', () => { void this.beginLook(); }, 'search', 'atlas-look-details');
		}
		if (!this.data.locations.length) panel.createDiv({ cls: 'saga-maps-muted', text: 'Add a location to place it on the atlas. Basemap labels are not locations of yours until you place one.' });
	}
	private detailHeading(panel: HTMLElement, icon: string, title: string, subtitle: string): void {
		const identity = panel.createDiv('saga-maps-detail-identity'); setIcon(identity.createSpan('saga-maps-icon'), icon);
		const heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: title }); heading.createSpan({ cls: 'saga-maps-muted', text: subtitle });
		this.host.iconButton(identity, 'Close details', 'x', () => this.select(''), 'atlas-close-details');
	}
	private routeDetails(panel: HTMLElement, route: AtlasRoute): void {
		this.detailHeading(panel, 'signpost', this.routeTitle(route), `${kindLabel(route.class)} route`);
		const list = panel.createEl('dl', { cls: 'saga-maps-facts' });
		this.fact(list, 'Length', `About ${formatKm(atlasLengthKm(route.points))}, on a sphere`, 'ruler');
		this.fact(list, 'Course', route.roads ? `Follows roads, ${ROAD_PROFILE_LABELS[route.roads.profile].toLowerCase()}` : 'Drawn by hand', 'route');
		if (!atlasRouteCurrent(this.data, route)) panel.createDiv({ cls: 'saga-maps-warning', text: 'A Location at one end of this route has moved or been unplaced. The route stays as drawn. Edit and apply it after reviewing.' });
		if (route.roads) { roadCredit(panel); panel.createDiv({ cls: 'saga-maps-muted', text: 'This is today’s road network, and it is saved as it was when you applied it. It stays yours to edit.' }); }
		const travel = this.host.routeTravel?.(route.id, { km: atlasLengthKm(route.points), basis: routeTravelBasis(1, 'atlas'), straight: false, approximate: false });
		if (travel) renderRouteTravel(panel, travel, this.host);
		const actions = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Route actions' } });
		actions.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
		this.host.button(actions, 'Focus route', () => this.fit(route.points), 'scan', 'atlas-focus-route');
		this.host.button(actions, 'Edit route', () => this.authoring.beginRoute(undefined, route), 'pencil', 'atlas-edit-route');
		this.host.button(actions, 'Remove route', () => this.host.removeRoute(route, this.routeTitle(route)), 'trash-2', 'atlas-remove-route');
	}
	private areaFacts(list: HTMLElement, area: AtlasArea): void { this.fact(list, 'Area', `About ${Math.round(atlasAreaKm2(area.polygons)).toLocaleString()} km², on a sphere`, 'pentagon'); }
	private areaDetails(panel: HTMLElement, area: AtlasArea): void {
		this.detailHeading(panel, 'pentagon', this.areaTitle(area), `${kindLabel(area.kind)}, ${area.role} area`);
		this.areaFacts(panel.createEl('dl', { cls: 'saga-maps-facts' }), area);
		const actions = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Area actions' } });
		actions.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
		this.host.button(actions, 'Focus area', () => this.fit(area.polygons.flatMap(polygon => polygon.outer)), 'scan', 'atlas-focus-area');
		this.areaActions(actions, area);
	}
	private areaActions(actions: HTMLElement, area: AtlasArea): void {
		this.host.button(actions, 'Edit area', () => this.authoring.beginArea({ id: area.id, role: area.role, kind: area.kind, title: this.areaTitle(area), original: area, ...(area.location ? { location: area.location } : {}) }), 'brush', 'atlas-edit-area');
		if (area.location) this.host.button(actions, 'Unlink location', () => this.host.unlinkArea(area), 'unlink', 'atlas-unlink-area');
		else this.host.button(actions, 'Link location', () => { void this.linkArea(area); }, 'link', 'atlas-link-area');
		this.host.button(actions, 'Remove area', () => this.host.removeArea(area, this.areaTitle(area)), 'trash-2', 'atlas-remove-area');
	}
	/** Link or create, from one picker. Notes that already have an area aren't offered, since a Location has one outline. */
	private async linkArea(area: AtlasArea): Promise<void> {
		const outlined = this.data.locations.filter(item => this.data.areas?.some(other => other.location === item.id)).map(item => item.lorePath), kind = kindLabel(area.kind);
		const path = await this.host.chooseLocation(outlined, 'Choose the Location this area outlines, or create a new one.', { ...(area.role === 'administrative' ? { required: kind as 'Region' | 'Country' | 'Continent' } : { suggested: kind }), ...(area.name ? { name: area.name } : {}) });
		if (!path) return;
		const id = await this.host.linkArea(area, path);
		if (id) { this.selected = id; this.stage.setSelected(id); this.renderDetails(); this.markList(); }
	}
	/** An outline for this Location. Its Kind comes from Lore, and a Kind no area can have (a City, a Village) is simply not offered one. */
	private locationArea(location: AtlasLocation, facts: AtlasLoreFacts): { role: AtlasAreaRole; kind: string } | null {
		const kind = facts.kind.toLowerCase().replace(/\s+/gu, '-');
		if ((ATLAS_AREA_KINDS.administrative as readonly string[]).includes(kind)) return { role: 'administrative', kind };
		return (ATLAS_AREA_KINDS.semantic as readonly string[]).includes(kind) ? { role: 'semantic', kind } : null;
	}
	private areaMenuItems(menu: Menu): void {
		for (const role of ['administrative', 'semantic'] as const) for (const kind of ATLAS_AREA_KINDS[role]) {
			menu.addItem(item => item.setTitle(role === 'administrative' ? `Administrative area (${kindLabel(kind)})` : `Semantic area: ${kindLabel(kind).toLowerCase()}`).setIcon(role === 'administrative' ? 'layout-grid' : 'brush').onClick(() => { if (!this.locate) this.authoring.beginArea({ id: `area-${crypto.randomUUID()}`, role, kind, title: `New ${kindLabel(kind).toLowerCase()} area`, original: null }); }));
		}
	}
	private locationDetails(panel: HTMLElement, location: AtlasLocation, facts: AtlasLoreFacts): void {
		const identity = panel.createDiv('saga-maps-detail-identity');
		identity.createSpan({ cls: 'saga-maps-location-dot is-selected', attr: { 'aria-hidden': 'true' } });
		const heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: facts.title });
		heading.createSpan({ cls: 'saga-maps-muted', text: facts.kind || 'Location' });
		this.host.iconButton(identity, 'Close details', 'x', () => this.select(''), 'atlas-close-details');
		if (!facts.missing) panel.createDiv({ cls: 'saga-maps-location-gallery', attr: { 'data-lore-path': location.lorePath } });
		const navigation = panel.createDiv('saga-maps-detail-primary saga-maps-detail-navigation'), map = this.data.primaries.get(location.lorePath);
		if (map && !location.primary) this.host.button(navigation, 'Open primary map', () => this.host.openPrimaryMap(map), 'map', 'atlas-open-primary').addClass('saga-maps-primary-action');
		if (!facts.missing) this.host.button(navigation, 'Open lore', () => this.host.openLore(location.lorePath), 'file-text', 'atlas-open-lore').addClass(map && !location.primary ? 'saga-maps-secondary-action' : 'saga-maps-primary-action');
		const list = panel.createEl('dl', { cls: 'saga-maps-facts' });
		this.fact(list, 'Placement', location.focus ? 'Placed' : 'Unplaced', 'map-pin');
		const area = this.data.areas?.find(item => item.location === location.id); if (area) this.areaFacts(list, area);
		if (location.focus) { this.fact(list, 'Position', positionText(location.focus.center), 'locate-fixed'); this.fact(list, 'Focus', location.focus.bounds ? `Saved view at z${location.focus.zoom.toFixed(1)}` : `z${location.focus.zoom.toFixed(1)}`, 'scan'); }
		this.fact(list, 'Primary map', location.primary ? 'This atlas' : map ? map.label : 'None', 'map');
		if (location.primary && map) this.fact(list, 'Own map', `${map.label}, kept but not in use`, 'archive');
		if (facts.parent) this.fact(list, 'Parent', facts.parent, 'corner-left-up');
		this.fact(list, 'Population', facts.population || 'Not set', 'users');
		if (!facts.missing && this.host.editPopulation) { const value = list.lastElementChild?.querySelector('dd'); if (value) { value.addClass('saga-maps-editable-fact'); const pen = this.host.iconButton(value, 'Edit population', 'pencil', () => this.host.editPopulation?.(location.lorePath, pen), 'atlas-population'); } }
		if (!facts.applicable && !facts.missing) this.fact(list, 'Book', 'Not in the active book', 'book');
		if (facts.missing) panel.createDiv({ cls: 'saga-maps-warning', text: 'This Location’s note is missing. Its position is kept; nothing is reassigned to another note.' });
		const actions = panel.createDiv({ cls: 'saga-maps-detail-actions', attr: { role: 'group', 'aria-label': 'Atlas actions' } });
		actions.createDiv({ cls: 'saga-maps-section-label', text: 'Actions' });
		if (location.focus) this.host.button(actions, 'Focus location', () => this.focusOn(location), 'scan', 'atlas-focus');
		if (!facts.missing) {
			this.host.button(actions, location.focus ? 'Move on atlas' : 'Locate on atlas', () => this.beginLocate(location.lorePath), 'locate-fixed', 'atlas-move');
			this.host.button(actions, location.primary ? 'Stop using as primary map' : 'Use as primary map', () => this.host.setPrimary(location.lorePath, !location.primary), location.primary ? 'star-off' : 'star', 'atlas-primary');
			if (this.host.changeIcon) { const more = this.host.popover(actions, 'More actions', 'ellipsis', 'atlas-more-actions'); this.host.button(more.body, 'Change icon', () => this.host.changeIcon?.(location), 'shapes', 'atlas-change-icon'); if (location.icon) this.host.button(more.body, 'Use default icon', () => this.host.resetIcon?.(location), 'rotate-ccw', 'atlas-default-icon'); }
			if (location.focus) this.host.button(actions, 'Add new route', () => this.authoring.beginRoute(location.focus!.center), 'signpost', 'atlas-add-route');
			const outline = this.locationArea(location, facts);
			if (area) this.areaActions(actions, area);
			else if (outline) this.host.button(actions, 'Draw area', () => this.authoring.beginArea({ id: `area-${crypto.randomUUID()}`, ...outline, title: facts.title, location: location.id, original: null }), 'brush', 'atlas-draw-area');
		}
		this.host.button(actions, 'Remove from atlas', () => this.host.remove(location.lorePath), 'x', 'atlas-remove');
	}
	private renderList(): void {
		const panel = this.list; this.host.clear(panel); panel.empty();
		const rows = this.rows(), header = panel.createDiv('saga-maps-panel-header');
		setIcon(header.createSpan('saga-maps-icon'), 'list'); header.createEl('h3', { text: 'Locations on the atlas' }); header.createSpan({ cls: 'saga-maps-count', attr: { role: 'status' }, text: `(${rows.length})` });
		const table = panel.createDiv('saga-maps-table-scroll').createEl('table', { cls: 'saga-maps-table', attr: { 'aria-label': 'Locations on the atlas' } }), head = table.createEl('thead').createEl('tr');
		for (const label of ['Name', 'Kind', 'Parent', 'Placement', 'Population', 'Position', 'Actions']) head.createEl('th', { text: label, cls: label === 'Actions' ? 'saga-maps-actions-column' : '', attr: { scope: 'col' } });
		const body = table.createEl('tbody');
		for (const { location, facts } of rows) {
			const tr = body.createEl('tr', { cls: location.id === this.selected ? 'is-selected' : '', attr: { 'data-atlas-row': location.id } }), name = tr.createEl('td');
			const button = this.host.button(name, facts.title, () => { this.select(location.id); this.focusOn(location); }, undefined, `atlas-row-${location.id}`);
			button.setAttribute('aria-pressed', String(location.id === this.selected));
			tr.createEl('td', { text: facts.kind }); tr.createEl('td', { text: facts.parent }); tr.createEl('td', { text: location.focus ? 'Placed' : 'Unplaced' });
			tr.createEl('td', { text: facts.population }); tr.createEl('td', { text: location.focus ? positionText(location.focus.center) : '' });
			const actions = tr.createEl('td', { cls: 'saga-maps-actions-column' }).createDiv('saga-maps-row-actions'), map = this.data.primaries.get(location.lorePath);
			this.host.iconButton(actions, 'Location details', 'panel-right', () => this.select(location.id));
			if (map && !location.primary) this.host.iconButton(actions, 'Open primary map', 'map', () => this.host.openPrimaryMap(map));
			if (!facts.missing) {
				this.host.iconButton(actions, 'Open lore', 'file-text', () => this.host.openLore(location.lorePath));
				this.host.iconButton(actions, location.primary ? 'Stop using as primary map' : 'Use as primary map', location.primary ? 'star-off' : 'star', () => this.host.setPrimary(location.lorePath, !location.primary));
				if (this.host.changeIcon) this.host.iconButton(actions, 'Change icon', 'shapes', () => this.host.changeIcon?.(location));
			}
			this.host.iconButton(actions, 'Remove from atlas', 'x', () => this.host.remove(location.lorePath)).addClass('saga-maps-remove-location');
		}
		// Shapes of their own are reachable here too, because a canvas can't be tabbed through.
		const shapeRow = (id: string, title: string, kind: string, placement: string, frame: () => void) => {
			const tr = body.createEl('tr', { cls: id === this.selected ? 'is-selected' : '', attr: { 'data-atlas-row': id } });
			const button = this.host.button(tr.createEl('td'), title, () => { this.select(id); frame(); }, undefined, `atlas-row-${id}`); button.setAttribute('aria-pressed', String(id === this.selected));
			tr.createEl('td', { text: kind }); tr.createEl('td'); tr.createEl('td', { text: placement }); tr.createEl('td'); tr.createEl('td');
		};
		for (const area of this.data.areas ?? []) if (!area.location) shapeRow(area.id, this.areaTitle(area), `${kindLabel(area.kind)} area`, 'Drawn', () => this.fit(area.polygons.flatMap(polygon => polygon.outer)));
		for (const route of this.data.routes ?? []) shapeRow(route.id, this.routeTitle(route), `${kindLabel(route.class)} route`, route.roads ? 'Follows roads' : 'Drawn', () => this.fit(route.points));
	}
	private markList(): void {
		for (const row of Array.from(this.list.querySelectorAll<HTMLElement>('[data-atlas-row]'))) {
			const selected = row.getAttribute('data-atlas-row') === this.selected; row.toggleClass('is-selected', selected);
			row.querySelector('button')?.setAttribute('aria-pressed', String(selected));
		}
	}
	private menu(id: string | null, event: MouseEvent, at: AtlasPoint): void {
		if (this.locate || this.authoring.active || this.plan) return;
		const menu = new Menu(), row = id ? this.rows().find(item => item.location.id === id) : null, route = this.data.routes?.find(item => item.id === id), area = this.data.areas?.find(item => item.id === id);
		if (route) {
			this.select(route.id);
			menu.addItem(item => item.setTitle('Edit route').setIcon('pencil').onClick(() => this.authoring.beginRoute(undefined, route)));
			menu.addItem(item => item.setTitle('Remove route').setIcon('trash-2').onClick(() => this.host.removeRoute(route, this.routeTitle(route))));
			menu.showAtMouseEvent(event); return;
		}
		if (area) {
			this.select(area.id);
			menu.addItem(item => item.setTitle('Edit area').setIcon('brush').onClick(() => this.authoring.beginArea({ id: area.id, role: area.role, kind: area.kind, title: this.areaTitle(area), original: area })));
			menu.addItem(item => item.setTitle('Link location').setIcon('link').onClick(() => { void this.linkArea(area); }));
			menu.addItem(item => item.setTitle('Remove area').setIcon('trash-2').onClick(() => this.host.removeArea(area, this.areaTitle(area))));
			menu.showAtMouseEvent(event); return;
		}
		if (row) {
			this.select(row.location.id);
			const map = this.data.primaries.get(row.location.lorePath);
			menu.addItem(item => item.setTitle('Focus location').setIcon('scan').onClick(() => this.focusOn(row.location)));
			if (map && !row.location.primary) menu.addItem(item => item.setTitle('Open primary map').setIcon('map').onClick(() => this.host.openPrimaryMap(map)));
			if (!row.facts.missing) {
				menu.addItem(item => item.setTitle('Open lore').setIcon('file-text').onClick(() => this.host.openLore(row.location.lorePath)));
				menu.addItem(item => item.setTitle('Move on atlas').setIcon('locate-fixed').onClick(() => this.beginLocate(row.location.lorePath)));
			}
			if (row.location.focus) menu.addItem(item => item.setTitle('Add new route').setIcon('signpost').onClick(() => this.authoring.beginRoute(row.location.focus!.center)));
			if (row.location.focus && this.host.routeTravel) menu.addItem(item => item.setTitle('Plan travel from here').setIcon('route').onClick(() => this.startPlan({ at: row.location.focus!.center, location: row.location })));
			menu.addItem(item => item.setTitle('Remove from atlas').setIcon('x').onClick(() => this.host.remove(row.location.lorePath)));
		} else {
			menu.addItem(item => item.setTitle('Add location').setIcon('map-pin-plus').onClick(() => { void this.addLocation(); }));
			menu.addItem(item => item.setTitle('Add new route').setIcon('signpost').onClick(() => this.authoring.beginRoute(atlasRounded(at))));
			if (this.host.routeTravel) menu.addItem(item => item.setTitle('Plan travel from here').setIcon('route').onClick(() => this.startPlan({ at })));
			this.areaMenuItems(menu);
		}
		menu.showAtMouseEvent(event);
	}
	private async addLocation(): Promise<void> {
		const path = await this.host.chooseLocation(this.data.locations.filter(item => item.focus).map(item => item.lorePath), 'Choose location Lore to place on the atlas, or create a new one.');
		if (path) this.beginLocate(path);
	}
	/** Nothing is written until Place here. Panning, zooming and Cancel change nothing stored. */
	beginLocate(path: string, { closeOnCancel = false, primary }: AtlasLocateOptions = {}): void {
		if (this.authoring.active || this.timeline?.overlay.isAssigning || this.plan) return;
		const existing = this.data.locations.find(item => item.lorePath === path), hasOwn = this.data.primaries.has(path);
		// A Location with its own map only becomes Atlas-primary by choosing that deliberately, with its warning.
		this.locate = { path, camera: this.stage.focusHere(), closeOnCancel, offered: primary === undefined && !hasOwn, primary: primary ?? (existing ? existing.primary : !hasOwn) };
		this.renderLocate();
		if (existing?.focus) this.stage.jump(atlasCameraOf(existing.focus));
	}
	private cancelLocate(): void {
		const session = this.locate; if (!session) return;
		if (session.closeOnCancel) { this.host.closeLeaf(); return; }
		this.locate = null;
		this.renderLocate();
		if (session.camera) this.stage.jump(atlasCameraOf(session.camera));
	}
	private renderLocate(): void {
		const bar = this.locateBar, session = this.locate; this.host.clear(bar); bar.empty(); this.place = null;
		bar.toggleClass('is-hidden', !session); this.crosshair.toggleClass('is-hidden', !session); this.surface.toggleClass('is-locating', !!session);
		this.syncLevel();
		if (!session) return;
		bar.createSpan({ text: `Frame ${this.host.facts(session.path).title} under the crosshair.` });
		if (session.offered) {
			const label = bar.createEl('label', { cls: 'saga-atlas-primary', text: 'Primary map' }), box = label.createEl('input', { attr: { type: 'checkbox' } });
			box.checked = session.primary; this.host.listen(box, 'change', () => { session.primary = box.checked; });
		}
		this.place = this.host.button(bar, 'Place here', () => {
			const focus = this.stage.focusHere(); if (!focus || this.placing) return;
			this.placing = true; this.present(this.stage.current);
			void this.host.place(session.path, focus, session.primary, this.basemap === 'automatic' ? undefined : this.basemap).then(location => {
				if (location && this.locate === session) { this.locate = null; this.renderLocate(); if (location) { this.selected = location.id; this.stage.setSelected(location.id); this.renderDetails(); this.markList(); } }
			}).finally(() => { this.placing = false; this.present(this.stage.current); });
		}, 'check', 'atlas-place');
		this.place.addClass('saga-maps-primary-action');
		this.host.button(bar, 'Cancel', () => this.cancelLocate(), 'x', 'atlas-cancel');
		this.present(this.stage.current);
	}
	setActive(active: boolean): void { if (!active) { this.endLook(); this.endPlan(); } this.active = active; this.stage.setActive(active); this.timeline?.overlay.setActive(active); }
	themeChanged(): void { this.stage.themeChanged(); }
	dispose(): void { this.plan = null; this.planReader = null; this.viewRoot.removeClass('is-travel-planning'); if (this.looking) this.host.forgetLook?.(); this.find.dispose(); this.bar.dispose(); this.authoring.dispose(); this.timeline?.overlay.dispose(); this.stage.dispose(); this.host.bindGallery(null, null); }
}
