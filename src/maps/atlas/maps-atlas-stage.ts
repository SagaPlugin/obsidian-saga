import { getIcon } from 'obsidian';
import type { ExpressionSpecification, GeoJSONSource, LngLatBoundsLike, Map as MapLibreMap, MapOptions } from 'maplibre-gl';
import { ATLAS_MAX_PITCH, ATLAS_MAX_ZOOM, atlasFocusFromCamera, type AtlasBasemap, type AtlasFocus, type AtlasPoint, type AtlasPolygon, type AtlasTilt } from './maps-atlas-model';
import type { AtlasPlaneFrame } from './maps-atlas-journeys';
import { ROAD_CREDIT_HTML } from './maps-atlas-roads';
import type { RouteClass } from '../routes/maps-routes';

/** The one place Saga touches MapLibre. The library is bundled and evaluated on first use, so a vault that
 * never shows an Atlas runs none of it and makes no request. It stays free of Saga documents: the basemap is
 * pictures of OSM data, never Saga geography. */
export const ATLAS_PROVIDER_ORIGIN = 'https://tiles.openfreemap.org';
/** How the renderer asks for a local map's files. In local mode this is the only thing it may ask for. */
export const ATLAS_LOCAL_PROTOCOL = 'saga-atlas';
/** A local map, as the renderer needs it. The stage knows nothing of files. */
export interface AtlasLocalSource {
	readonly problem: string;
	style(basemap: AtlasBasemap): Record<string, unknown> | null;
	read(url: string): Promise<ArrayBuffer | null>;
}
const styleUrl = (name: string) => `${ATLAS_PROVIDER_ORIGIN}/styles/${name}`;
/** The provider hosts no 3D style: its own 3D button is Liberty, whose buildings rise from zoom 14, with the camera tilted. */
export const ATLAS_STYLES: Record<AtlasBasemap, string> = { positron: styleUrl('positron'), bright: styleUrl('bright'), liberty: styleUrl('liberty'), dark: styleUrl('dark'), fiord: styleUrl('fiord'), '3d': styleUrl('liberty') };
export const ATLAS_BASEMAP_LABELS: Record<AtlasBasemap, string> = { positron: 'Positron', bright: 'Bright', liberty: 'Liberty', dark: 'Dark', fiord: 'Fiord', '3d': '3D' };
/** Saga's pins take their ink from the picture beneath them, not from Obsidian's theme. */
const DARK_BASEMAPS: readonly AtlasBasemap[] = ['dark', 'fiord'];
export type AtlasTheme = 'light' | 'dark';
/** What the dropdown offers: a style, or following the Obsidian theme. */
export type AtlasBasemapChoice = AtlasBasemap | 'automatic';
export const atlasBasemapOf = (choice: AtlasBasemapChoice, theme: AtlasTheme): AtlasBasemap => choice !== 'automatic' ? choice : theme === 'dark' ? 'dark' : 'liberty';
const OPENING_TILT: AtlasTilt = { pitch: ATLAS_MAX_PITCH, bearing: 0 };
export interface AtlasCamera { center: [number, number]; zoom: number; bounds?: [number, number, number, number]; }
/** One Saga-owned point. Drawn over the basemap and owned by Saga, never read back from it. */
export interface AtlasPin { icon?: string; id: string; name: string; center: [number, number]; muted?: boolean; }
/** One authored shape to draw. `selects` is what a click on it selects: an area outlining a Location selects that Location. */
export type AtlasShape = { selects: string; muted?: boolean; review?: boolean } & ({ polygons: readonly AtlasPolygon[]; size: number } | { points: readonly AtlasPoint[]; class: RouteClass; roads?: boolean });
export interface AtlasDraftShapes { polygons: readonly AtlasPolygon[]; lines: readonly { points: readonly AtlasPoint[]; width?: number; tentative?: boolean }[]; points: readonly { at: AtlasPoint; radius: number; active?: boolean; ring?: boolean }[]; }
/** A pointer position over the map, in both of the terms a gesture needs. */
export interface AtlasGesturePoint { lng: number; lat: number; x: number; y: number; }
export interface AtlasGestures { down(point: AtlasGesturePoint): void; move(point: AtlasGesturePoint, held: boolean): void; up(point: AtlasGesturePoint): void; }
export const ATLAS_WORLD_CAMERA: AtlasCamera = { center: [0, 20], zoom: 1 };
/** A refused request reaches no server: the renderer's fetch fails locally and reports an ordinary load error. */
const REFUSED_REQUEST = 'about:blank';

/** A remote style can name any host. Only the provider itself is ever contacted. */
export function atlasRequestAllowed(url: string): boolean {
	try { return new URL(url).origin === ATLAS_PROVIDER_ORIGIN; } catch { return false; }
}
/** The renderer takes a date-line crossing as an east past 180. */
export function atlasRendererBounds([west, south, east, north]: readonly [number, number, number, number]): LngLatBoundsLike {
	return [[west, south], [west > east ? east + 360 : east, north]];
}
const PIN_ICONS = 'saga-atlas-pin-icons', PIN_SOURCE = 'saga-atlas-pins', PIN_POINTS = 'saga-atlas-pin-points', PIN_NAMES = 'saga-atlas-pin-names', PIN_SELECTED = 'saga-atlas-pin-selected';
const SHAPE_SOURCE = 'saga-atlas-shapes', AREA_FILL = 'saga-atlas-area-fill', AREA_LINE = 'saga-atlas-area-line', AREA_SELECTED = 'saga-atlas-area-selected', ROUTE_HALO = 'saga-atlas-route-halo', ROUTE_INK = 'saga-atlas-route-ink', ROUTE_TRAIL = 'saga-atlas-route-trail', ROUTE_SELECTED = 'saga-atlas-route-selected';
const AREA_LAYERS = [AREA_FILL, AREA_LINE, AREA_SELECTED], ROUTE_LAYERS = [ROUTE_SELECTED, ROUTE_HALO, ROUTE_INK, ROUTE_TRAIL];
const CREDIT_SOURCE = 'saga-atlas-road-credit', CREDIT_LAYER = 'saga-atlas-road-credit-line', DRAFT_SOURCE = 'saga-atlas-draft', DRAFT_FILL = 'saga-atlas-draft-fill', DRAFT_LINE = 'saga-atlas-draft-line', DRAFT_DASHED = 'saga-atlas-draft-dashed', DRAFT_POINTS = 'saga-atlas-draft-points';
const closedRing = (ring: readonly AtlasPoint[]) => [...ring, ring[0]!];
const polygonRings = (polygons: readonly AtlasPolygon[]) => polygons.map(polygon => [closedRing(polygon.outer), ...polygon.holes.map(closedRing)]);
/** Pixels around a click still counting as the pin: its 6 px radius and stroke, plus a little forgiveness. */
const PIN_REACH = 5;
export function atlasThemeOf(document: Document): AtlasTheme { return document.body.classList.contains('theme-dark') ? 'dark' : 'light'; }

/** `off`: the author hasn't turned the online map on, so nothing loads and nothing is requested. */
/** The tiles MapLibre kept in the browser's cache say where the author has looked, so they don't outlive the connection. */
export async function clearAtlasTileCache(store: Pick<CacheStorage, 'keys' | 'delete'> | undefined = window.caches): Promise<void> {
	if (!store) return;
	for (const name of await store.keys()) if (/maplibre|mapbox/iu.test(name)) await store.delete(name);
}
export type AtlasStageState = 'idle' | 'off' | 'loading' | 'ready' | 'basemap-unavailable' | 'graphics-unavailable';
export interface AtlasStageStatus {
	state: AtlasStageState;
	message: string;
	theme: AtlasTheme;
	basemap: AtlasBasemap;
	camera: AtlasCamera;
	/** Reading a local map rather than the provider's. */
	local: boolean;
	/** Requests this leaf sent to the provider and refused to send anywhere else. Reset per renderer. */
	requests: number;
	refused: number;
	tileErrors: number;
	graphics: string;
}

type AtlasRendererModule = Pick<typeof import('maplibre-gl'), 'Map' | 'AttributionControl' | 'getWorkerUrl' | 'getGlobalDispatcher' | 'addProtocol'>;
/** The renderer's protocol handler is global, and every leaf shows the one local folder. */
let localFiles: AtlasLocalSource | null = null;
function serveLocalFiles(renderer: AtlasRendererModule): void {
	renderer.addProtocol(ATLAS_LOCAL_PROTOCOL, async params => {
		const data = await localFiles?.read(params.url); if (!data) throw new Error('This isn’t in the local map folder.');
		return { data: params.type === 'json' ? JSON.parse(new TextDecoder().decode(data)) as unknown : params.type === 'string' ? new TextDecoder().decode(data) : data };
	});
}
export interface AtlasRendererAssets { renderer: AtlasRendererModule; css: string; }

let assets: Promise<AtlasRendererAssets> | null = null, loadedRenderer: AtlasRendererModule | null = null, workerUrl = '', rendererUsed = false, released = false;
async function loadAtlasAssets(): Promise<AtlasRendererAssets> {
	const [renderer, css] = await Promise.all([import('maplibre-gl'), import('maplibre-gl/dist/maplibre-gl.css')]);
	// Evaluating the bundle allocates the worker's Blob URL. New pools need it for as long as the plugin lives.
	const url = renderer.getWorkerUrl();
	if (released) { if (url.startsWith('blob:')) URL.revokeObjectURL(url); throw new Error('Saga is unloading.'); }
	workerUrl = url; loadedRenderer = renderer;
	return { renderer, css: css.default };
}
const sharedAssets = (): Promise<AtlasRendererAssets> => assets ??= loadAtlasAssets().catch(error => { assets = null; throw error; });
/** Plugin unload, after every leaf has released its renderer. MapLibre's global dispatcher holds the shared worker for the
 * library's whole life and can't serve a later map once removed, so one idle worker outlives the last Atlas until here. */
export function releaseAtlasRenderer(): void {
	released = true; assets = null; localFiles = null;
	if (loadedRenderer && rendererUsed) loadedRenderer.getGlobalDispatcher().remove();
	loadedRenderer = null; rendererUsed = false;
	if (workerUrl.startsWith('blob:')) URL.revokeObjectURL(workerUrl);
	workerUrl = '';
}

/** One stylesheet per window that shows an Atlas, removed with its last stage. Pop-outs have documents of their own. */
const sheets = new WeakMap<Document, { sheet: CSSStyleSheet; users: number }>();
function acquireStyles(document: Document, css: string): void {
	const held = sheets.get(document);
	if (held) { held.users++; return; }
	const Sheet = document.defaultView?.CSSStyleSheet ?? CSSStyleSheet, sheet = new Sheet();
	sheet.replaceSync(css);
	document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
	sheets.set(document, { sheet, users: 1 });
}
function releaseStyles(document: Document): void {
	const held = sheets.get(document);
	if (!held || --held.users > 0) return;
	document.adoptedStyleSheets = document.adoptedStyleSheets.filter(sheet => sheet !== held.sheet);
	sheets.delete(document);
}

let liveRenderers = 0;
/** Renderers alive in this plugin load: at most one per exposed Atlas leaf. */
export function atlasLiveRenderers(): number { return liveRenderers; }

/** A leaf-owned basemap. Hiding releases the renderer, its GPU context and requests, keeping only the camera;
 * exposure builds a new one from it, as the terrain tiles do. Nothing here writes, and no leaf shares a camera. */
export class MapsAtlasStage {
	readonly element: HTMLElement;
	private map: MapLibreMap | null = null;
	private container: HTMLElement | null = null;
	private active = false;
	/** Off until told otherwise, so a stage nobody asked about stays offline. */
	private allowed = false;
	private local: AtlasLocalSource | null = null;
	private disposed = false;
	private generation = 0;
	private camera: AtlasCamera;
	private theme: AtlasTheme;
	private choice: AtlasBasemapChoice = 'automatic';
	private basemap: AtlasBasemap;
	private tilt: AtlasTilt = { ...OPENING_TILT };
	/** Held flat while Locate is open, whatever the style: a position is chosen looking straight down. */
	private level = false;
	/** Whether the live renderer currently allows tilting. */
	private tiltLive = false;
	private styleLoaded = false;
	private stylesHeld = false;
	private status: AtlasStageStatus;
	private pins: readonly AtlasPin[] = [];
	private selected = '';
	private layers = { pins: true, names: true, areas: true, routes: true };
	private shapes: readonly AtlasShape[] = [];
	private draft: AtlasDraftShapes | null = null;
	private gesturing = false;
	private planeRoot: SVGSVGElement | null = null;
	private plane: SVGSVGElement | null = null;
	private planeFrame: AtlasPlaneFrame = { x: 0, y: 0, side: 1 };
	/** The plane is in use, so the camera stays where it's accurate. */
	private planeHeld = false;
	/** The plane moved with the camera. */
	onViewport: (() => void) | null = null;
	/** Only Saga's own pin layers answer. A click on basemap ground or labels is no selection and binds nothing. */
	/** A click: what it picked, and where, for a tool that needs the place itself. */
	onPick: ((id: string | null, at?: AtlasPoint, screen?: { x: number; y: number }) => void) | null = null;
	onMenu: ((id: string | null, event: MouseEvent, at: AtlasPoint) => void) | null = null;
	constructor(parent: HTMLElement, camera: AtlasCamera, private changed: (status: AtlasStageStatus) => void,
		private load: () => Promise<AtlasRendererAssets> = sharedAssets) {
		this.element = parent.createDiv({ cls: 'saga-atlas-stage', attr: { 'data-map-plane': 'atlas' } });
		this.camera = structuredClone(camera);
		this.theme = atlasThemeOf(parent.ownerDocument);
		this.basemap = atlasBasemapOf(this.choice, this.theme);
		this.status = this.blankStatus();
	}
	private blankStatus(): AtlasStageStatus {
		return { state: 'idle', message: '', theme: this.theme, basemap: this.basemap, local: !!this.local, camera: this.camera, requests: 0, refused: 0, tileErrors: 0, graphics: '' };
	}
	private report(update: Partial<AtlasStageStatus>): void { Object.assign(this.status, update); this.changed(this.status); }
	get current(): AtlasStageStatus { return this.status; }
	setActive(active: boolean): void {
		if (this.disposed || active === this.active) return;
		this.active = active;
		if (active) void this.mount(); else this.release();
	}
	/** Takes effect at once: turning it off stops every request and drops the map. */
	setAllowed(allowed: boolean): void { this.setSource(allowed, this.local); }
	/** Where the basemap comes from: a local map, the provider if allowed, or nowhere. A local map wins and needs no connection. */
	setSource(allowed: boolean, local: AtlasLocalSource | null): void {
		if (this.disposed || allowed === this.allowed && local === this.local) return;
		this.allowed = allowed; this.local = local; this.status.local = !!local; if (local) localFiles = local;
		this.release();
		if (this.active) void this.mount();
	}
	private offMessage(): string { return this.local?.problem || 'The online map is off. Turn it on, or choose a local map under Saga’s settings. Your locations, areas and routes are kept on this device.'; }
	private usable(): boolean { return this.local ? !this.local.problem : this.allowed; }
	private styleFor(basemap: AtlasBasemap): string | Record<string, unknown> | null { return this.local ? this.local.style(basemap) : ATLAS_STYLES[basemap]; }
	private async mount(): Promise<void> {
		if (this.map || !this.active || this.disposed) return;
		if (!this.usable()) { this.report({ state: 'off', message: this.offMessage(), local: !!this.local }); return; }
		const generation = ++this.generation, current = () => generation === this.generation && this.active && !this.disposed;
		this.status = this.blankStatus(); this.report({ state: 'loading', message: 'Loading basemap…' });
		let loaded: AtlasRendererAssets;
		try { loaded = await this.load(); }
		catch (error) { if (current()) this.report({ state: 'graphics-unavailable', message: `The map renderer could not start: ${error instanceof Error ? error.message : String(error)}` }); return; }
		if (!current()) return;
		const document = this.element.ownerDocument, container = this.element.createDiv({ cls: 'saga-atlas-canvas' });
		acquireStyles(document, loaded.css); this.stylesHeld = true;
		this.theme = atlasThemeOf(document); this.basemap = atlasBasemapOf(this.choice, this.theme); this.styleLoaded = false; this.container = container;
		this.status.theme = this.theme; this.status.basemap = this.basemap; this.status.local = !!this.local;
		const style = this.styleFor(this.basemap);
		if (!style) { container.remove(); this.container = null; this.dropStyles(); this.report({ state: 'basemap-unavailable', message: 'The local map’s style could not be read.' }); return; }
		const local = this.local; if (local) serveLocalFiles(loaded.renderer);
		const tilted = this.tilted(), lean = tilted ? this.tilt : { pitch: 0, bearing: 0 };
		const options: MapOptions = {
			// A saved viewport is a flat rectangle, so a tilted camera opens by its center and zoom instead.
			container, style: style as MapOptions['style'], center: this.camera.center, zoom: this.camera.zoom, ...(this.camera.bounds && !tilted ? { bounds: atlasRendererBounds(this.camera.bounds) } : {}),
			...lean, maxPitch: tilted ? ATLAS_MAX_PITCH : 0, dragRotate: false, pitchWithRotate: true, touchPitch: false, attributionControl: false,
			transformRequest: url => {
				// In local mode nothing but the folder is asked for, so a style naming anything else reaches nothing.
				if (local ? url.startsWith(`${ATLAS_LOCAL_PROTOCOL}://`) : atlasRequestAllowed(url)) { this.status.requests++; return { url }; }
				this.status.refused++; return { url: REFUSED_REQUEST };
			},
		};
		let map: MapLibreMap;
		rendererUsed = true;
		try { map = new loaded.renderer.Map(options); }
		catch (error) {
			container.remove(); this.container = null; this.dropStyles();
			this.report({ state: 'graphics-unavailable', message: `WebGL is unavailable, so the basemap cannot be drawn. ${error instanceof Error ? error.message : ''}`.trim() });
			return;
		}
		this.map = map; liveRenderers++;
		this.tiltLive = tilted; this.allowTilt(map, tilted);
		// Always expanded: the credit stays readable at every width instead of collapsing behind a button.
		map.addControl(new loaded.renderer.AttributionControl({ compact: false }), 'bottom-right');
		const gl = map.painter.context.gl;
		this.status.graphics = String(gl.getParameter(gl.VERSION));
		map.on('style.load', () => { if (this.map !== map) return; this.styleLoaded = true; this.drawPins(); this.report({ state: 'ready', message: '' }); });
		if (this.gesturing) map.boxZoom.disable();
		const canvas = map.getCanvas();
		/** Only Saga's own layers are asked, nearest first: a pin, then a route, then the areas under the pointer. */
		const pickAt = (point: { x: number; y: number }): string | null => {
			const box: [[number, number], [number, number]] = [[point.x - PIN_REACH, point.y - PIN_REACH], [point.x + PIN_REACH, point.y + PIN_REACH]];
			const asked = (layers: readonly string[]) => { const present = layers.filter(layer => map.getLayer(layer)); return present.length ? map.queryRenderedFeatures(box, { layers: present }) : []; };
			const id = (feature: { properties?: Record<string, unknown> | null } | undefined) => typeof feature?.properties?.id === 'string' ? feature.properties.id : null;
			const pinOrRoute = id(asked([PIN_ICONS, PIN_POINTS])[0]) ?? id(asked([ROUTE_INK, ROUTE_TRAIL])[0]); if (pinOrRoute) return pinOrRoute;
			// Smallest first, and clicking again steps outward through what lies underneath, as on other maps.
			const stack = [...new Set(asked([AREA_FILL]).sort((a, b) => Number(a.properties?.size) - Number(b.properties?.size)).map(id))].filter((item): item is string => !!item);
			return stack[(stack.indexOf(this.selected) + 1) % stack.length] ?? null;
		};
		map.on('click', event => {
			if (this.map !== map) return;
			// Where it was clicked, for Plan travel. A pick needs only the point.
			const at = event.lngLat as { lng: number; lat: number } | undefined;
			this.onPick?.(pickAt(event.point), at ? [at.lng, at.lat] : undefined, { x: event.point.x, y: event.point.y });
		});
		map.on('contextmenu', event => { if (this.map === map) { event.originalEvent.preventDefault(); this.onMenu?.(pickAt(event.point), event.originalEvent, [event.lngLat.lng, event.lngLat.lat]); } });
		for (const layer of [PIN_ICONS, PIN_POINTS, ROUTE_INK, ROUTE_TRAIL]) {
			map.on('mouseenter', layer, () => { canvas.classList.add('is-over-pin'); });
			map.on('mouseleave', layer, () => { canvas.classList.remove('is-over-pin'); });
		}
		map.on('movestart', () => { if (this.map === map && this.status.state === 'ready' && this.status.message) this.report({ message: '' }); });
		this.limitZoom(); this.planeRoot?.setAttribute('visibility', 'visible');
		map.on('move', () => { if (this.map === map) this.syncPlane(); });
		map.on('resize', () => { if (this.map === map) this.syncPlane(); });
		this.syncPlane();
		map.on('moveend', () => { if (this.map !== map) return; this.keepCamera(map); this.changed(this.status); });
		map.on('error', () => {
			if (this.map !== map) return;
			if (!this.styleLoaded) { this.report({ state: 'basemap-unavailable', message: 'The basemap could not be reached.' }); return; }
			this.status.tileErrors++;
			this.report({ message: 'Some basemap tiles could not be loaded.' });
		});
		map.on('webglcontextlost', () => { if (this.map === map) this.report({ state: 'graphics-unavailable', message: 'The graphics context was lost. Retry to draw the basemap again.' }); });
		map.on('webglcontextrestored', () => { if (this.map === map) this.report({ state: 'ready', message: '' }); });
	}
	private tilted(): boolean { return this.basemap === '3d' && !this.level; }
	private allowTilt(map: MapLibreMap, on: boolean): void {
		if (on) { map.dragRotate.enable(); map.keyboard.enableRotation(); map.touchZoomRotate.enableRotation(); map.touchPitch.enable(); }
		else { map.dragRotate.disable(); map.keyboard.disableRotation(); map.touchZoomRotate.disableRotation(); map.touchPitch.disable(); }
		map.getCanvas().setAttribute('aria-label', `Atlas map. Arrow keys pan; plus and minus zoom.${on ? ' Shift and arrow keys turn and tilt.' : ''} Locations are listed below the map.`);
	}
	/** Leaving is immediate, so a following read of the camera is already flat. */
	private applyTilt(map: MapLibreMap): void {
		const tilted = this.tilted(); if (tilted === this.tiltLive) return;
		this.tiltLive = tilted; this.allowTilt(map, tilted);
		if (tilted) { map.setMaxPitch(ATLAS_MAX_PITCH); map.easeTo({ ...this.tilt }); }
		else { map.jumpTo({ pitch: 0, bearing: 0 }); map.setMaxPitch(0); }
	}
	/** Keeps the camera, selection and pins. Liberty and 3D share a style, so moving between them only tilts. */
	private applyBasemap(): void {
		const before = this.basemap, next = atlasBasemapOf(this.choice, this.theme), map = this.map;
		this.basemap = next; this.status.basemap = next;
		if (next === before) { this.changed(this.status); return; }
		if (before === '3d') this.tilt = { ...OPENING_TILT };
		if (!map) { this.changed(this.status); return; }
		this.applyTilt(map);
		if (ATLAS_STYLES[next] === ATLAS_STYLES[before]) { this.changed(this.status); return; }
		this.styleLoaded = false;
		const style = this.styleFor(next);
		if (!style) { this.report({ state: 'basemap-unavailable', message: 'The local map’s style could not be read.' }); return; }
		map.setStyle(style as Parameters<MapLibreMap['setStyle']>[0], { diff: false });
		this.report({ state: 'loading', message: 'Loading basemap…' });
	}
	setBasemap(choice: AtlasBasemapChoice): void { if (choice !== this.choice) { this.choice = choice; this.applyBasemap(); } }
	setLevel(level: boolean): void { if (level !== this.level) { this.level = level; if (this.map) this.applyTilt(this.map); } }
	/** A lean remembered in the leaf's saved state, applied before a renderer exists. */
	restoreTilt(tilt: AtlasTilt): void { this.tilt = { ...tilt }; }
	/** This leaf's lean, to remember with its camera, or undefined on a flat style. */
	currentTilt(): AtlasTilt | undefined { return this.basemap === '3d' ? { ...this.tilt } : undefined; }
	setPins(pins: readonly AtlasPin[]): void { this.pins = pins; this.drawPins(); }
	/** A style swap discards every layer, so this also runs on each style load. */
	private pendingIcons = new Set<string>();
	private pinImages = new Set<string>();
	private drawPins(): void {
		const map = this.map; if (!map || !this.styleLoaded) return;
		this.preparePinIcons(map);
		const data = { type: 'FeatureCollection' as const, features: this.pins.map(pin => ({ type: 'Feature' as const, properties: { id: pin.id, name: pin.name, icon: pin.icon && map.hasImage?.(`saga-pin-${pin.icon}`) ? `saga-pin-${pin.icon}` : '', muted: !!pin.muted }, geometry: { type: 'Point' as const, coordinates: pin.center } })) };
		const source = map.getSource<GeoJSONSource>(PIN_SOURCE);
		if (source) { source.setData(data); this.drawPinIconLayer(map); this.drawShapes(map); this.drawDraft(map); this.drawChoices(map); return; }
		// The Obsidian accent comes through CSS, so a theme's own colour syntax needn't be parsed here.
		const accent = this.element.ownerDocument.defaultView?.getComputedStyle(this.element).color || '#7c3aed', dark = DARK_BASEMAPS.includes(this.basemap);
		map.addSource(PIN_SOURCE, { type: 'geojson', data });
		const faint: ['case', ['get', string], number, number] = ['case', ['get', 'muted'], .45, 1];
		map.addLayer({ id: PIN_SELECTED, type: 'circle', source: PIN_SOURCE, paint: { 'circle-radius': ['case', ['!=', ['get', 'icon'], ''], 5, 11], 'circle-color': 'transparent', 'circle-stroke-width': 2.5, 'circle-stroke-color': accent } });
		map.addLayer({ id: PIN_POINTS, type: 'circle', source: PIN_SOURCE, filter: ['==', ['get', 'icon'], ''], paint: { 'circle-radius': 6, 'circle-color': accent, 'circle-opacity': faint, 'circle-stroke-opacity': faint, 'circle-stroke-width': 2, 'circle-stroke-color': dark ? '#000000' : '#ffffff' } });

		map.addLayer({ id: PIN_NAMES, type: 'symbol', source: PIN_SOURCE, layout: { 'text-field': ['get', 'name'], 'text-font': ['Noto Sans Regular'], 'text-size': 13, 'text-offset': [0, 1], 'text-anchor': 'top', 'text-optional': true },
			paint: { 'text-color': dark ? '#ffffff' : '#111111', 'text-opacity': faint, 'text-halo-color': dark ? '#000000' : '#ffffff', 'text-halo-width': 1.5 } });
		this.drawPinIconLayer(map); this.drawShapes(map); this.drawDraft(map);
		this.drawChoices(map);
	}
	private drawPinIconLayer(map: MapLibreMap): void {
		if (map.getLayer(PIN_ICONS) || !this.pins.some(p => p.icon)) return;
		map.addLayer({ id: PIN_ICONS, type: 'symbol', source: PIN_SOURCE, filter: ['!=', ['get', 'icon'], ''], layout: { 'icon-image': ['get', 'icon'], 'icon-size': 1, 'icon-anchor': 'bottom', 'icon-pitch-alignment': 'viewport', 'icon-rotation-alignment': 'viewport', 'icon-allow-overlap': true }, paint: { 'icon-opacity': ['case', ['get', 'muted'], .45, 1] } });
	}
	/** Lucide sprites are local presentation; no provider receives icon names or SVG. The style owns their lifetime. */
	private preparePinIcons(map: MapLibreMap): void {
		const used = new Set(this.pins.flatMap(p => p.icon ? [p.icon] : []));
		for (const icon of this.pinImages) if (!used.has(icon)) { if (map.hasImage?.(`saga-pin-${icon}`)) map.removeImage(`saga-pin-${icon}`); this.pinImages.delete(icon); }
		for (const icon of used) {
			const id = `saga-pin-${icon}`; if (map.hasImage?.(id) || this.pendingIcons.has(icon)) continue;
			const svg = getIcon(icon); if (!svg) continue;
			const basemap = this.basemap, accent = this.accent(), ns = 'http://www.w3.org/2000/svg';
			const pin = this.element.ownerDocument.createElementNS(ns, 'svg');
			pin.setAttribute('width', '32'); pin.setAttribute('height', '42'); pin.setAttribute('viewBox', '0 0 32 42');
			const body = this.element.ownerDocument.createElementNS(ns, 'path');
			body.setAttribute('d', 'M16 1C8.3 1 2 7.3 2 15c0 10 14 26 14 26s14-16 14-26C30 7.3 23.7 1 16 1Z');
			body.setAttribute('fill', accent); body.setAttribute('stroke', DARK_BASEMAPS.includes(basemap) ? '#000000' : '#ffffff'); body.setAttribute('stroke-width', '2'); body.setAttribute('stroke-linejoin', 'round');
			svg.setAttribute('x', '8'); svg.setAttribute('y', '7'); svg.setAttribute('width', '16'); svg.setAttribute('height', '16'); svg.setAttribute('stroke', '#ffffff'); svg.setAttribute('color', '#ffffff');
			pin.append(body, svg);
			const source = new XMLSerializer().serializeToString(pin); this.pendingIcons.add(icon);
			const image = this.element.ownerDocument.createElement('img'); image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
			void image.decode().then(() => {
				if (this.map !== map || !this.styleLoaded || this.basemap !== basemap || this.accent() !== accent || !this.pins.some(p => p.icon === icon) || map.hasImage(id)) return;
				const canvas = this.element.ownerDocument.createElement('canvas'); canvas.width = 64; canvas.height = 84;
				const context = canvas.getContext('2d'); if (!context) return;
				context.drawImage(image, 0, 0, 64, 84); map.addImage(id, context.getImageData(0, 0, 64, 84), { pixelRatio: 2 }); this.pinImages.add(icon); this.drawPins();
			}).catch(() => { /* An unavailable local icon keeps the ordinary pin visible. */ }).finally(() => { this.pendingIcons.delete(icon); if (this.map && this.styleLoaded && (this.map !== map || this.basemap !== basemap || this.accent() !== accent)) this.drawPins(); });
		}
	}
	private accent(): string { return this.element.ownerDocument.defaultView?.getComputedStyle(this.element).color || '#7c3aed'; }
	/** Areas and routes lie under the pins and are added only once there are any, so a plain Atlas holds no extra layers. */
	private drawShapes(map: MapLibreMap): void {
		const features = this.shapes.map(shape => 'polygons' in shape
			? { type: 'Feature' as const, properties: { id: shape.selects, size: shape.size, muted: !!shape.muted }, geometry: { type: 'MultiPolygon' as const, coordinates: polygonRings(shape.polygons) } }
			: { type: 'Feature' as const, properties: { id: shape.selects, class: shape.class, muted: !!shape.muted, review: !!shape.review }, geometry: { type: 'LineString' as const, coordinates: shape.points as AtlasPoint[] } });
		const data = { type: 'FeatureCollection' as const, features }, source = map.getSource<GeoJSONSource>(SHAPE_SOURCE);
		if (source) source.setData(data);
		else if (features.length) {
			const accent = this.accent(), halo = DARK_BASEMAPS.includes(this.basemap) ? '#000000' : '#ffffff', under = PIN_SELECTED, faint: ['case', ['get', string], number, number] = ['case', ['get', 'muted'], .4, 1];
			const route: ExpressionSpecification = ['has', 'class'], area: ExpressionSpecification = ['!', ['has', 'class']], trail: ExpressionSpecification = ['==', ['get', 'class'], 'trail'], paved: ExpressionSpecification = ['!=', ['get', 'class'], 'trail'];
			const width: ['match', ['get', string], string, number, string, number, number] = ['match', ['get', 'class'], 'primary', 3.5, 'secondary', 2.5, 2];
			const ink: ['case', ['get', string], string, string] = ['case', ['get', 'review'], '#d97706', accent];
			map.addSource(SHAPE_SOURCE, { type: 'geojson', data });
			map.addLayer({ id: AREA_FILL, type: 'fill', source: SHAPE_SOURCE, filter: area, paint: { 'fill-color': accent, 'fill-opacity': ['case', ['get', 'muted'], .05, .14] } }, under);
			map.addLayer({ id: AREA_LINE, type: 'line', source: SHAPE_SOURCE, filter: area, paint: { 'line-color': accent, 'line-width': 1.5, 'line-opacity': faint } }, under);
			map.addLayer({ id: AREA_SELECTED, type: 'line', source: SHAPE_SOURCE, filter: ['==', ['get', 'id'], ''], paint: { 'line-color': accent, 'line-width': 3 } }, under);
			map.addLayer({ id: ROUTE_SELECTED, type: 'line', source: SHAPE_SOURCE, filter: ['==', ['get', 'id'], ''], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': 9, 'line-opacity': .35 } }, under);
			map.addLayer({ id: ROUTE_HALO, type: 'line', source: SHAPE_SOURCE, filter: route, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': halo, 'line-width': ['+', width, 2], 'line-opacity': faint } }, under);
			map.addLayer({ id: ROUTE_INK, type: 'line', source: SHAPE_SOURCE, filter: ['all', route, paved], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': ink, 'line-width': width, 'line-opacity': faint } }, under);
			map.addLayer({ id: ROUTE_TRAIL, type: 'line', source: SHAPE_SOURCE, filter: ['all', route, trail], layout: { 'line-join': 'round' }, paint: { 'line-color': ink, 'line-width': width, 'line-opacity': faint, 'line-dasharray': [2, 1.5] } }, under);
		}
		// The renderer credits a source only while a layer uses it, so this stays for exactly as long as a road course exists.
		const roads = this.shapes.some(shape => 'points' in shape && shape.roads), credited = !!map.getSource(CREDIT_SOURCE);
		if (roads && !credited) {
			map.addSource(CREDIT_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: [] }, attribution: ROAD_CREDIT_HTML });
			map.addLayer({ id: CREDIT_LAYER, type: 'line', source: CREDIT_SOURCE }, PIN_SELECTED);
		} else if (!roads && credited) { map.removeLayer(CREDIT_LAYER); map.removeSource(CREDIT_SOURCE); }
	}
	/** The private draft, above everything, and gone without a trace when it ends. */
	private drawDraft(map: MapLibreMap): void {
		const draft = this.draft, source = map.getSource<GeoJSONSource>(DRAFT_SOURCE);
		if (!draft) { if (source) { for (const layer of [DRAFT_FILL, DRAFT_LINE, DRAFT_DASHED, DRAFT_POINTS]) map.removeLayer(layer); map.removeSource(DRAFT_SOURCE); } return; }
		const data = { type: 'FeatureCollection' as const, features: [
			...(draft.polygons.length ? [{ type: 'Feature' as const, properties: {}, geometry: { type: 'MultiPolygon' as const, coordinates: polygonRings(draft.polygons) } }] : []),
			...draft.lines.map(line => ({ type: 'Feature' as const, properties: { width: line.width ?? 3, tentative: !!line.tentative }, geometry: { type: 'LineString' as const, coordinates: line.points as AtlasPoint[] } })),
			...draft.points.map(point => ({ type: 'Feature' as const, properties: { radius: point.radius, active: !!point.active, ring: !!point.ring }, geometry: { type: 'Point' as const, coordinates: point.at } })),
		] };
		if (source) { source.setData(data); return; }
		const accent = this.accent(), halo = DARK_BASEMAPS.includes(this.basemap) ? '#000000' : '#ffffff';
		map.addSource(DRAFT_SOURCE, { type: 'geojson', data });
		map.addLayer({ id: DRAFT_FILL, type: 'fill', source: DRAFT_SOURCE, filter: ['==', ['geometry-type'], 'Polygon'], paint: { 'fill-color': accent, 'fill-opacity': .28, 'fill-outline-color': accent } });
		map.addLayer({ id: DRAFT_LINE, type: 'line', source: DRAFT_SOURCE, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['!', ['get', 'tentative']]], layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': accent, 'line-width': ['get', 'width'], 'line-opacity': .85 } });
		map.addLayer({ id: DRAFT_DASHED, type: 'line', source: DRAFT_SOURCE, filter: ['all', ['==', ['geometry-type'], 'LineString'], ['get', 'tentative']], paint: { 'line-color': accent, 'line-width': 2, 'line-dasharray': [2, 2] } });
		map.addLayer({ id: DRAFT_POINTS, type: 'circle', source: DRAFT_SOURCE, filter: ['==', ['geometry-type'], 'Point'], paint: { 'circle-radius': ['get', 'radius'], 'circle-color': ['case', ['get', 'ring'], 'transparent', ['get', 'active'], accent, halo], 'circle-stroke-color': accent, 'circle-stroke-width': 2 } });
	}
	setShapes(shapes: readonly AtlasShape[]): void { this.shapes = shapes; if (this.map && this.styleLoaded && this.map.getLayer(PIN_POINTS)) { this.drawShapes(this.map); this.drawChoices(this.map); } }
	setDraft(draft: AtlasDraftShapes | null): void { this.draft = draft; if (this.map && this.styleLoaded && this.map.getLayer(PIN_POINTS)) this.drawDraft(this.map); }
	/** An SVG plane over the map for Timeline's markers and travel lines, kept on the same ground by the camera. SVG can't follow perspective, so its users keep the map level. Its unit square is the given frame of Web Mercator. */
	timelinePlane(): SVGSVGElement {
		if (this.plane) return this.plane;
		const NS = 'http://www.w3.org/2000/svg', document = this.element.ownerDocument, root = document.createElementNS(NS, 'svg'), plane = document.createElementNS(NS, 'svg');
		root.setAttribute('class', 'saga-atlas-timeline-plane');
		for (const [name, value] of [['viewBox', '0 0 1 1'], ['preserveAspectRatio', 'none'], ['overflow', 'visible'], ['data-map-plane', 'atlas-timeline']]) plane.setAttribute(name!, value!);
		root.setAttribute('visibility', this.map ? 'visible' : 'hidden');
		root.append(plane); this.element.append(root); this.planeRoot = root; this.plane = plane;
		this.syncPlane();
		return plane;
	}
	setPlaneFrame(frame: AtlasPlaneFrame): void { this.planeFrame = frame; this.limitZoom(); this.syncPlane(); }
	holdPlane(held: boolean): void { if (held !== this.planeHeld) { this.planeHeld = held; this.limitZoom(); } }
	/** Chromium clamps SVG lengths near 2^25 pixels, and measurably misplaces things just below it. A plane up to 2^24 across is exact, so the widest zoom
	 * depends on how spread out this Atlas is: a worldwide one stops at 15 while the plane is in use, and a country's reaches street level. */
	private limitZoom(): void { this.map?.setMaxZoom(this.planeHeld ? Math.min(ATLAS_MAX_ZOOM, 15 - Math.log2(this.planeFrame.side)) : ATLAS_MAX_ZOOM); }
	private syncPlane(): void {
		const plane = this.plane, map = this.map; if (!plane || !map) return;
		// The renderer's world is 512 pixels square at zoom 0, and the camera's center is the canvas center while level.
		const world = 512 * 2 ** map.getZoom(), center = map.getCenter(), lat = center.lat * Math.PI / 180, canvas = map.getCanvas(), width = canvas.clientWidth, height = canvas.clientHeight;
		const cx = (center.lng + 180) / 360, cy = (1 - Math.asinh(Math.tan(lat)) / Math.PI) / 2, frame = this.planeFrame;
		plane.setAttribute('x', String(width / 2 + (frame.x - cx) * world)); plane.setAttribute('y', String(height / 2 + (frame.y - cy) * world));
		plane.setAttribute('width', String(frame.side * world)); plane.setAttribute('height', String(frame.side * world));
		this.onViewport?.();
	}
	/** The ground in view, for saving it offline. */
	viewBounds(): [number, number, number, number] | null { const bounds = this.map?.getBounds(); return bounds ? [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()] : null; }
	zoomNow(): number { return this.map?.getZoom() ?? this.camera.zoom; }
	screenOf(point: readonly [number, number]): { x: number; y: number } | null { if (!this.map) return null; const at = this.map.project(point as [number, number]); return { x: at.x, y: at.y }; }
	/** While drafting, the left button draws rather than pans. It is caught here, before the renderer's own handlers below this element.
	 * Shift keeps panning, and the wheel keeps zooming. Controls such as the attribution links stay live. Returns the release. */
	captureGestures(gestures: AtlasGestures): () => void {
		const element = this.element, listeners: [string, EventListener][] = [];
		const on = (type: string, run: (event: PointerEvent) => void) => { const listener = run as EventListener; element.addEventListener(type, listener, true); listeners.push([type, listener]); };
		const point = (event: MouseEvent): AtlasGesturePoint | null => {
			const map = this.map; if (!map) return null;
			const box = map.getCanvas().getBoundingClientRect(), x = event.clientX - box.left, y = event.clientY - box.top, at = map.unproject([x, y]);
			return { lng: at.lng, lat: at.lat, x, y };
		};
		const ours = (event: MouseEvent) => event.button === 0 && !event.shiftKey && !(event.target as Element | null)?.closest?.('.maplibregl-ctrl');
		let held: number | null = null;
		on('mousedown', event => { if (ours(event)) event.stopPropagation(); });
		on('touchstart', event => { event.stopPropagation(); });
		on('click', event => { if (ours(event)) event.stopPropagation(); });
		on('dblclick', event => { if (ours(event)) event.stopPropagation(); });
		on('pointerdown', event => {
			if (!ours(event)) return;
			const at = point(event); if (!at) return;
			event.stopPropagation(); held = event.pointerId; element.setPointerCapture?.(event.pointerId); gestures.down(at);
		});
		on('pointermove', event => { const at = point(event); if (at) gestures.move(at, held === event.pointerId); });
		on('pointerup', event => {
			if (held !== event.pointerId) return;
			held = null; if (element.hasPointerCapture?.(event.pointerId)) element.releasePointerCapture(event.pointerId);
			const at = point(event); if (at) gestures.up(at);
		});
		on('pointercancel', () => { held = null; });
		this.gesturing = true; this.map?.boxZoom.disable();
		return () => {
			for (const [type, listener] of listeners) element.removeEventListener(type, listener, true);
			this.gesturing = false; this.map?.boxZoom.enable();
		};
	}
	/** One filter and two visibility flags: selecting never rebuilds a pin. */
	private drawChoices(map: MapLibreMap): void {
		if (!map.getLayer(PIN_POINTS)) return;
		map.setFilter(PIN_SELECTED, ['==', ['get', 'id'], this.selected]);
		const seen = (on: boolean) => on ? 'visible' : 'none';
		if (map.getLayer(AREA_SELECTED)) {
			map.setFilter(AREA_SELECTED, ['all', ['!', ['has', 'class']], ['==', ['get', 'id'], this.selected]]);
			map.setFilter(ROUTE_SELECTED, ['all', ['has', 'class'], ['==', ['get', 'id'], this.selected]]);
			for (const layer of AREA_LAYERS) map.setLayoutProperty(layer, 'visibility', seen(this.layers.areas));
			for (const layer of ROUTE_LAYERS) map.setLayoutProperty(layer, 'visibility', seen(this.layers.routes));
		}
		map.setLayoutProperty(PIN_SELECTED, 'visibility', seen(this.layers.pins));
		map.setLayoutProperty(PIN_POINTS, 'visibility', seen(this.layers.pins));
		if (map.getLayer(PIN_ICONS)) map.setLayoutProperty(PIN_ICONS, 'visibility', seen(this.layers.pins));
		map.setLayoutProperty(PIN_NAMES, 'visibility', seen(this.layers.pins && this.layers.names));
	}
	setSelected(id: string): void { this.selected = id; if (this.map && this.styleLoaded) this.drawChoices(this.map); }
	setLayers(pins: boolean, names: boolean, areas = true, routes = true): void { this.layers = { pins, names, areas, routes }; if (this.map && this.styleLoaded) this.drawChoices(this.map); }
	zoomBy(delta: number): void { if (this.map) this.map.zoomTo(this.map.getZoom() + delta); }
	/** The live camera as a storable position, or null while no renderer exists. */
	focusHere(): AtlasFocus | null {
		const map = this.map; if (!map) return null;
		const center = map.getCenter();
		// A leaning camera's bounds are not the rectangle on screen, so only a flat one offers its viewport.
		if (map.getPitch() || map.getBearing()) return atlasFocusFromCamera([center.lng, center.lat], map.getZoom());
		const bounds = map.getBounds();
		return atlasFocusFromCamera([center.lng, center.lat], map.getZoom(), [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]);
	}
	private keepCamera(map: MapLibreMap): void {
		const center = map.getCenter();
		this.camera = { center: [center.lng, center.lat], zoom: map.getZoom() }; this.status.camera = this.camera;
		if (this.tilted()) this.tilt = { pitch: map.getPitch(), bearing: map.getBearing() };
	}
	private dropStyles(): void { if (this.stylesHeld) { this.stylesHeld = false; releaseStyles(this.element.ownerDocument); } }
	private release(): void {
		this.generation++;
		const map = this.map; this.map = null; this.pinImages.clear();
		if (map) { this.keepCamera(map); map.remove(); liveRenderers--; }
		this.container?.remove(); this.container = null;
		this.dropStyles();
		this.planeRoot?.setAttribute('visibility', 'hidden');
		this.report(this.active && !this.usable() ? { state: 'off', message: this.offMessage(), local: !!this.local } : { state: 'idle', message: '' });
	}
	/** Follows the Obsidian appearance when automatic. Rendering other CSS changes would rebuild a style for nothing. */
	themeChanged(): void {
		const theme = atlasThemeOf(this.element.ownerDocument);
		if (theme === this.theme) return;
		this.theme = theme; this.status.theme = theme;
		this.applyBasemap();
	}
	retry(): void {
		if (this.disposed || !this.active || !this.usable()) return;
		this.release(); void this.mount();
	}
	jump(camera: AtlasCamera): void {
		if (!this.map) { this.camera = structuredClone(camera); this.status.camera = this.camera; }
		else if (this.tilted()) this.map.flyTo({ center: camera.center, zoom: camera.zoom, ...this.tilt });
		else if (camera.bounds) this.map.fitBounds(atlasRendererBounds(camera.bounds));
		else this.map.flyTo({ center: camera.center, zoom: camera.zoom });
	}
	dispose(): void {
		if (this.disposed) return;
		this.onViewport = null; this.planeRoot?.remove(); this.planeRoot = null; this.plane = null;
		this.active = false; this.release(); this.disposed = true;
		this.element.remove();
	}
}
