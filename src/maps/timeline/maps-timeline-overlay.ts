import { Menu, Notice, setIcon, type App } from 'obsidian';
import type SagaPlugin from '../../main';
import { MapsTimelineSource, type MapsTimelineCharacterIssue } from './maps-timeline-source';
import { characterAt, type MapsAnchor, type MapsHistory } from './maps-chronology';
import { bindSearchDropdown, type SearchDropdownBinding } from '../../shared/search-dropdown';
import { groupTimelineMarkers, markerMember, rankTimelineCandidates, sharedTimelineMarkerEvent, timelineMarkerLayout, timelineTravelCourse, timelineTravelStrokes, travelDrawnSpan, worldStatesAt, worldTimeStops, type WorldTimeStop, type TimelineMarkerMember, type TimelineTravelPart } from './maps-timeline-presentation';
import type { TimelineEventItem, TimelineMode } from '../../timeline/timeline-view-model';
import { chronologyDateText } from '../../timeline/timeline-chronology';
import { calendarChoiceButton, calendarExclusionBadge, showCalendarChoiceMenu } from '../../timeline/calendar/calendar-choice-control';
import type { MapPoint } from '../maps-model';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import { TimelineRouteReader, journeyAssignment, timelineJourneys, type JourneyRouteReader, type TimelineJourney } from './maps-timeline-journeys';
import { AtlasJourneyReader, atlasFromPlane, isAtlasJourneyMap, type AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import { readTravelAssignments, TRAVEL_PROFILES, travelAnimationKeys, travelCharacterColors, travelSlotColor, travelReference, type TravelEdgeRef, type TravelCheckpoint, type TravelProfile, type TravelAssignment } from '../../timeline/timeline-travel';
import type { CheckpointSuggestion } from '../routes/maps-checkpoint-travel';
import { createTravelMarkers, resizeTravelMarkers, travelDrawnMs, travelMarkerFrames, TravelOpacityPlayback, travelDuration, travelPlaybackDefault, travelPlaybackRate, travelPlaybackScale, travelTiming, type TravelLeg, type TravelMarker, type TravelTiming } from './maps-timeline-animation';
import { imagePathLength } from '../image/maps-image-calibration';
import { formatKm, mapLabel } from '../rendering/maps-presentation';
import { estimateTravel, type TravelChoice } from '../../timeline/timeline-travel-endurance';
import { brokenTransportation, customTravelModes, journeyTransportation, readTransportation, transportationChoice, type TransportationRecord } from '../../timeline/timeline-transportation';
import { STANDARD_TRAVEL_UNITS, type TravelUnits } from '../../timeline/calendar/calendar-duration';
import { renderTransportationControls, transportationForm, transportationStateText, transportationText, travelDistanceBasis, travelTimeFacts, travelUnitsNote,
	type TransportationForm, type TransportationReading, type TravelDistance, type TravelFact } from './maps-journey-transportation';

declare module 'obsidian' {
		interface Workspace { on(name: 'saga-maps-travel-colors-changed', callback: (mapId: string) => void, ctx?: unknown): EventRef; }
}

const SVG_NS = 'http://www.w3.org/2000/svg';
/** A calibrated image map at most this wide plays journeys without transportation as a walk, like a City or Village. */
const SETTLEMENT_PLAYBACK_KM = 25;
/** The Atlas times its courses for a map this wide; `playbackScale` converts to the width in view. */
const ATLAS_PLAYBACK_REFERENCE_KM = 1000;
/** No view of the Atlas spans more than the Earth's circumference. */
const ATLAS_EQUATOR_KM = 40075;
/** The standard press-and-hold delay before a checkpoint marker can be dragged. */
export const CHECKPOINT_HOLD_MS = 500;
let overlayId = 0;
type MarkerGroup = ReturnType<typeof groupTimelineMarkers>[number];
interface MarkerNode {
	data: MarkerGroup; holder: SVGForeignObjectElement; pin: HTMLButtonElement; name: HTMLElement; count: HTMLElement;
	avatar: HTMLElement; badge: HTMLElement; orders: HTMLElement; certaintyIcon?: string; image: HTMLImageElement; imageUrl?: string; remove: (() => void)[];
}
interface FilterChoice { title: string; path: string; indicator?: { icon: string; label: string }; }
/** A draft checkpoint. `free` marks a spot off the saved roads, which only a map that can fetch a road course through it (the
 * Atlas) accepts. It is never routed, applied or written to an Event: the course fetched through it becomes a saved road first. */
type DraftCheckpoint = TravelCheckpoint & { free?: true };
/** A map's road-following controls for a draft with checkpoints off its saved roads. `run` hands the overlay the request, which
 * resolves true once a course was saved; `current` says the draft is still the one that asked. */
export interface CheckpointRoads {
	render(panel: HTMLElement, journey: TimelineJourney, points: readonly MapPoint[], run: (task: (current: () => boolean) => Promise<boolean>) => void, busy: boolean): void;
}
/** An unsaved transportation choice in Journey details. It never draws on the map or takes its pointer. */
interface TransportationDraft {
	key: string; journey: TimelineJourney; form: TransportationForm; existing: boolean;
	saved: ReturnType<typeof customTravelModes>; error: string; busy: boolean;
}
interface CheckpointDraft {
	profile: TravelProfile; checkpoints: DraftCheckpoint[]; suggestions: CheckpointSuggestion[];
	preview: CheckpointSuggestion | null; move: number | null;
	legacy: TravelAssignment | null;
}

/** Leaf/session presentation over the existing cached history and projection. Never writes map or Lore data. */
export class MapsTimelineOverlay {
	enabled = false;
	mode: TimelineMode = 'world';
	project = '';
	character = '';
	travel = false;
	cursor = -1;
	range = false;
	start = 0;
	loop = true;
	private active = true;
	private reader: JourneyRouteReader | null = null;
	private journeys: TimelineJourney[] = [];
	private colorSlots = new Map<string, number>();
	private colorFiles = new WeakMap<object, { slot: number; path: string }>();
	private animations: Animation[] = [];
	private readonly opacityPlayback = new TravelOpacityPlayback(() => this.stopPlayback());
	private playbackEpoch = 0;
	private travelCourses = new Map<string, ReturnType<typeof timelineTravelCourse>>();
	private animationMarkers: TravelMarker[] = [];
	private displayed = new Set<string>();
	private reduced = false;
	private assignment: { journey: TimelineJourney; reader: JourneyRouteReader; edges: TravelEdgeRef[]; error: string; busy: boolean; routing?: CheckpointDraft } | null = null;
	/** Separate from `assignment`, which means drawing a route and owns the pointer. Only one of the two exists. */
	private travelDraft: TransportationDraft | null = null;
	private travelPanel: HTMLElement | null = null;
	private travelBody: HTMLElement | null = null;
	private travelFooter: HTMLElement | null = null;
	private travelListeners: (() => void)[] = [];
	/** Journey and Event selection share Maps' existing exclusive inspector selection. */
	private get selectedJourney(): string { return this.selected.startsWith('journey:') ? this.selected.slice(8) : ''; }
	private journeyPicker: SearchDropdownBinding | null = null;
	get isAssigning(): boolean { return !!this.assignment; }
	/** Plan travel holds the map's clicks: no drafts, and no playback while it is on. */
	private planning = false;
	setPlanning(on: boolean): void {
		if (this.planning === on) return;
		this.planning = on;
		if (on) { this.stopPlayback(); this.cancelAssignment(); this.closePopup(); this.closeJourneyPicker(); } else this.play();
	}
	private readonly id = ++overlayId;
	private standaloneSelection = '';
	private get selected(): string { return this.selection?.get() ?? this.standaloneSelection; }
	private set selected(key: string) { if (this.selection) this.selection.select(key); else this.standaloneSelection = key; }
	private source: MapsTimelineSource | null = null;
	private root: HTMLElement | null = null;
	private svg: SVGSVGElement | null = null;
	private listeners: (() => void)[] = [];
	private lifecycleListeners: (() => void)[] = [];
	private assignmentListeners: (() => void)[] = [];
	private cursorListeners: (() => void)[] = [];
	private detailListeners: (() => void)[] = [];
	private assignmentPanel: HTMLElement | null = null;
	private assignmentBody: HTMLElement | null = null;
	private group: SVGGElement | null = null;
	private lines: SVGGElement | null = null;
	private nodes = new Map<string, MarkerNode>();
	private filters: SearchDropdownBinding[] = [];
	private observer: ResizeObserver | null = null;
	private frame: number | null = null;
	private popup: HTMLElement | null = null;
	private popupTrigger: HTMLElement | null = null;
	private popupListeners: (() => void)[] = [];
	private hover: { view: Pick<Window, 'clearTimeout'>; timer: number; trigger: HTMLElement } | null = null;
	private restoringFocus = false;
	private warning: HTMLElement | null = null;
	private worldStops = new WeakMap<MapsHistory, WorldTimeStop[]>();
	private markerScale: string | null = null;
	/** The display calendar of the last model's World time (custom calendars); undefined before the first. */
	private calendarScale: string | null | undefined = undefined;
	private journeyCache: { model: object; reader: JourneyRouteReader; key: string; result: TimelineJourney[] } | null = null;
	/** Each journey's drawn span and playback time, valid for one model, reader, transportation and travel units; an entry
	 * also for its own geometry. Bounded by the model's journeys on this map. */
	private playbackCache: { model: object | null; reader: JourneyRouteReader | null; values: ReadonlyMap<string, unknown>; units: TravelUnits;
		legs: Map<string, { points: readonly MapPoint[]; lengthKm: number | undefined; leg: TravelLeg }> } | null = null;
	private partPlaybacks = new WeakMap<TimelineTravelPart, ReturnType<MapsTimelineOverlay['partPlayback']>>();
	/** The playback scale running animations were started or last retimed at (1 except on the Atlas), and each one's time. */
	private appliedScale = 1;
	private animationTimes = new WeakMap<Animation, { raw: number; duration: number }>();
	/** A press on a checkpoint marker: after `CHECKPOINT_HOLD_MS` without moving it becomes a drag of that checkpoint. */
	private hold: { index: number; marker: SVGElement; start: { x: number; y: number }; timer: number; view: Window; dragging: boolean; remove: (() => void)[] } | null = null;
	/** The click that ends a drag is not also an add or Move. */
	private dropped = false;
	/** A draft to reopen once the refreshed map holds the course just saved through its checkpoints. */
	private resume: { key: string; points: () => MapPoint[] | null; tries: number; asking: object | null } | null = null;
	constructor(private app: App, private plugin: SagaPlugin, private open: (path: string) => void,
		private selection?: { get: () => string; select: (key: string) => void; refresh?: () => void },
		private openMap?: (mapId: string) => void | Promise<void>, private map?: () => MapRecord | AtlasJourneyMap | null, private canAssign: () => boolean = () => true, private imageReady: () => boolean = () => true,
		/** A map's own actions for a journey in the inspector. */
		private journeyActions?: (panel: HTMLElement, journey: TimelineJourney) => void,
		/** The Atlas: checkpoints may leave its saved roads, and it fetches a road course through them. */
		private checkpointRoads?: CheckpointRoads) {}
	get assigning(): boolean { return !!this.assignment; }
	/** The Atlas supplies its record directly, so it says when that changed rather than leaving the source to read a stale one. */
	mapChanged(): void { this.source?.refreshSoon(); }
	imageSourceChanged(): void { this.reader=null;this.journeyCache=null;this.playbackCache=null;this.invalidate(); if (this.enabled && this.active) this.updateCursor(); }
	setActive(active: boolean): void {
		if (this.active === active) return; this.active = active; this.source?.setActive(active);
		this.stopPlayback(); this.cancelAssignment(); this.closePopup(); this.closeJourneyPicker(); if (!active) this.resume = null;
		if (!active && this.frame !== null) { this.svg?.ownerDocument.defaultView?.cancelAnimationFrame(this.frame); this.frame = null; }
		if (active) this.update();
	}
	/** Storage invalidation stops presentation immediately, before the coalesced source refresh. */
	invalidate(): void { this.stopPlayback(); this.cancelAssignment(); this.closeJourneyPicker(); if (this.reader?.document !== this.map?.()) { this.reader = null; this.journeyCache = null; this.playbackCache = null; this.journeys = []; } }
	refreshSelection(): void {
		for (const node of this.nodes.values()) this.markSelected(node);
		const drafted = this.assignment?.journey.key ?? this.travelDraft?.key;
		if (drafted !== undefined && this.selectedJourney !== drafted) this.cancelAssignment();
		if (!this.selectedJourney && this.lines?.querySelector('.saga-maps-travel-line.is-selected')) { this.lines.querySelector('.saga-maps-travel-line.is-selected')?.remove(); this.stopPlayback(); this.closeJourneyPicker(); }
	}
	clearDetails(): void {
		this.keepTravelFocus();
		for (const remove of this.travelListeners.splice(0)) remove(); this.travelPanel = null; this.travelBody = null; this.travelFooter = null;
		for (const remove of this.detailListeners.splice(0)) remove(); for (const remove of this.assignmentListeners.splice(0)) remove(); this.assignmentPanel = null; this.assignmentBody = null;
	}
	renderDetails(panel: HTMLElement, path: string): boolean {
		if (path.startsWith('journey:')) return this.renderTravelDetails(panel, path.slice(8));
		const event = this.source?.model?.events.find(item => item.event.path === path)?.event;
		if (!event) return false;
		this.clearDetails();
		const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Timeline event details' });
		this.button(header, 'Close details', 'x', () => { this.selected = ''; }, this.detailListeners).addClass('saga-maps-icon-button');
		const heading = panel.createDiv('saga-maps-detail-identity').createDiv('saga-maps-detail-heading');
		heading.createEl('h2', { text: event.title }); heading.createSpan({ cls: 'saga-maps-muted', text: 'Timeline event' });
		const actions = panel.createDiv('saga-maps-detail-primary saga-maps-detail-navigation saga-maps-timeline-detail-actions');
		if (event.scene?.path) this.button(actions, 'Open scene', 'file-text', () => this.open(event.scene!.path!), this.detailListeners).addClass('saga-maps-primary-action');
		if (event.location?.path) this.button(actions, 'Open location', 'map-pin', () => this.open(event.location!.path!), this.detailListeners);
		this.button(actions, 'Open event', 'calendar-range', () => this.open(event.path), this.detailListeners);
		const facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
		for (const [label, value, icon] of [
			['Date', chronologyDateText(event) || 'No date', 'calendar'], ['Time', event.timeText || 'Not specified', 'clock'],
			['Event order', event.groupOrder === null ? 'Not specified' : String(event.groupOrder), 'list-ordered'],
			['Characters', event.characters.map(character => character.name).join(', '), 'users'], ['Location', event.location?.name ?? 'None', 'map-pin'],
			['Category', event.category.status === 'resolved' ? event.category.category.name : event.category.status === 'unresolved' ? `Missing category (${event.category.id})` : 'None', 'tag'],
			['Chapter', event.chapter === null ? 'None' : String(event.chapter), 'book-open'], ['Scene', event.scene?.name ?? 'None', 'file-text'], ['Project', event.project?.name ?? 'Not set', 'folder'],
		] as const) {
			const row = facts.createDiv('saga-maps-fact'), term = row.createEl('dt'); setIcon(term.createSpan('saga-maps-icon'), icon); term.createSpan({ text: label });
			const detail = row.createEl('dd', { text: value });
			if (label === 'Category' && event.category.status === 'resolved') {
				detail.addClass('saga-maps-timeline-category-value');
				this.categoryIcon(detail, event);
			}
		}
		this.renderJourneyDetails(panel, event);
		return true;
	}
	private categoryIcon(parent: HTMLElement, event: TimelineEventItem): void {
		if (event.category.status !== 'resolved') return;
		const category = event.category.category, icon = parent.createSpan({ cls: 'saga-timeline-category-icon', attr: { title: category.name, 'aria-label': category.name } });
		setIcon(icon, category.icon);
		if (category.color) { icon.addClass('has-color'); icon.setCssProps({ '--saga-timeline-category-color': category.color }); }
	}
	bind(ownerKind: string, ownerId: string, mapId: string): void {
		this.clearUI(); this.source?.dispose(); this.source = null; this.cursor = -1; this.start = 0; this.range = false; this.calendarScale = undefined; this.reader = null; this.journeys = []; this.colorSlots.clear(); this.colorFiles = new WeakMap();
		if (this.selected) this.selected = ''; this.project = ''; this.character = '';
		if (!this.enabled || !mapId) return;
		this.source = new MapsTimelineSource(this.app, this.plugin, ownerKind, ownerId, mapId, () => this.update(), window, () => this.invalidate(), () => this.updateCursor(), isAtlasJourneyMap(this.map?.()) ? () => { const map = this.map?.(); return isAtlasJourneyMap(map) ? map : null; } : undefined); this.source.setActive(this.active); this.source.start();
	}
	clearUI(): void {
		this.markerScale = null;
		this.stopPlayback(); this.animationMarkers = []; this.cancelAssignment(); this.closeJourneyPicker();
		this.travelCourses.clear();
		this.closePopup(); this.clearDetails(); this.clearFilters();
		this.observer?.disconnect(); this.observer = null;
		if (this.frame !== null) this.svg?.ownerDocument.defaultView?.cancelAnimationFrame(this.frame); this.frame = null;
		for (const remove of [...this.listeners.splice(0), ...this.cursorListeners.splice(0), ...this.lifecycleListeners.splice(0)]) remove();
		for (const node of this.nodes.values()) this.removeNode(node); this.nodes.clear();
		this.group?.remove(); this.root?.remove(); this.group = null; this.lines = null; this.root = null; this.svg = null; this.warning = null;
	}
	disable(): void { this.enabled = false; this.resume = null; if (this.selected) this.selected = ''; this.source?.dispose(); this.source = null; this.clearUI(); this.reader = null; this.journeyCache = null; this.playbackCache = null; this.journeys = []; }
	dispose(): void { this.disable(); }
	mount(parent: HTMLElement, svg: SVGSVGElement): void {
		this.clearUI(); if (!this.enabled) return;
		this.root = parent.createEl('section', { cls: 'saga-maps-timeline', attr: { 'aria-label': 'Map timeline' } }); this.svg = svg;
		const view = svg.ownerDocument.defaultView;
		const media = view?.matchMedia?.('(prefers-reduced-motion: reduce)'); this.reduced = media?.matches ?? false;
		if (media) { const changed = () => { this.reduced = media.matches; this.play(); }; media.addEventListener('change', changed); this.lifecycleListeners.push(() => media.removeEventListener('change', changed)); }
		this.bindAssignmentSelection(svg);
		if (this.app.workspace?.on) { const colors = this.app.workspace.on('saga-maps-travel-colors-changed', mapId => { if (this.active && this.map?.()?.mapId === mapId) this.refreshColors(); }); this.lifecycleListeners.push(() => this.app.workspace.offref(colors)); }
		this.on(svg.ownerDocument, 'keydown', raw => { const event = raw as KeyboardEvent;
			// An input method's own Escape only closes its candidates.
			if (this.travelDraft && event.key === 'Escape' && !event.isComposing) { event.preventDefault(); event.stopPropagation(); this.closeTransportation(); return; }
			if (this.assignment && event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.cancelAssignment(); this.update(); this.root?.querySelector<HTMLElement>('[data-timeline-focus="travel"]')?.focus(); } }, this.lifecycleListeners);
		this.on(svg.ownerDocument, 'visibilitychange', () => { this.source?.setActive(this.active && !svg.ownerDocument.hidden); if (svg.ownerDocument.hidden) { const drafting = !!this.travelDraft; this.cancelAssignment(); this.closePopup(); if (drafting) this.selection?.refresh?.(); } this.play(); }, this.lifecycleListeners);
		if (view?.ResizeObserver) { this.observer = new view.ResizeObserver(() => this.refreshViewport()); this.observer.observe(svg.ownerSVGElement ?? svg); }
		this.update();
		if (view?.requestAnimationFrame) this.frame = view.requestAnimationFrame(() => { this.frame = null; this.refreshViewport(); });
	}
	private on(element: HTMLElement | SVGElement | Document, event: string, callback: EventListener, bucket = this.listeners): void {
		element.addEventListener(event, callback); bucket.push(() => element.removeEventListener(event, callback));
	}
	private button(parent: HTMLElement, text: string, icon: string, action: () => void, bucket = this.listeners): HTMLButtonElement {
		const button = parent.createEl('button', { cls: 'saga-maps-button', attr: { type: 'button', 'aria-label': text, title: text } });
		setIcon(button.createSpan('saga-maps-icon'), icon); button.createSpan({ text }); this.on(button, 'click', action, bucket); return button;
	}
	private clearFilters(): void { for (const filter of this.filters.splice(0)) filter.dispose(); }
	private filter(parent: HTMLElement, key: 'project' | 'character', title: string, choices: () => FilterChoice[]): void {
		const host = parent.createDiv('saga-maps-timeline-filter');
		const input = host.createEl('input', { type: 'search', attr: { 'aria-label': `Timeline ${key}`, 'data-timeline-focus': key, placeholder: title } });
		const display = () => (key === 'project' ? this.source?.model?.projects.find(project => project.id === this.project)?.name
			: this.source?.history(this.mode, this.project).characters.find(own => own.character.key === this.character)?.character.name) ?? title;
		input.value = display();
		const choose = (choice: FilterChoice) => {
			this[key] = choice.path; this.cancelAssignment(); if (key === 'project') { this.cursor = -1; this.start = 0; } this.update();
			this.root?.querySelector<HTMLInputElement>(`[data-timeline-focus="${key}"]`)?.focus({ preventScroll: true });
			for (const filter of this.filters) filter.close();
		};
		this.filters.push(bindSearchDropdown(host, input, `maps-timeline-${this.id}-${key}`, choices, choose, undefined, true));
		const clear = this.button(host, `Clear ${key} filter`, 'x', () => choose({ title, path: '' }));
		clear.addClass('saga-maps-icon-button', 'saga-maps-timeline-filter-clear'); clear.hidden = !this[key];
		this.on(input, 'input', () => { if (!input.value.trim() && this[key]) choose({ title, path: '' }); });
		this.on(input, 'blur', () => { input.value = display(); });
	}
	private steps(project = this.project): MapsAnchor[] {
		const history = this.source?.history(this.mode, project); if (!history) return [];
		if (this.mode === 'manuscript') return history.anchors;
		let stops = this.worldStops.get(history); if (!stops) { stops = worldTimeStops(history); this.worldStops.set(history, stops); } return stops;
	}
	private anchor(): MapsAnchor { return this.steps()[this.cursor] ?? { at: -Infinity, label: 'No usable Timeline positions' }; }
	private members(project = this.project): TimelineMarkerMember[] {
		const source = this.source; if (!source?.model) return [];
		const cursor = this.anchor();
		const ownCursor = this.mode === 'world' ? (this.steps(project) as WorldTimeStop[]).find(stop => stop.key === (cursor as WorldTimeStop).key) ?? { ...cursor, key: '', events: [] } : null;
		return source.history(this.mode, project).characters.flatMap(own => {
			const states = ownCursor ? worldStatesAt(own, ownCursor) : [{ state: characterAt(own, this.mode, cursor) }];
			return states.map(({ state, orders }) => ({ ...markerMember(state, state.location ? source.position(state.location) : null, cursor, source.model?.images.get(state.character.path ?? '')), orders }));
		}).sort((a, b) => a.state.character.name.localeCompare(b.state.character.name, undefined, { numeric: true, sensitivity: 'base' }) || a.state.character.key.localeCompare(b.state.character.key));
	}
	private choices(key: 'project' | 'character'): FilterChoice[] {
		const source = this.source; if (!source?.model) return [];
		if (key === 'character') {
			const members = this.members(), relevant = new Set(members.filter(member => member.spatial?.point).map(member => member.state.character.key));
			const candidates = [...new Map(members.map(member => [member.state.character.key, member.state.character])).values()];
			return [{ title: 'All characters', path: '' }, ...rankTimelineCandidates(candidates, character => relevant.has(character.key)).map(character => ({
				title: character.name, path: character.key, ...(relevant.has(character.key) ? { indicator: { icon: 'map-pin', label: 'Represented on this map at this Timeline position' } } : {}),
			}))];
		}
		const relevant = new Set(source.model.projects.filter(project => this.members(project.id).some(member => (!this.character || member.state.character.key === this.character) && member.spatial?.point)).map(project => project.id));
		return [{ title: 'All projects', path: '' }, ...rankTimelineCandidates(source.model.projects, project => relevant.has(project.id)).map(project => ({ title: project.name, path: project.id,
			...(relevant.has(project.id) ? { indicator: { icon: 'map-pin', label: 'Represented on this map at this Timeline position' } } : {}) }))];
	}
	private update(): void {
		const root = this.root; if (!root || !this.active) return;
		this.closePopup(); this.clearFilters();
		const active = root.ownerDocument.activeElement, focus = active && root.contains(active) ? active.getAttribute('data-timeline-focus') : null;
		for (const remove of this.listeners.splice(0)) remove(); root.empty();
		const controls = root.createDiv('saga-maps-timeline-controls'); controls.createSpan({ cls: 'saga-maps-section-label', text: 'Timeline' });
		const modes = controls.createDiv({ cls: 'saga-timeline-modes saga-maps-segmented', attr: { role: 'group', 'aria-label': 'Map Timeline order' } });
		for (const [mode, label] of [['world', 'World time'], ['manuscript', 'Manuscript order']] as const) {
			const button = this.button(modes, label, mode === 'world' ? 'calendar-range' : 'book-open', () => { this.cancelAssignment(); this.mode = mode; this.cursor = -1; this.start = 0; this.update(); });
			button.toggleClass('is-active', this.mode === mode); button.setAttribute('aria-pressed', String(this.mode === mode)); button.setAttribute('data-timeline-focus', `mode:${mode}`);
		}
		const model = this.source?.model;
		if (!model) { root.createDiv({ cls: 'saga-maps-hint', text: this.source?.error || 'Loading Timeline…', attr: { role: 'status' } }); this.renderMarkers([]); return; }
		if (this.project && !model.projects.some(project => project.id === this.project)) { this.project = ''; this.cursor = -1; }
		// Custom calendars: World stops on another display calendar are other positions, so start again from the last one.
		const scale = model.calendar?.scale ?? null;
		if (this.calendarScale !== undefined && scale !== this.calendarScale && this.mode === 'world') { this.cancelAssignment(); this.cursor = -1; this.start = 0; }
		this.calendarScale = scale;
		const world = modes.querySelector<HTMLElement>('[data-timeline-focus="mode:world"]'), calendar = model.calendar;
		const arrow = world ? calendarChoiceButton(world, calendar) : null;
		if (arrow && calendar) {
			arrow.setAttribute('data-timeline-focus', 'calendar');
			const owner = { kind: model.spatial.owner.kind, id: model.spatial.owner.id };
			this.on(arrow, 'click', event => showCalendarChoiceMenu(event as MouseEvent, calendar, key => this.plugin.timelineCalendarChoices.set(owner, key)));
		}
		if (this.mode === 'world') calendarExclusionBadge(controls, calendar, 'saga-maps-badge');
		const history = this.source!.history(this.mode, this.project);
		if (this.character && !history.characters.some(item => item.character.key === this.character)) this.character = '';
		const steps = this.steps();
		if (this.cursor < 0) this.cursor = Math.max(0, steps.length - 1);
		this.cursor = Math.min(this.cursor, Math.max(0, steps.length - 1));
		this.start = Math.max(0, Math.min(this.start, this.cursor));
		const filters = controls.createDiv('saga-maps-timeline-filters');
		if (model.projects.length && model.spatial.owner.kind === 'series') this.filter(filters, 'project', 'All projects', () => this.choices('project'));
		this.filter(filters, 'character', 'All characters', () => this.choices('character'));
		this.warning = filters.createDiv('saga-maps-timeline-warning');
		const travel = this.button(controls, 'Travel lines', 'route', () => { this.travel = !this.travel; this.update(); }); travel.setAttribute('aria-pressed', String(this.travel)); travel.toggleClass('is-active', this.travel); travel.addClass('saga-maps-toggle'); travel.setAttribute('data-timeline-focus', 'travel');
		const looping = this.button(controls, 'Loop', 'repeat', () => { this.loop = !this.loop; this.update(); }); looping.setAttribute('aria-pressed', String(this.loop)); looping.toggleClass('is-active', this.loop); looping.addClass('saga-maps-toggle'); looping.title = this.loop ? 'Loop enabled' : 'Loop disabled'; looping.disabled = !this.travel; looping.setAttribute('data-timeline-focus', 'loop');
		const replay = this.button(controls, 'Replay', 'play', () => this.play(true)); replay.disabled = !this.travel; replay.setAttribute('data-timeline-focus', 'replay');
		this.button(controls, 'Journeys', 'route', () => this.showJourneys()).setAttribute('data-timeline-focus', 'journeys');
		this.button(controls, 'Travel colors', 'palette', () => this.showTravelOptions(controls.querySelector<HTMLButtonElement>('[aria-label="Travel colors"]')!)).addClass('saga-maps-icon-button');
		const scrub = root.createDiv('saga-maps-timeline-scrub');
		this.button(scrub, this.mode === 'world' ? 'Previous date/time' : 'Previous event anchor', 'chevron-left', () => { this.cancelAssignment(); this.cursor = Math.max(this.range ? this.start : 0, this.cursor - 1); this.updateCursor(); });
		const slider = scrub.createDiv('saga-maps-timeline-slider'); slider.toggleClass('is-range', this.range);
		if (this.range) {
			const start = slider.createEl('input', { type: 'range', attr: { min: '0', max: String(Math.max(0, steps.length - 1)), step: '1', 'aria-label': 'Timeline range start', 'data-timeline-focus': 'start' } }); start.disabled = steps.length < 2;
			this.on(start, 'input', () => { this.cancelAssignment(); this.start = Math.min(this.cursor, Number(start.value)); this.updateCursor(); });
		}
		const range = slider.createEl('input', { type: 'range', attr: { min: '0', max: String(Math.max(0, steps.length - 1)), step: '1', 'aria-label': this.range ? 'Timeline range end' : 'Timeline position', 'data-timeline-focus': 'cursor' } }); range.disabled = steps.length < 2;
		this.on(range, 'input', () => { this.cancelAssignment(); this.cursor = Math.max(this.range ? this.start : 0, Number(range.value)); this.updateCursor(); });
		this.button(scrub, this.mode === 'world' ? 'Next date/time' : 'Next event anchor', 'chevron-right', () => { this.cancelAssignment(); this.cursor = Math.min(steps.length - 1, this.cursor + 1); this.updateCursor(); }).addClass('saga-maps-step-next');
		const interval = this.button(scrub, 'Range', 'between-horizontal-start', () => { this.cancelAssignment(); this.range = !this.range; this.start = Math.min(this.start, this.cursor); this.update(); }); interval.setAttribute('aria-pressed', String(this.range)); interval.toggleClass('is-active', this.range); interval.addClass('saga-maps-toggle'); interval.setAttribute('data-timeline-focus', 'range');
		scrub.createEl('output', { cls: 'saga-maps-timeline-anchor' }); root.createDiv('saga-maps-timeline-issues');
		if (model.message) root.createDiv({ cls: 'saga-maps-warning', text: model.message });
		this.updateCursor();
		this.renderAssignment();
		if (focus) Array.from(root.querySelectorAll<HTMLElement>('[data-timeline-focus]')).find(element => element.getAttribute('data-timeline-focus') === focus)?.focus({ preventScroll: true });
		this.resumeDraft();
	}
	/** After a map saved a road course through a draft's checkpoints, reopen that journey's draft with them on the new course, once the
	 * refreshed map has it (`points` answers null until then). The author still chooses Apply or Cancel; nothing is written here. */
	resumeAssignment(key: string, points: () => MapPoint[] | null): void { this.resume = { key, points, tries: 0, asking: this.assignment }; }
	private resumeDraft(): void {
		const resume = this.resume; if (!resume || !this.source?.model || !this.enabled || !this.active) return;
		// The draft that asked closes when its course is saved; a different draft opened meanwhile is the author's newer choice.
		if (this.assignment) { if (this.assignment !== resume.asking) this.resume = null; return; }
		const points = resume.points(); if (!points) { if (++resume.tries > 8) this.resume = null; return; }
		this.resume = null;
		const journey = this.deriveJourneys().find(item => item.key === resume.key);
		if (!journey) { new Notice('The road course was saved. Open the journey again to set its travel route.'); return; }
		this.beginAssignment(journey);
		const session = this.draftSession(), draft = session?.routing, reader = session?.reader.checkpoint; if (!session || !draft || !reader) return;
		try { draft.checkpoints = points.map(point => reader.snap(point, 1)); draft.move = null; this.recalculateCheckpoints(); }
		catch (error) { session.error = error instanceof Error ? error.message : 'The new course could not be found on the map.'; }
		this.renderAssignment();
	}
	/** The open draft, read afresh (a call may have opened one). */
	private draftSession(): typeof this.assignment { return this.assignment; }
	/** Every journey of the whole chronology on this map, all Characters and projects, in either order: who would move with a changed route. */
	journeysOnMap(): TimelineJourney[] {
		const source = this.source, reader = this.routeReader(), model = source?.model; if (!source || !reader || !model) return [];
		const found = new Map<string, TimelineJourney>(), end: MapsAnchor = { at: Infinity, label: '' };
		for (const mode of ['world', 'manuscript'] as const) for (const own of source.history(mode, '').characters)
			for (const journey of timelineJourneys(own, source.projected(own), mode, end, null, reader, location => source.position(location), model.assignments ?? new Map<string, unknown>(), source.resolveReference))
				if (!found.has(journey.key)) found.set(journey.key, journey);
		return [...found.values()];
	}
	/** Authored travel instructions saved for this map whose course uses a reference `uses` accepts. A changed road makes them Needs review. */
	assignmentsOnMap(uses: (edgeId: string) => boolean): { event: string; character: string }[] {
		const source = this.source, mapId = this.reader?.document.mapId ?? this.map?.()?.mapId; if (!source?.model?.assignments || !mapId) return [];
		const result: { event: string; character: string }[] = [];
		for (const [event, value] of source.model.assignments) for (const row of readTravelAssignments(value).assignments)
			if (row.mapId === mapId && 'edges' in row && row.edges.some(edge => uses(edge.edgeId))) result.push({ event, character: row.character });
		return result;
	}
	private updateCursor(): void {
		const root = this.root, source = this.source; if (!root || !source?.model) return;
		if (!this.active) return;
		this.closePopup();
		const history = source.history(this.mode, this.project), cursor = this.anchor();
		root.querySelector<HTMLOutputElement>('output')?.setText(this.range ? `From: ${this.steps()[this.start]?.label ?? ''} · To: ${cursor.label}` : cursor.label);
		const range = root.querySelector<HTMLInputElement>('[data-timeline-focus="cursor"]'); if (range) { range.value = String(this.cursor); range.setAttribute('aria-valuetext', cursor.label); range.setAttribute('aria-valuemin', String(this.range ? this.start : 0)); }
		const start = root.querySelector<HTMLInputElement>('[data-timeline-focus="start"]'); if (start) { start.value = String(this.start); start.setAttribute('aria-valuetext', this.steps()[this.start]?.label ?? ''); start.setAttribute('aria-valuemax', String(this.cursor)); }
		root.querySelector<HTMLElement>('.saga-maps-timeline-slider')?.setCssProps({ '--saga-range-start': `${100 * this.start / Math.max(1, this.steps().length - 1)}%`, '--saga-range-end': `${100 * this.cursor / Math.max(1, this.steps().length - 1)}%` });
		const buttons = root.querySelector('.saga-maps-timeline-scrub')?.querySelectorAll<HTMLButtonElement>('button'); if (buttons?.[0]) buttons[0].disabled = this.cursor <= (this.range ? this.start : 0); if (buttons?.[1]) buttons[1].disabled = this.cursor >= this.steps().length - 1;
		for (const remove of this.cursorListeners.splice(0)) remove();
		const members = this.members().filter(member => !this.character || member.state.character.key === this.character);
		this.renderMarkers(members);
		this.stopPlayback(); this.animationMarkers = [];
		if (this.lines && this.map) this.renderJourneys(history, cursor, members);
		else if (this.lines) {
			this.lines.empty();
			if (this.travel) for (const own of history.characters) if (!this.character || own.character.key === this.character) {
				const confirmed = new Set(members.filter(member => member.state.character.key === own.character.key && !member.state.lastConfirmed).flatMap(member => member.events.map(event => event.path)));
				const last = this.mode === 'world' ? (cursor as WorldTimeStop).events?.filter(item => confirmed.has(item.event.path)).at(-1) : null;
				const travelCursor = last ? { ...cursor, event: last.event.path, anchor: last } : cursor;
				for (const segment of source.travel(own, this.mode, travelCursor)) {
				const line = root.ownerDocument.createElementNS(SVG_NS, 'line'); line.setAttribute('class', 'saga-maps-travel-line');
				for (const [key, value] of [['x1', segment.from[0]], ['y1', segment.from[1]], ['x2', segment.to[0]], ['y2', segment.to[1]]] as const) line.setAttribute(key, String(value)); this.lines.appendChild(line);
			}
			}
		}
		this.warning?.empty();
		const missing = this.character && !members.some(member => member.spatial?.point)
			? members.filter(member => !member.state.lastConfirmed && member.events.length).at(-1) ?? members.at(-1) : null;
		if (missing && this.warning) {
			const button = this.button(this.warning, `${missing.state.character.name}: no displayable position on this map`, 'triangle-alert', () => this.showOffMap(button, missing), this.cursorListeners);
			button.addClass('saga-maps-icon-button', 'saga-maps-off-map'); button.setAttribute('aria-haspopup', 'dialog'); button.setAttribute('aria-expanded', 'false');
			button.toggleClass('is-no-confirmed-location', !missing.state.location || !missing.state.confirming.length);
		}
		this.renderIssues(root.querySelector<HTMLElement>('.saga-maps-timeline-issues')!, source.model.characterIssues, cursor);
		for (const filter of this.filters) filter.refresh();
		this.selection?.refresh?.();
	}
	private routeReader(): JourneyRouteReader | null {
		const doc = this.map?.(); if (!doc || !this.active || !this.source?.model) return null;
			const available = isAtlasJourneyMap(doc) || !isImageMap(doc) || this.imageReady();
			if (this.reader?.document !== doc || this.reader.imageAvailable !== available) { this.reader = isAtlasJourneyMap(doc) ? new AtlasJourneyReader(doc) : new TimelineRouteReader(doc, available); this.journeyCache = null; }
		return this.reader;
	}
	private deriveJourneys(destinationPath = ''): TimelineJourney[] {
		const source = this.source, reader = this.routeReader(); if (!source?.model || !reader) return [];
		const key = `${this.mode}:${this.project}:${this.character}:${this.cursor}:${this.range ? this.start : -1}:${destinationPath}`;
		if (this.journeyCache?.model === source.model && this.journeyCache.reader === reader && this.journeyCache.key === key) return this.journeyCache.result;
		const history = source.history(this.mode, this.project);
		// Assignment-only refreshes intentionally retain chronology caches. Anchor
		// against that same history, not a newly read equal-facts Event object.
		const selected = destinationPath ? history.characters.map(own => own.beats.find(beat => beat.events.some(e => e.event.path === destinationPath))?.events.find(e => e.event.path === destinationPath)).find(item => !!item) : undefined;
		const scope = selected?.[this.mode];
		const cursor = selected && scope ? { at: scope.start + (this.mode === 'world' ? selected.event.dayPart ?? 0 : 0), event: destinationPath, anchor: selected, label: selected.event.title } : this.anchor();
		const result = history.characters.filter(own => !this.character || own.character.key === this.character).flatMap(own => {
			// Same-time presentation groups do not themselves choose an Event order. Use only the resolver-confirmed final assertion.
			const current = this.mode === 'world' && !destinationPath ? worldStatesAt(own, cursor as WorldTimeStop) : [];
			const confirming = new Set(current.filter(m => !m.state.lastConfirmed).flatMap(m => m.state.confirming.map(e => e.path)));
			const last = this.mode === 'world' ? (cursor as WorldTimeStop).events?.filter(item => confirming.has(item.event.path)).at(-1) : null;
			const end = last ? { ...cursor, event: last.event.path, anchor: last } : cursor;
			return timelineJourneys(own, source.projected(own), this.mode, end, this.range && !destinationPath ? this.steps()[this.start] ?? null : null,
				reader, location => source.position(location), source.model!.assignments ?? new Map(), source.resolveReference, !destinationPath && this.range && this.start === this.cursor, destinationPath);
		});
		this.journeyCache = { model: source.model, reader, key, result }; return result;
	}
	private journeyColor(key: string): string {
		if (!this.colorSlots.has(key)) {
			const identities = this.source?.history(this.mode, '').characters.map(own => own.character.key).sort() ?? [key];
			const current = new Set(identities); for (const prior of this.colorSlots.keys()) if (!current.has(prior)) this.colorSlots.delete(prior);
			const taken = new Set(this.colorSlots.values());
			// Reserve renamed files' held slots before allocating colors to newly introduced Characters.
			for (const identity of identities) if (!this.colorSlots.has(identity)) {
				const file = this.app.vault.getAbstractFileByPath(identity), old = file ? this.colorFiles.get(file) : undefined;
				if (old !== undefined && !taken.has(old.slot)) { this.colorSlots.set(identity, old.slot); taken.add(old.slot); }
			}
			let slot = 0;
			for (const identity of identities) if (!this.colorSlots.has(identity)) {
				while (taken.has(slot)) slot++; this.colorSlots.set(identity, slot); taken.add(slot);
				const file = this.app.vault.getAbstractFileByPath(identity); if (file) this.colorFiles.set(file, { slot, path: identity });
			}
		}
		const slot = this.colorSlots.get(key) ?? 0;
		const overrides = travelCharacterColors(this.plugin.settings.mapsTravelCharacterColors, this.reader?.document.mapId ?? '');
		const file = this.app.vault.getAbstractFileByPath(key), old = file ? this.colorFiles.get(file) : undefined;
		return overrides[key] ?? (old ? overrides[old.path] : undefined) ?? travelSlotColor(slot, this.plugin.settings.mapsTravelColors);
	}
	private journeyText(journey: TimelineJourney): string {
		const anchor = journey.lastConfirmed ? `Last confirmed: ${journey.sourceEvents.map(e => `${e.title} (${[chronologyDateText(e), e.timeText].filter(Boolean).join(' ') || 'No date'})`).join('; ')}. ` : '';
		return `${this.journeyLabel(journey)} · ${journey.status === 'routed' ? 'Routed' : journey.status === 'needs-review' ? 'Needs review' : journey.status === 'direct-unrouted' ? 'Direct/unrouted' : 'No known route'}${journey.lengthKm !== undefined ? ` · ${formatKm(journey.lengthKm)}` : ''}. ${anchor}${journey.reason}${!journey.assignable ? ' Several Events confirm a stop; manual assignment requires distinct Event order.' : ''}`;
	}
	private journeyEndpoint(journey: TimelineJourney, end: 'from' | 'to'): { name: string; path: string | null } {
		const position = journey[end], location = (end === 'from' ? journey.source : journey.destination).location;
		const object = position.objectId ? (this.reader?.document.objects as readonly { id: string; lorePath?: string }[] | undefined)?.find(o => o.id === position.objectId) : undefined;
		const path = position.hierarchical && object?.lorePath ? object.lorePath : location?.path ?? null;
		return { path, name: path && path !== location?.path ? mapLabel(path) : location?.name ?? 'Unresolved Location' };
	}
	private journeyLabel(journey: TimelineJourney): string { return `${this.journeyEndpoint(journey, 'from').name} → ${this.journeyEndpoint(journey, 'to').name} · ${journey.character.name}`; }
	private renderJourneys(_history: MapsHistory, _cursor: MapsAnchor, members: TimelineMarkerMember[]): void {
		this.group?.classList.toggle('is-assigning', !!this.assignment);
		this.travelCourses.clear();
		this.lines?.empty(); this.journeys = this.travel ? this.deriveJourneys() : [];
		this.displayed = new Set(members.filter(m => m.spatial?.point).map(m => m.state.character.key));
		for (const journey of this.journeys) if (journey.points.length) this.displayed.add(journey.character.key);
		const extent = this.reader?.drawingMetric;
		if (!this.lines || !this.root) return;
		const halos = this.root.ownerDocument.createElementNS(SVG_NS, 'g'); halos.setAttribute('aria-hidden', 'true'); this.lines.appendChild(halos);
		for (const { journeys, points, count, slot } of timelineTravelStrokes(this.journeys, this.reader?.settlement?.edges ?? this.reader?.edges, this.reader?.checkpointGeometry)) {
			const journey = journeys[0]!;
			const line = this.root.ownerDocument.createElementNS(SVG_NS, 'path');
			line.setAttribute('d', points.map(path => `M${path.map(p => p.join(',')).join('L')}`).join('')); line.setAttribute('vector-effect', 'non-scaling-stroke');
			line.setAttribute('class', `saga-maps-travel-line is-${journey.status}`);
			line.style.setProperty('--saga-travel-color', this.journeyColor(journey.character.key));
			line.setAttribute('data-travel-character', journey.character.key);
			if (journey.status === 'routed') {
				// Interleaved round dots distinguish Characters on shared roads. A
				// second compound stroke gives contrast without a map-sized blur filter.
				line.setAttribute('stroke-dasharray', `1 ${4.5 * count - 1}`); line.setAttribute('stroke-dashoffset', String(slot * 4.5));
				const halo = this.root.ownerDocument.createElementNS(SVG_NS, 'path');
				for (const name of ['d', 'stroke-dasharray', 'stroke-dashoffset']) halo.setAttribute(name, line.getAttribute(name)!);
				halo.setAttribute('class', 'saga-maps-travel-halo'); halo.setAttribute('vector-effect', 'non-scaling-stroke'); halo.setAttribute('data-travel-character', journey.character.key); halo.style.setProperty('--saga-travel-color', this.journeyColor(journey.character.key)); halo.style.setProperty('opacity', String(.35 / count)); halos.appendChild(halo);
			}
			const description = journeys.length === 1 ? this.journeyText(journey) : `${journey.character.name} · ${journeys.length} ${journey.status} journeys. Choose a journey for details or Set travel route.`;
			line.setAttribute('tabindex', '0'); line.setAttribute('role', 'button'); line.setAttribute('aria-label', description);
			const title = this.root.ownerDocument.createElementNS(SVG_NS, 'title'); title.textContent = description; line.appendChild(title);
			const select = () => this.pickJourney(journeys, chosen => this.selectJourney(chosen));
			this.on(line, 'click', event => { event.stopPropagation(); select(); }, this.cursorListeners);
			this.on(line, 'pointerdown', event => event.stopPropagation(), this.cursorListeners);
			this.on(line, 'contextmenu', event => { event.preventDefault(); event.stopPropagation(); const menu = new Menu(); menu.addItem(item => item.setTitle('Set travel route').setIcon('route').onClick(() => this.pickJourney(journeys, chosen => this.beginAssignment(chosen)))); menu.addItem(item => item.setTitle('Journey details').onClick(select)); if (journeys.some(j => j.manual)) menu.addItem(item => item.setTitle('Return to automatic routing').onClick(() => this.pickJourney(journeys.filter(j => j.manual), chosen => { void this.saveAssignment(chosen, null); }))); menu.showAtMouseEvent(event as MouseEvent); }, this.cursorListeners);
			this.on(line, 'keydown', raw => { const event = raw as KeyboardEvent; if (event.key === 'Enter' || event.key === ' ') { event.preventDefault(); event.stopPropagation(); select(); } }, this.cursorListeners);
			this.lines.appendChild(line);
		}
		for (const journey of this.journeys.filter(j => j.lastConfirmed && j.points.length)) {
				const cue = this.root.ownerDocument.createElementNS(SVG_NS, 'circle'); cue.setAttribute('cx', '0'); cue.setAttribute('cy', '0'); cue.setAttribute('data-x', String(journey.points[0]![0])); cue.setAttribute('data-y', String(journey.points[0]![1])); cue.setAttribute('r', '3'); cue.setAttribute('class', 'saga-maps-travel-last-confirmed'); cue.setAttribute('vector-effect', 'non-scaling-stroke');
				const label = this.root.ownerDocument.createElementNS(SVG_NS, 'title'); label.textContent = `Last confirmed · ${journey.sourceEvents.map(e => `${e.title} · ${chronologyDateText(e)}`).join('; ')}`; cue.appendChild(label); this.lines.appendChild(cue);
		}
		const chosen = this.journeys.find(j => j.key === this.selectedJourney);
		if (chosen?.points.length) {
			const path = this.root.ownerDocument.createElementNS(SVG_NS, 'path'); path.setAttribute('class', `saga-maps-travel-line is-${chosen.status} is-selected`); path.setAttribute('d', `M${chosen.points.map(p => p.join(',')).join('L')}`); path.setAttribute('vector-effect', 'non-scaling-stroke'); path.setAttribute('aria-hidden', 'true'); path.setAttribute('data-travel-character', chosen.character.key); path.style.setProperty('--saga-travel-color', this.journeyColor(chosen.character.key)); this.lines.appendChild(path);
		}
		// Playback is proportional to each journey's shown travel time, on this map's scale.
		const leg = extent ? this.playbackLeg(extent) : undefined;
		if (extent) for (const key of this.displayed) {
			if (this.displayed.size > 3 && !this.character && key !== chosen?.character.key) continue;
			const course = timelineTravelCourse(this.journeys.filter(journey => journey.character.key === key), extent, leg); if (!course.parts.length) continue;
			this.travelCourses.set(key, course);
			// Local SVG units are physical kilometres. Native dash progression therefore follows physical arc length even on non-square maps.
			this.animationMarkers.push(...createTravelMarkers(this.lines, key, this.journeyColor(key), extent, `saga-travel-glow-${this.id}-${this.colorSlots.get(key)}`));
		}
		this.refreshTrailWidth(); this.play();
	}
	private refreshTrailWidth(matrix = this.svg?.getScreenCTM?.()): void {
		const extent = this.reader?.drawingMetric;
		for (const cue of Array.from(this.lines?.querySelectorAll<SVGElement>('.saga-maps-travel-last-confirmed, .saga-maps-travel-checkpoint') ?? [])) {
			const sx = Math.hypot(matrix?.a ?? 720, matrix?.b ?? 0), sy = Math.hypot(matrix?.c ?? 0, matrix?.d ?? 720);
			const transform = `translate(${cue.getAttribute('data-x')} ${cue.getAttribute('data-y')}) scale(${1 / Math.max(1, sx)} ${1 / Math.max(1, sy)})`;
			if (cue.getAttribute('transform') !== transform) cue.setAttribute('transform', transform);
		}
		if (!extent) return;
		resizeTravelMarkers(this.animationMarkers, extent, matrix ?? null);
	}
	private refreshColors(): void { for (const path of Array.from(this.lines?.querySelectorAll<SVGElement>('[data-travel-character]') ?? [])) path.style.setProperty('--saga-travel-color', this.journeyColor(path.getAttribute('data-travel-character')!)); }
	private stopPlayback(): void { this.playbackEpoch++; this.opacityPlayback.clear(); for (const animation of this.animations.splice(0)) { animation.onfinish = null; animation.cancel(); } for (const { node, replay } of this.animationMarkers) { node.classList.remove('is-playing'); replay.classList.remove('is-playing'); } }
	private play(replay = false): void {
		this.stopPlayback();
		if (!this.enabled || !this.active || !this.travel || this.assignment || this.planning || this.source?.current === false || this.svg?.ownerDocument.hidden) return;
		const keys = travelAnimationKeys(this.displayed, this.character, replay || this.loop, replay ? false : this.reduced);
		// With many Characters Replay is deliberate: play only a selected journey, or request a Character filter.
		if (replay && this.displayed.size > 3 && !this.character) {
			const selected = this.journeys.find(j => j.key === this.selectedJourney); if (selected) keys.add(selected.character.key);
			else { new Notice('Choose a character or journey to replay.'); return; }
		}
		const epoch = this.playbackEpoch, eligible = [...keys].filter(key => this.travelCourses.has(key));
		const scale = this.reader?.document.scale;
		const sampledOpacity = (!!this.reader && (isImageMap(this.reader.document) || isAtlasJourneyMap(this.reader.document)) || scale === 'region' || scale === 'country' || scale === 'continent' || scale === 'world') && !!this.svg?.ownerDocument.defaultView?.requestAnimationFrame;
		for (const key of eligible) {
			const course = this.travelCourses.get(key)!, markers = this.animationMarkers.filter(p => p.key === key);
			const draw = (index: number, initial: boolean): void => {
				if (epoch !== this.playbackEpoch) return;
				const part = course.parts[index]!, own: Animation[] = [];
				// Each part plays for its journeys' playback times, joined legs changing speed at their boundaries. On the Atlas
				// the scale follows the zoom; `refreshViewport` retimes running animations.
				const playback = this.partPlayback(part), { duration, lag } = travelDuration(playback.timing.raw, this.appliedScale = this.playbackScale());
				for (const { node, echo, replay: staticPath } of [...markers].sort((a, b) => a.echo - b.echo)) if (typeof node.animate === 'function' && (!this.reduced || echo === 0)) {
					const target = this.reduced ? staticPath : node;
					if (this.reduced) staticPath.setAttribute('d', course.parts.map(p => p.d).join(''));
					else node.style.offsetPath = `path("${part.d}")`;
					target.classList.add('is-playing');
					const nativeFrames: Keyframe[] = this.reduced ? sampledOpacity ? [{}, {}, {}] : [{ opacity: 0 }, { opacity: .6 }, { opacity: 0 }] : playback.frames(echo, sampledOpacity);
					const animation = this.reduced ? target.animate(nativeFrames, { duration: 700, iterations: 1 })
						: target.animate(nativeFrames, { duration, delay: (initial && eligible.length > 1 ? [...keys].indexOf(key) * 8500 / 3 : 0) + echo * lag, iterations: this.loop && course.parts.length === 1 ? Infinity : 1, easing: 'linear' });
					if (!this.reduced) this.animationTimes.set(animation, { raw: playback.timing.raw, duration });
					if (sampledOpacity) this.opacityPlayback.add(animation, target, echo, this.reduced);
					animation.onfinish = () => { this.opacityPlayback.remove(animation); target.classList.remove('is-playing'); }; own.push(animation); this.animations.push(animation);
				}
				const last = own[own.length - 1];
				if (last) last.onfinish = () => {
					if (epoch !== this.playbackEpoch) return;
					for (const animation of own) { this.opacityPlayback.remove(animation); animation.onfinish = null; animation.cancel(); }
					this.animations = this.animations.filter(animation => !own.includes(animation)); for (const { node, replay } of markers) { node.classList.remove('is-playing'); replay.classList.remove('is-playing'); }
					if (!this.reduced && index + 1 < course.parts.length) draw(index + 1, false);
					else if (!this.reduced && this.loop) draw(0, false);
				};
			};
			draw(0, true);
		}
	}
	private showTravelOptions(trigger: HTMLElement): void {
		const popup = this.makePopup(trigger, 'Travel colors'); if (!popup) return;
		popup.addClass('saga-maps-travel-colors');
		const mapId = this.routeReader()?.document.mapId; if (!mapId) { this.closePopup(); return; }
		const characters = this.source?.history(this.mode, this.project).characters.filter(own => this.displayed.has(own.character.key)).map(own => own.character) ?? [];
		if (!characters.length) { popup.createDiv({ cls: 'saga-maps-muted', text: 'No displayed Characters on this map.' }); this.positionPopup(trigger, popup); return; }
		const inputs = new Map<string, HTMLInputElement>();
		for (const character of characters) {
			const label = popup.createEl('label', { cls: 'saga-maps-travel-color', text: character.name });
			inputs.set(character.key, label.createEl('input', { type: 'color', value: this.journeyColor(character.key), attr: { 'aria-label': `Travel color: ${character.name}` } }));
		}
		const message = popup.createDiv({ cls: 'saga-maps-warning', attr: { role: 'status' } }); message.hidden = true;
		const actions = popup.createDiv('saga-maps-travel-color-actions');
		const save = this.button(actions, 'Save colors', 'check', () => {
			save.disabled = true;
			void this.saveTravelColors(mapId, Object.fromEntries([...inputs].map(([key, input]) => [key, input.value])))
				.then(() => { if (this.popup === popup) this.closePopup(true); })
				.catch(error => { message.hidden = false; message.setText(error instanceof Error ? error.message : String(error)); save.disabled = false; });
		}, this.popupListeners);
		save.addClass('saga-maps-icon-button');
		this.button(actions, 'Cancel', 'x', () => this.closePopup(true), this.popupListeners).addClass('saga-maps-icon-button');
		this.positionPopup(trigger, popup); popup.focus();
	}
	private async saveTravelColors(mapId: string, draft: Record<string, string>): Promise<void> {
		if (Object.values(draft).some(color => !/^#[0-9a-f]{6}$/iu.test(color))) throw new Error('Choose valid Character colors.');
		if (new Set(Object.values(draft).map(color => color.toLowerCase())).size !== Object.keys(draft).length) throw new Error('Choose different colors for the displayed Characters.');
		const before = this.plugin.settings.mapsTravelCharacterColors, own = { ...travelCharacterColors(before, mapId), ...draft };
		for (const key of Object.keys(draft)) {
			const file = this.app.vault.getAbstractFileByPath(key), prior = file ? this.colorFiles.get(file)?.path : undefined;
			if (prior && prior !== key && !this.app.vault.getAbstractFileByPath(prior)) delete own[prior];
		}
		const next = { ...before, [mapId]: own }; this.plugin.settings.mapsTravelCharacterColors = next;
		if (this.map?.()?.mapId === mapId) this.refreshColors();
		try {
			await this.plugin.saveData(this.plugin.settings);
			for (const key of Object.keys(draft)) { const file = this.app.vault.getAbstractFileByPath(key), slot = this.colorSlots.get(key); if (file && slot !== undefined) this.colorFiles.set(file, { slot, path: key }); }
			this.app.workspace.trigger('saga-maps-travel-colors-changed', mapId);
		}
		catch (error) { if (this.plugin.settings.mapsTravelCharacterColors === next) this.plugin.settings.mapsTravelCharacterColors = before; if (this.map?.()?.mapId === mapId) this.refreshColors(); throw error; }
	}
	private showJourneys(): void {
		const journeys = this.deriveJourneys();
		if (!journeys.length) { new Notice('No journeys on this map in the selected interval.'); return; }
		this.pickJourney(journeys, chosen => this.selectJourney(chosen));
	}
	private selectJourney(journey: TimelineJourney): void {
		this.closePopup(); this.closeJourneyPicker(); this.cancelAssignment();
		this.selected = `journey:${journey.key}`; this.updateCursor();
	}
	private pickJourney(journeys: TimelineJourney[], choose: (journey: TimelineJourney) => void): void {
		if (journeys.length === 1) { choose(journeys[0]!); return; }
		const trigger = this.root?.querySelector<HTMLElement>('[data-timeline-focus="journeys"]'); if (!trigger) return;
		const model = this.source?.model, popup = this.makePopup(trigger, 'Choose a journey'); if (!popup) return;
		popup.addClass('saga-maps-journey-selector');
		const host = popup.createDiv(), input = host.createEl('input', { type: 'search', placeholder: 'Find journey', attr: { 'aria-label': 'Find journey' } });
		const labels = journeys.map(journey => this.journeyLabel(journey)), counts = new Map<string, number>();
		for (const label of labels) counts.set(label, (counts.get(label) ?? 0) + 1);
		const choices = journeys.map((journey, index) => {
			const label = labels[index]!, date = [chronologyDateText(journey.destination), journey.destination.timeText].filter(Boolean).join(' ');
			const title = counts.get(label)! > 1 ? `${label} · ${date} (${index + 1})` : label;
			return { title, path: `${title} · Journey ${index + 1}`, journey, icon: { icon: 'route', color: this.journeyColor(journey.character.key) } };
		});
		const picker = bindSearchDropdown(host, input, `journeys-${this.id}`, choices, choice => {
			const current = this.enabled && this.active && this.source?.model === model;
			this.closePopup(true); if (current) choose(choice.journey);
		});
		this.journeyPicker = picker;
		this.popupListeners.push(() => { picker.dispose(); if (this.journeyPicker === picker) this.journeyPicker = null; });
		// Handle Escape before the shared dropdown consumes it, closing the whole selector.
		const escape = (event: KeyboardEvent) => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closePopup(true); } };
		popup.addEventListener('keydown', escape, true); this.popupListeners.push(() => popup.removeEventListener('keydown', escape, true));
		// Show before focusing: top-layer popovers cannot focus their hidden inputs.
		popup.showPopover?.(); picker(); this.positionPopup(trigger, popup);
	}
	private closeJourneyPicker(): void { if (this.journeyPicker) this.closePopup(); }
	private renderTravelDetails(panel: HTMLElement, key: string): boolean {
		this.clearDetails();
		const header = panel.createDiv('saga-maps-panel-header'); header.createEl('h3', { text: 'Journey details' });
		this.button(header, 'Close details', 'x', () => { this.cancelAssignment(); this.selected = ''; this.refreshSelection(); }, this.detailListeners).addClass('saga-maps-icon-button');
		// Keys contain only transient, stable Event/Character identities, never authored route data.
		let identity: unknown; try { identity = JSON.parse(key); } catch { identity = null; }
		const path: unknown = Array.isArray(identity) && Array.isArray(identity[2]) ? identity[2][0] : null;
		const journey = typeof path === 'string' ? this.deriveJourneys(path).find(j => j.key === key) : null;
		if (!journey) {
			if (this.travelDraft) this.cancelAssignment();
			panel.createDiv({ cls: 'saga-maps-warning', text: 'This journey is unavailable in the current Timeline scope. Choose a journey again or review its confirming Events.' });
			const event = this.source?.model?.events.find(item => item.event.path === path)?.event;
			if (event) { this.button(panel, 'Open confirming event', 'calendar-range', () => this.open(event.path), this.detailListeners); this.renderJourneyDetails(panel, event); }
			return true;
		}
		const from = this.journeyEndpoint(journey, 'from'), to = this.journeyEndpoint(journey, 'to');
		const identityPanel = panel.createDiv('saga-maps-detail-identity'), heading = identityPanel.createDiv('saga-maps-detail-heading');
		heading.createEl('h2', { text: `${from.name} → ${to.name}` }); heading.createSpan({ cls: 'saga-maps-muted', text: 'Travel journey' });
		this.travelPanel = panel;
		const travel = this.transportationOf(journey), units = this.travelUnits(), distance = this.travelDistance(journey);
		const times: TravelFact[] = travel.match.state === 'set' ? travelTimeFacts(travel.match.record, distance, units) : [];
		const facts = panel.createEl('dl', { cls: 'saga-maps-facts' });
		for (const [label, value, title] of [
			['Character', journey.character.name], ['Start', from.name], ['Finish', to.name],
			['Route', journey.status === 'routed' ? journey.manual ? 'Manually assigned' : 'Suggested route' : journey.status === 'needs-review' ? 'Needs review' : journey.status === 'direct-unrouted' ? 'Direct/unrouted' : 'No known route'],
			['Distance', journey.lengthKm !== undefined ? `${formatKm(journey.lengthKm)}${this.reader && isAtlasJourneyMap(this.reader.document) ? ', estimated' : this.reader && isImageMap(this.reader.document) ? journey.status==='routed' ? ' · drawn path' : ' · direct map-scale' : ''}` : this.reader && isImageMap(this.reader.document) ? 'Not calibrated / unavailable' : 'Unavailable'],
			['Transportation', travel.match.state === 'set' ? transportationText(travel.match.record) : transportationStateText(travel.match.state)],
			...times.map(fact => [fact.label, fact.value, fact.title]),
			[journey.lastConfirmed ? 'Last confirmed start' : 'Start confirmed', journey.sourceEvents.map(e => [chronologyDateText(e), e.timeText].filter(Boolean).join(' ') || 'No date').join('; ')],
			['Finish confirmed', journey.destinationEvents.map(e => [chronologyDateText(e), e.timeText].filter(Boolean).join(' ') || 'No date').join('; ')],
		] as [string, string, string?][]) {
			const row = facts.createDiv('saga-maps-fact'); row.createEl('dt', { text: label });
			const detail = row.createEl('dd', { text: value });
			if (title) { detail.setAttribute('title', title); detail.setAttribute('aria-description', title); }
		}
		panel.createDiv({ cls: journey.status === 'needs-review' ? 'saga-maps-warning' : 'saga-maps-hint', text: journey.reason });
		if (times.length && units.reason) panel.createDiv({ cls: 'saga-maps-hint', text: travelUnitsNote(units) });
		this.renderTransportationReview(panel, journey, travel);
		const drafting = this.travelDraft?.key === journey.key;
		this.travelBody = drafting ? panel.createDiv('saga-maps-transportation') : null;
		this.journeyActions?.(panel, journey);
		const actions = panel.createDiv('saga-maps-detail-actions');
		for (const [label, endpoint] of [['Open start location', from], ['Open finish location', to]] as const) if (endpoint.path) this.button(actions, label, 'map-pin', () => this.open(endpoint.path!), this.detailListeners);
		if (!this.assignment && !drafting) {
			const assign = this.button(actions, journey.manual ? 'Edit assigned route' : 'Set travel route', 'route', () => this.beginAssignment(journey), this.detailListeners);
			assign.disabled = !journey.assignable || !(this.reader?.checkpoint && (isAtlasJourneyMap(this.reader.document) || !isImageMap(this.reader.document) || this.reader.imageAvailable));
			if (!journey.assignable) assign.title = 'Resolve distinct event order before assigning a manual route.';
			if (journey.manual) this.button(actions, 'Return to automatic routing', 'undo-2', () => { void this.saveAssignment(journey, null); }, this.detailListeners);
			// A changed Location offers Keep or Remove instead, and a malformed property only its repair in the note.
			if (!travel.malformed && travel.match.state !== 'locations-changed') {
				const existing = travel.match.state === 'set' ? travel.match.record : null;
				const set = this.button(actions, existing ? 'Edit transportation' : 'Set transportation', 'footprints', () => this.beginTransportation(journey, existing), this.detailListeners);
				set.setAttribute('data-travel-field', 'open');
				set.disabled = !journey.assignable || !journey.source.location?.path || !journey.destination.location?.path;
				if (!journey.assignable) set.title = 'Resolve distinct event order before setting transportation.';
				else if (set.disabled) set.title = 'Both Events need a Location note.';
			}
		}
		this.travelFooter = drafting ? panel.createDiv('saga-maps-detail-actions saga-maps-transportation-actions') : null;
		if (drafting) this.renderTransportationDraft();
		this.assignmentBody = this.reader?.checkpoint ? panel.createDiv('saga-maps-travel-body') : null;
		this.assignmentPanel = panel.createDiv('saga-maps-travel-editor saga-maps-detail-primary'); this.renderAssignment();
		const confirmations = panel.createEl('details', { cls: 'saga-maps-travel-confirmations' }); confirmations.createEl('summary', { text: 'Confirming events' });
		for (const [label, events] of [['Start', journey.sourceEvents], ['Finish', journey.destinationEvents]] as const) for (const event of events)
			this.button(confirmations, `${label}: ${event.title}`, 'calendar-range', () => this.open(event.path), this.detailListeners);
		return true;
	}
	private renderJourneyDetails(panel: HTMLElement, event: TimelineEventItem): void {
		if (!this.map || !this.active) return;
		const journeys = this.deriveJourneys(event.path).filter(j => j.destinationEvents.some(e => e.path === event.path));
		for (const journey of journeys) {
			const row = panel.createDiv('saga-maps-travel-detail');
			row.style.setProperty('--saga-travel-color', this.journeyColor(journey.character.key));
			this.button(row, `Journey details: ${this.journeyLabel(journey)}`, 'route', () => this.selectJourney(journey), this.detailListeners);
		}
		this.renderBrokenTransportation(panel, event);
		const source = this.source, reading = readTravelAssignments(source?.model?.assignments?.get(event.path));
		if (reading.error) panel.createDiv({ cls: 'saga-maps-warning', text: reading.error });
		for (const assigned of reading.assignments) {
			const character = source && travelReference(assigned.character, event.path, source.resolveReference);
			if (journeys.some(j => j.manual && j.character.path === character && assigned.mapId === this.reader?.document.mapId)) continue;
			const row = panel.createDiv('saga-maps-travel-detail');
			row.createDiv({ cls: 'saga-maps-warning', text: `Needs review / unavailable in this interval: ${assigned.character} · map ${assigned.mapId}. Check its Character, source Event, confirmed Locations and owning map.` });
			this.button(row, 'Return to automatic routing', 'undo-2', () => {
				void source?.removeAssignment(event, assigned, () => this.enabled && this.active && this.source === source).then(() => { this.journeyCache = null; this.update(); }).catch(error => new Notice(String(error)));
			}, this.detailListeners);
		}
	}
	private beginAssignment(journey: TimelineJourney): void {
		if (!journey.assignable) { new Notice('Resolve distinct event order before assigning a manual route.'); return; }
		const reader = this.routeReader(); if (!reader?.checkpoint || !this.canAssign()) { new Notice('Finish the current map edit and use a current accepted road network.'); return; }
		this.closePopup(); this.closeJourneyPicker(); this.stopPlayback(); this.cancelAssignment(); this.travel = true;
		this.assignment = { journey, reader, edges: journey.manual && journey.status === 'routed' ? [...journey.edges] : [], error: '', busy: false };
		if (reader.checkpoint) {
			const saved = journey.assignment && (journey.assignment.version === 2 || journey.assignment.version === 3 || journey.assignment.version === 5 || journey.assignment.version === 6) ? journey.assignment : null;
			this.assignment.routing = { profile: saved?.profile ?? 'shortest', checkpoints: saved ? saved.checkpoints.map(p => ({ ...reader.checkpoint!.currentCheckpoint(p) })) : [], suggestions: [], preview: null, move: null, legacy: journey.assignment?.version === 1 ? journey.assignment : null };
			if (saved) {
				const path = reader.assigned(journey.from, journey.to, saved);
				this.assignment.routing.preview = { ...path, profile: saved.profile };
				this.assignment.error = path.status !== 'routed' ? path.reason : '';
			} else if (this.assignment.routing.legacy) {
				this.assignment.routing.preview = { ...reader.assigned(journey.from, journey.to, this.assignment.routing.legacy), profile: 'shortest' };
			} else this.recalculateCheckpoints();
		}
		this.selected = `journey:${journey.key}`; this.update();
		(this.assignmentBody ?? this.assignmentPanel)?.querySelector<HTMLElement>('.saga-maps-travel-assignment')?.focus();
	}
	private cancelAssignment(): void {
		this.endHold();
		if (this.travelDraft) {
			this.travelDraft = null; for (const remove of this.travelListeners.splice(0)) remove();
			this.travelBody?.empty(); this.travelFooter?.empty();
		}
		this.group?.classList.remove('is-assigning');
		this.assignment = null; for (const remove of this.assignmentListeners.splice(0)) remove(); this.assignmentPanel?.empty(); this.assignmentBody?.empty(); this.lines?.querySelector('.saga-maps-travel-preview')?.remove(); this.lines?.querySelector('.saga-maps-travel-network')?.remove(); this.lines?.querySelector('.saga-maps-travel-checkpoints')?.remove();
	}
	private bindAssignmentSelection(svg: SVGSVGElement): void {
		let down: { x: number; y: number } | null = null;
		const select = (raw: Event) => {
			const session = this.assignment; if (!session) return;
			const event = raw as KeyboardEvent;
			if (event.type === 'keydown' && event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); this.cancelAssignment(); this.update(); return; }
			if (session.routing) {
				const pointer = raw as MouseEvent;
				if (raw.type === 'pointerdown') {
					down = { x: pointer.clientX, y: pointer.clientY };
					const marker = (raw.target as Element | null)?.closest?.('[data-checkpoint]');
					if (marker && pointer.button === 0 && !session.busy) this.beginHold(marker as SVGElement, pointer);
					return;
				}
				if (raw.type === 'click' && this.dropped) { this.dropped = false; pointer.preventDefault(); pointer.stopImmediatePropagation(); return; }
				if (raw.type === 'click' && down && Math.hypot(pointer.clientX - down.x, pointer.clientY - down.y) > 5) return;
				this.selectCheckpoint(raw); return;
			}

		};
		// Image-stage pointer capture retargets the eventual click to its outer SVG.
		// Keep coordinates on the normalized plane, but listen at that capture owner.
		const target = svg.closest<SVGElement | HTMLElement>('.saga-image-map-surface, .saga-atlas-surface') ?? svg;
		for (const type of ['pointerdown', 'click', 'keydown', 'contextmenu']) { target.addEventListener(type, select, true); this.lifecycleListeners.push(() => target.removeEventListener(type, select, true)); }
	}
	/** Press and hold a checkpoint marker for `CHECKPOINT_HOLD_MS`, then drag it: the marker follows the pointer, and release places it as a click
	 * would (on a road, or on the Atlas at a free spot). Moving first is a pan or a click, as before. While dragging, pointer and mouse moves stop
	 * here, so the map doesn't pan underneath; Escape or a cancelled pointer puts the checkpoint back. */
	private beginHold(marker: SVGElement, event: MouseEvent): void {
		this.endHold();
		const index = Number(marker.getAttribute('data-checkpoint')), view = marker.ownerDocument.defaultView; if (!view || !Number.isInteger(index)) return;
		const hold: NonNullable<typeof this.hold> = { index, marker, start: { x: event.clientX, y: event.clientY }, view, dragging: false, remove: [],
			timer: view.setTimeout(() => {
				const draft = this.assignment?.routing; if (this.hold !== hold || !draft || this.assignment?.busy || !draft.checkpoints[index]) { this.endHold(); return; }
				hold.dragging = true; draft.move = index; marker.classList.add('is-dragging'); this.group?.classList.add('is-dragging-checkpoint');
			}, CHECKPOINT_HOLD_MS) };
		this.hold = hold;
		const listen = (type: string, run: (event: Event) => void) => { view.addEventListener(type, run, true); hold.remove.push(() => view.removeEventListener(type, run, true)); };
		const swallow = (event: Event) => { event.preventDefault(); event.stopImmediatePropagation(); };
		listen('pointermove', raw => {
			const pointer = raw as PointerEvent; if (this.hold !== hold) return;
			if (!hold.dragging) { if (Math.hypot(pointer.clientX - hold.start.x, pointer.clientY - hold.start.y) > 5) this.endHold(); return; }
			swallow(pointer);
			const point = this.planePoint(pointer.clientX, pointer.clientY); if (!point) return;
			marker.setAttribute('data-x', String(point[0])); marker.setAttribute('data-y', String(point[1])); this.refreshTrailWidth();
		});
		listen('mousemove', raw => { if (this.hold === hold && hold.dragging) swallow(raw); });
		listen('pointerup', raw => {
			const pointer = raw as PointerEvent; if (this.hold !== hold) return;
			if (!hold.dragging) { this.endHold(); return; }
			// The release itself reaches the map, so no pan handler is left mid-gesture; only its click is consumed.
			this.endHold(); this.dropped = true; view.setTimeout(() => { this.dropped = false; }, 0);
			this.placeCheckpoint(pointer.clientX, pointer.clientY);
		});
		listen('pointercancel', () => { if (this.hold !== hold) return; const dragging = hold.dragging; this.endHold(); if (dragging) this.dropMove(); });
		listen('keydown', raw => { if (this.hold !== hold || !hold.dragging || (raw as KeyboardEvent).key !== 'Escape') return; swallow(raw); this.endHold(); this.dropMove(); });
	}
	/** Ends a press or drag without placing anything. */
	private endHold(): void {
		const hold = this.hold; if (!hold) return;
		this.hold = null; hold.view.clearTimeout(hold.timer); for (const remove of hold.remove.splice(0)) remove();
		hold.marker.classList.remove('is-dragging'); this.group?.classList.remove('is-dragging-checkpoint');
	}
	/** A cancelled drag: the checkpoint stays where it was. */
	private dropMove(): void { const draft = this.assignment?.routing; if (!draft) return; draft.move = null; this.renderAssignment(); }
	private planePoint(clientX: number, clientY: number): MapPoint | null {
		const matrix = this.svg?.getScreenCTM?.(); if (!matrix) return null;
		const determinant = matrix.a * matrix.d - matrix.b * matrix.c; if (!determinant) return null;
		const x = clientX - matrix.e, y = clientY - matrix.f;
		return [(matrix.d * x - matrix.c * y) / determinant, (-matrix.b * x + matrix.a * y) / determinant];
	}
	/** Adds a checkpoint at a screen position, or moves the one being moved there: snapped to a road within ten pixels, else (the Atlas) free. */
	private placeCheckpoint(clientX: number, clientY: number): void {
		const session = this.assignment, draft = session?.routing, reader = session?.reader.checkpoint; if (!session || !draft || !reader || session.busy) return;
		const matrix = this.svg?.getScreenCTM?.(), point = this.planePoint(clientX, clientY); if (!matrix || !point) return;
		try {
			if (draft.move === null && draft.checkpoints.length >= 16) throw new Error('A journey supports at most 16 checkpoints. Move or remove one first.');
			const metresPerPixel = Math.max(reader.extent.widthKm * 1000 / Math.hypot(matrix.a, matrix.b), reader.extent.heightKm * 1000 / Math.hypot(matrix.c, matrix.d));
			let snapped: DraftCheckpoint;
			try { snapped = reader.snap(point, Math.min(reader.snapLimitMetres, metresPerPixel * 10)); }
			catch (error) { if (!this.freeCheckpoints(session.reader)) throw error; snapped = { edgeId: '', hash: '', fraction: 0, point, free: true }; }
			if (draft.move === null) draft.checkpoints.push(snapped); else draft.checkpoints[draft.move] = snapped;
			draft.move = null;
		} catch (error) { draft.move = null; session.error = error instanceof Error ? error.message : 'Choose a valid road.'; this.renderAssignment(); return; }
		this.recalculateCheckpoints(); this.renderAssignment();
	}
	private recalculateCheckpoints(): void {
		const session = this.assignment, draft = session?.routing, reader = session?.reader.checkpoint; if (!session || !draft || !reader) return;
		draft.legacy = null;
		draft.preview = null; draft.suggestions = []; session.edges = [];
		// A spot off the saved roads can't be routed until a course through it is saved; the draft says so instead.
		if (draft.checkpoints.some(point => point.free)) { session.error = ''; return; }
		try {
			draft.suggestions = reader.suggestions(session.journey.from, session.journey.to, draft.checkpoints);
			draft.preview = draft.suggestions.find(s => s.profile === draft.profile) ?? draft.suggestions[0] ?? null;
			if (draft.preview) { draft.profile = draft.preview.profile; session.edges = [...draft.preview.edges]; session.error = ''; }
			else session.error = 'No connected road route through these checkpoints. Move or remove a checkpoint, or review endpoint road access.';
		} catch (error) { session.error = error instanceof Error ? error.message : 'Road routing is unavailable.'; }
	}
	private selectCheckpoint(raw: Event): void {
		const session = this.assignment, draft = session?.routing, reader = session?.reader.checkpoint; if (!session || !draft || !reader) return;
		const event = raw as MouseEvent & KeyboardEvent, target = raw.target as Element | null, cp = target?.closest?.('[data-checkpoint]'), index = cp ? Number(cp.getAttribute('data-checkpoint')) : null;
		if (event.shiftKey || event.type === 'contextmenu') return;
		if (event.type === 'keydown') {
			if (index === null || !['Enter', ' ', 'Delete', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown'].includes(event.key)) return;
			event.preventDefault(); event.stopImmediatePropagation(); if (session.busy) return;
			if (event.key === 'Delete') { draft.checkpoints.splice(index, 1); draft.move = null; }
			else if (event.key === 'Enter' || event.key === ' ') { draft.move = index; this.renderAssignment(); return; }
			else if (event.altKey && (event.key === 'ArrowUp' || event.key === 'ArrowDown')) {
				const next = index + (event.key === 'ArrowUp' ? -1 : 1); if (next < 0 || next >= draft.checkpoints.length) return;
				[draft.checkpoints[index], draft.checkpoints[next]] = [draft.checkpoints[next]!, draft.checkpoints[index]!];
			} else {
				const current = draft.checkpoints[index]!, edge = reader.edges.get(current.edgeId); if (!edge || reader.checkpointError(current)) return;
				const fraction = Math.max(0, Math.min(1, current.fraction + (event.key === 'ArrowLeft' || event.key === 'ArrowDown' ? -.01 : .01)));
				draft.checkpoints[index] = { ...current, fraction, point: reader.at(edge, fraction) };
			}
		} else {
			if (event.type !== 'click' || event.button !== 0) return;
			event.preventDefault(); event.stopImmediatePropagation(); if (session.busy) return;
			if (index !== null) { draft.move = index; this.renderAssignment(); return; }
			this.placeCheckpoint(event.clientX, event.clientY); return;
		}
		this.recalculateCheckpoints(); this.renderAssignment();
		if (event.type === 'keydown' && index !== null) this.lines?.querySelector<SVGElement>(`[data-checkpoint="${Math.min(index, draft.checkpoints.length - 1)}"]`)?.focus();
	}
	/** Only a map that can fetch a road course through a spot accepts checkpoints off its saved roads. */
	private freeCheckpoints(reader: JourneyRouteReader): boolean { return !!this.checkpointRoads && isAtlasJourneyMap(reader.document); }
	private renderCheckpointAssignment(panel: HTMLElement): void {
		const session = this.assignment!, draft = session.routing!, reader = session.reader.checkpoint!, free = this.freeCheckpoints(session.reader), offRoad = draft.checkpoints.some(point => point.free);
		const profileLabel = (profile: TravelProfile) => profile === 'back-streets' && session.reader.document.scale !== 'city' ? 'Back roads' : TRAVEL_PROFILES.find(([value]) => value === profile)![1];
		if (this.lines && !this.lines.querySelector('.saga-maps-travel-network')) {
			const surface = panel.ownerDocument.createElementNS(SVG_NS, 'rect'); surface.setAttribute('class', 'saga-maps-travel-network saga-maps-travel-surface');
			surface.setAttribute('width', '1'); surface.setAttribute('height', '1'); surface.setAttribute('aria-hidden', 'true'); this.lines.appendChild(surface);
		}
		panel.createDiv({ text: draft.move === null ? free ? 'Click a road to add a checkpoint, or any other spot to fetch a road course through it. Hold a checkpoint to drag it. Drag the map to pan; scroll to zoom.' : 'Click a road to add a checkpoint. Hold a checkpoint to drag it. Drag the map to pan; scroll to zoom.'
			: free ? `Click a road, or any other spot, to move checkpoint ${draft.move + 1}.` : `Click a road to move checkpoint ${draft.move + 1}.` });
		const choices = panel.createDiv('saga-maps-control-group'); choices.setAttribute('aria-label', 'Suggested routes');
		for (const suggestion of draft.suggestions) {
			const label = profileLabel(suggestion.profile);
			const button = this.button(choices, `${label} · ${suggestion.lengthKm===undefined?'Not calibrated':formatKm(suggestion.lengthKm)}`, 'route', () => { draft.preview = suggestion; draft.profile = suggestion.profile; session.edges = [...suggestion.edges]; session.error = ''; this.renderAssignment(); }, this.assignmentListeners);
			button.addClass('saga-maps-toggle'); button.toggleClass('is-active', draft.preview === suggestion); button.setAttribute('aria-pressed', String(draft.preview === suggestion)); button.disabled = session.busy;
		}
		panel.createDiv({ cls: 'saga-maps-hint', text: draft.preview?.status === 'routed' ? `${session.journey.manual && !draft.suggestions.length ? 'Accepted route' : profileLabel(draft.profile)} · ${draft.preview.lengthKm===undefined?'Not calibrated':formatKm(draft.preview.lengthKm)} · ${draft.checkpoints.length}/16 checkpoints` : offRoad ? 'A checkpoint is off the saved roads. Fetch a road course through the checkpoints below, or move it onto a road.' : 'No complete road route selected.' });
		if (draft.legacy) panel.createDiv({ cls: 'saga-maps-hint', text: 'This assignment predates checkpoints. Its exact accepted route is restored. Add checkpoints or choose Recalculate suggestions to explicitly draft a replacement.' });
		const list = panel.createDiv('saga-maps-travel-checkpoint-list');
		draft.checkpoints.forEach((checkpoint, i) => {
			const row = list.createDiv('saga-maps-control-group'), error = checkpoint.free ? '' : reader.checkpointError(checkpoint);
			row.createSpan({ text: `Checkpoint ${i + 1}${checkpoint.free ? ' · Off the saved roads' : error ? ' · Needs review' : ''}` });
			if (error) row.createSpan({ cls: 'saga-maps-warning', text: error });
			for (const [label, icon, run, disabled] of [
				['Move', 'move', () => { draft.move = i; }, false],
				['Earlier', 'arrow-up', () => { [draft.checkpoints[i - 1], draft.checkpoints[i]] = [draft.checkpoints[i]!, draft.checkpoints[i - 1]!]; draft.move = null; this.recalculateCheckpoints(); }, !i],
				['Later', 'arrow-down', () => { [draft.checkpoints[i + 1], draft.checkpoints[i]] = [draft.checkpoints[i]!, draft.checkpoints[i + 1]!]; draft.move = null; this.recalculateCheckpoints(); }, i === draft.checkpoints.length - 1],
				['Remove', 'x', () => { draft.checkpoints.splice(i, 1); draft.move = null; this.recalculateCheckpoints(); }, false],
			] as const) {
				const button = this.button(row, `${label} checkpoint ${i + 1}`, icon, () => { run(); this.renderAssignment(); }, this.assignmentListeners); button.addClass('saga-maps-icon-button'); button.disabled = session.busy || disabled;
			}
		});
		if (offRoad && this.checkpointRoads) this.checkpointRoads.render(panel, session.journey, draft.checkpoints.map(point => [...point.point] as MapPoint), task => {
			if (session.busy || this.assignment !== session) return;
			session.busy = true; session.error = ''; this.renderAssignment();
			void task(() => this.assignment === session && this.enabled && this.active).then(saved => {
				if (this.assignment !== session) return;
				if (saved) { this.cancelAssignment(); this.update(); return; }
				session.busy = false; this.renderAssignment();
			}, (failure: unknown) => { if (this.assignment !== session) return; session.busy = false; session.error = failure instanceof Error ? failure.message : 'The road course could not be fetched.'; this.renderAssignment(); });
		}, session.busy);
		if (session.error) panel.createDiv({ cls: 'saga-maps-warning', text: session.error, attr: { role: 'alert' } });
		this.button(panel, 'Recalculate suggestions', 'refresh-cw', () => { this.recalculateCheckpoints(); this.renderAssignment(); }, this.assignmentListeners).disabled = session.busy;
		const actions = this.assignmentPanel!.createDiv('saga-maps-travel-actions');
		this.button(actions, 'Apply', 'check', () => { void this.saveAssignment(session.journey, session.edges); }, this.assignmentListeners).disabled = session.busy || draft.preview?.status !== 'routed' || !session.edges.length;
		this.button(actions, 'Cancel', 'x', () => { this.cancelAssignment(); this.update(); }, this.assignmentListeners);
		this.on(panel, 'keydown', raw => { if ((raw as KeyboardEvent).key === 'Escape') { raw.preventDefault(); raw.stopPropagation(); this.cancelAssignment(); this.update(); } }, this.assignmentListeners);
		if (!this.lines) return;
		const preview = panel.ownerDocument.createElementNS(SVG_NS, 'g'); preview.setAttribute('class', 'saga-maps-travel-preview'); this.lines.appendChild(preview);
		for (const suggestion of [...draft.suggestions.filter(s => s !== draft.preview), ...(draft.preview ? [draft.preview] : [])]) {
			if (!suggestion.points.length) continue;
			const path = panel.ownerDocument.createElementNS(SVG_NS, 'path'); path.setAttribute('d', `M${suggestion.points.map(p => p.join(',')).join('L')}`); path.setAttribute('vector-effect', 'non-scaling-stroke'); path.setAttribute('data-travel-profile', suggestion.profile);
			path.setAttribute('class', suggestion === draft.preview ? 'is-selected' : 'saga-maps-travel-alternative'); preview.appendChild(path);
		}
		const checkpoints = panel.ownerDocument.createElementNS(SVG_NS, 'g'); checkpoints.setAttribute('class', 'saga-maps-travel-checkpoints'); this.lines.appendChild(checkpoints);
		draft.checkpoints.forEach((checkpoint, i) => {
			const group = panel.ownerDocument.createElementNS(SVG_NS, 'g'); group.setAttribute('class', `saga-maps-travel-checkpoint${checkpoint.free ? ' is-free' : reader.checkpointError(checkpoint) ? ' needs-review' : ''}`);
			group.setAttribute('data-x', String(checkpoint.point[0])); group.setAttribute('data-y', String(checkpoint.point[1])); group.setAttribute('data-checkpoint', String(i)); group.setAttribute('tabindex', '0'); group.setAttribute('role', 'button'); group.setAttribute('aria-label', `Checkpoint ${i + 1}. Hold and drag, or Enter, to move; arrows move along road; Alt Up or Down reorders; Delete removes.`);
			const circle = panel.ownerDocument.createElementNS(SVG_NS, 'circle'); circle.setAttribute('r', '10'); group.appendChild(circle);
			const label = panel.ownerDocument.createElementNS(SVG_NS, 'text'); label.textContent = String(i + 1); label.setAttribute('dy', '.35em'); group.appendChild(label); checkpoints.appendChild(group);
		}); this.refreshTrailWidth();
	}
	private renderAssignment(): void {
		for (const remove of this.assignmentListeners.splice(0)) remove(); this.assignmentPanel?.empty(); this.assignmentBody?.empty(); this.lines?.querySelector('.saga-maps-travel-preview')?.remove(); this.lines?.querySelector('.saga-maps-travel-checkpoints')?.remove();
		const session = this.assignment; if (!session || !this.assignmentPanel) return;
		const panel = (session.routing ? this.assignmentBody ?? this.assignmentPanel : this.assignmentPanel).createDiv({ cls: 'saga-maps-travel-assignment', attr: { role: 'region', 'aria-label': 'Set travel route', tabindex: '-1' } });
		if (session.routing) { this.renderCheckpointAssignment(panel); return; }
	}
	// ── Transportation ─────────────────────────────────────────────────────────
	// Read from the source beside the model, never by deriving journeys or routes. Fake sources may have neither member.
	private transportationValues(): ReadonlyMap<string, unknown> { return this.source?.transportation ?? new Map<string, unknown>(); }
	private travelUnits(): TravelUnits { return this.source?.travelUnits ?? STANDARD_TRAVEL_UNITS; }
	private transportationOf(journey: TimelineJourney, parse: typeof readTransportation = readTransportation): ReturnType<typeof journeyTransportation> {
		return journeyTransportation(this.transportationValues(), { character: journey.character.path, source: journey.source.path,
			sourceLocation: journey.source.location?.path ?? null, destinationLocation: journey.destination.location?.path ?? null, assignable: journey.assignable },
		journey.destinationEvents.map(event => event.path), (target, from) => this.source?.resolveReference(target, from) ?? null, parse);
	}
	/** The map's real width in km for the playback scale: a generated map's extent, the Atlas frame, or a calibrated
	 * image's width. Null for an uncalibrated or unavailable image. */
	private playbackWidthKm(): number | null {
		const reader = this.reader, document = reader?.document; if (!reader || !document) return null;
		if (isAtlasJourneyMap(document)) return ATLAS_PLAYBACK_REFERENCE_KM;
		if (isImageMap(document)) return imagePathLength(document, [[0, .5], [1, .5]], reader.imageAvailable);
		return reader.drawingMetric?.widthKm ?? null;
	}
	/**
	 * The Atlas is one map from streets to the world, so its playback follows the zoom: the real width in view, at the
	 * view's centre latitude, against the reference its courses were timed for. 1 on every other map, or without a view.
	 */
	private playbackScale(matrix = this.svg?.getScreenCTM?.()): number {
		const reader = this.reader, document = reader?.document, metric = reader?.drawingMetric, svg = this.svg;
		if (!document || !isAtlasJourneyMap(document) || !metric || !matrix || !svg) return 1;
		const outer = svg.ownerSVGElement ?? svg, rect = outer.getBoundingClientRect(), unit = Math.hypot(matrix.a, matrix.b);
		if (!(rect.width > 0) || !(unit > 0) || !matrix.d) return 1;
		const centre: MapPoint = [(rect.left + rect.width / 2 - matrix.e) / matrix.a, (rect.top + rect.height / 2 - matrix.f) / matrix.d];
		const latitude = atlasFromPlane(document.frame, centre)[1] * Math.PI / 180;
		const viewKm = Math.min(ATLAS_EQUATOR_KM, rect.width / unit * metric.widthKm * Math.max(.01, Math.cos(latitude)));
		return travelPlaybackScale(viewKm, ATLAS_PLAYBACK_REFERENCE_KM, this.travelUnits().dayHours);
	}
	/** After a zoom on the Atlas, running animations change speed in place (progress, trail and loop kept). Small changes
	 * wait, so a continuous zoom retimes every few percent rather than every frame. */
	private retimePlayback(matrix: DOMMatrix | null | undefined): void {
		if (!this.animations.length || !this.reader || !isAtlasJourneyMap(this.reader.document)) return;
		const scale = this.playbackScale(matrix ?? undefined); if (Math.abs(scale / this.appliedScale - 1) < .02) return;
		this.appliedScale = scale;
		for (const animation of this.animations) {
			const time = this.animationTimes.get(animation); if (!time) continue;
			const rate = time.duration / travelDuration(time.raw, scale).duration;
			if (typeof animation.updatePlaybackRate === 'function') animation.updatePlaybackRate(rate); else animation.playbackRate = rate;
		}
	}
	/**
	 * Each journey's playback in ms, proportional to its shown travel time (nights and rest days included) on this map's
	 * scale, where walking across the map plays in TRAVEL_CROSSING_MS. A journey without transportation set for it is timed
	 * as `travelPlaybackDefault`. Without a distance (an uncalibrated image map), its drawn share of the width at the
	 * choice's own speed. One render parses each Event's value once.
	 */
	/** Each routed journey's leg for the course, from `playbackCache` where its inputs are unchanged. The time function is
	 * built only on a miss, so a cursor move over timed journeys reads no transportation and estimates nothing. */
	private playbackLeg(extent: { widthKm: number; heightKm: number }): (journey: TimelineJourney) => TravelLeg {
		const model = this.source?.model ?? null, reader = this.reader, values = this.transportationValues(), units = this.travelUnits();
		let cache = this.playbackCache;
		if (!cache || cache.model !== model || cache.reader !== reader || cache.values !== values || cache.units !== units) cache = this.playbackCache = { model, reader, values, units, legs: new Map() };
		const legs = cache.legs; let time: ((journey: TimelineJourney, span: number) => number) | null = null;
		return journey => {
			const hit = legs.get(journey.key);
			if (hit && hit.points === journey.points && hit.lengthKm === journey.lengthKm) return hit.leg;
			time ??= this.playbackTime(extent);
			const span = travelDrawnSpan(journey.points, extent), leg = { span, ms: time(journey, span) };
			legs.set(journey.key, { points: journey.points, lengthKm: journey.lengthKm, leg }); return leg;
		};
	}
	/**
	 * A drawn part's timing and its native keyframes per echo, built once per course and reused by Replay and Loop. Sampled
	 * opacity removes opacity and drops the keyframes it leaves empty (a mixed course's two fades). Dies with the course.
	 */
	private partPlayback(part: TimelineTravelPart): { timing: TravelTiming; frames: (echo: number, sampled: boolean) => Keyframe[] } {
		const cached = this.partPlaybacks.get(part); if (cached) return cached;
		const timing = travelTiming(part.legs ?? [], travelMarkerFrames), built = new Map<string, Keyframe[]>();
		const playback = { timing, frames: (echo: number, sampled: boolean) => {
			const key = `${echo}:${sampled}`; let frames = built.get(key);
			if (!frames) {
				frames = timing.frames(echo);
				if (sampled) frames = frames.map(frame => { const copy = { ...frame }; delete copy.opacity; return copy; }).filter(frame => Object.keys(frame).some(name => name !== 'offset'));
				built.set(key, frames);
			}
			return frames;
		} };
		this.partPlaybacks.set(part, playback); return playback;
	}
	private playbackTime(extent: { widthKm: number }): (journey: TimelineJourney, span: number) => number {
		const values = this.transportationValues(), dayHours = this.travelUnits().dayHours, document = this.reader?.document;
		const widthKm = this.playbackWidthKm(), rate = travelPlaybackRate(widthKm, dayHours);
		const settlement = !document || isAtlasJourneyMap(document) ? false : isImageMap(document) ? widthKm === null || widthKm <= SETTLEMENT_PLAYBACK_KM : document.scale === 'city';
		const fallback = travelPlaybackDefault(settlement);
		const parsed = new Map<unknown, ReturnType<typeof readTransportation>>();
		const parse = (value: unknown) => { let reading = parsed.get(value); if (!reading) { reading = readTransportation(value); parsed.set(value, reading); } return reading; };
		return (journey, span) => {
			const match = values.size ? this.transportationOf(journey, parse).match : null;
			const choice = match?.state === 'set' ? transportationChoice(match.record) : fallback;
			const distance = rate === null ? null : this.travelDistance(journey);
			const hours = distance ? estimateTravel(choice, distance.km, dayHours)?.totalHours : undefined;
			return rate !== null && hours !== undefined && Number.isFinite(hours) ? hours * rate : travelDrawnMs(choice, span / extent.widthKm);
		};
	}
	/** Statistics' measurable rule. `drawingLength` is a drawing metric and never a distance to time. */
	private travelDistance(journey: TimelineJourney): TravelDistance | null {
		const km = journey.lengthKm, straight = journey.status === 'direct-unrouted';
		if (km === undefined || !Number.isFinite(km) || !straight && journey.status !== 'routed') return null;
		const document = this.reader?.document, approximate = !!(journey.from.area || journey.to.area || journey.from.hierarchical || journey.to.hierarchical);
		const map = document && isAtlasJourneyMap(document) ? 'atlas' : document && isImageMap(document) ? 'image' : 'generated';
		return { km, straight, approximate, basis: travelDistanceBasis(straight ? 'direct' : journey.manual ? 'authored' : 'suggested', map, approximate) };
	}
	private beginTransportation(journey: TimelineJourney, existing: TransportationRecord | null): void {
		if (!journey.assignable) { new Notice('Resolve distinct event order before setting transportation.'); return; }
		this.closePopup(); this.closeJourneyPicker(); this.cancelAssignment();
		this.travelDraft = { key: journey.key, journey, form: transportationForm(existing ?? undefined), existing: !!existing,
			saved: customTravelModes(this.transportationValues().values()), error: '', busy: false };
		this.selection?.refresh?.();
		this.focusTravel('mode', true);
	}
	private closeTransportation(): void { this.cancelAssignment(); this.selection?.refresh?.(); this.focusTravel('open'); }
	/** Focuses an inspector field; without `take`, only while nothing else holds the focus. */
	private focusTravel(field: string, take = false, selection?: readonly [number, number]): void {
		const panel = this.travelPanel; if (!panel) return;
		const active = panel.ownerDocument.activeElement;
		if (!take && active && active !== panel.ownerDocument.body && active.isConnected) return;
		const target = panel.querySelector<HTMLInputElement>(`[data-travel-field="${field}"]`); if (!target) return;
		// The whole form where it fits, always the field.
		if (take) this.travelBody?.scrollIntoView?.({ block: 'nearest' });
		target.focus(); if (selection) target.setSelectionRange?.(selection[0], selection[1]);
	}
	/** A rebuilt inspector drops the focused field, and the host moves the new one while laying out, so focus returns afterwards. */
	private keepTravelFocus(): void {
		const panel = this.travelPanel, active = panel?.ownerDocument.activeElement as HTMLInputElement | null | undefined;
		if (!panel || !active || !this.travelDraft || !panel.contains(active)) return;
		const field = active.getAttribute('data-travel-field'); if (!field) return;
		const start = active.selectionStart, end = active.selectionEnd, session = this.travelDraft;
		queueMicrotask(() => {
			if (this.travelDraft === session) this.focusTravel(field, false, typeof start === 'number' && typeof end === 'number' ? [start, end] : undefined);
		});
	}
	private renderTransportationDraft(): void {
		const session = this.travelDraft, body = this.travelBody, footer = this.travelFooter; if (!session || !body || !footer) return;
		for (const remove of this.travelListeners.splice(0)) remove(); body.empty(); footer.empty();
		body.setAttribute('role', 'region'); body.setAttribute('aria-label', 'Transportation');
		const units = this.travelUnits();
		let reading: TransportationReading, apply: HTMLButtonElement | null = null;
		reading = renderTransportationControls(body, { form: session.form, units, distance: this.travelDistance(session.journey), saved: session.saved, disabled: session.busy },
			(element, type, run) => this.on(element, type, run, this.travelListeners),
			(next, redraw) => {
				if (this.travelDraft !== session) return;
				reading = next; session.error = '';
				if (redraw) { this.renderTransportationDraft(); this.focusTravel(redraw, true); } else if (apply) apply.disabled = session.busy || !next.choice;
			});
		if (units.reason) body.createDiv({ cls: 'saga-maps-hint', text: travelUnitsNote(units) });
		if (session.error) body.createDiv({ cls: 'saga-maps-warning', text: session.error, attr: { role: 'alert' } });
		if (session.existing) this.button(footer, 'Remove', 'trash-2', () => { void this.saveTransportation(session, null); }, this.travelListeners).disabled = session.busy;
		apply = this.button(footer, 'Apply', 'check', () => { if (reading.choice) void this.saveTransportation(session, reading.choice); }, this.travelListeners);
		apply.disabled = session.busy || !reading.choice;
		this.button(footer, 'Cancel', 'x', () => this.closeTransportation(), this.travelListeners);
	}
	private async saveTransportation(session: TransportationDraft, choice: TravelChoice | null): Promise<void> {
		const source = this.source; if (!source || session.busy || this.travelDraft !== session) return;
		session.busy = true; this.renderTransportationDraft();
		try {
			await source.setTransportation(session.journey, choice, () => this.enabled && this.active && this.source === source && this.travelDraft === session);
			// An Event open in an editor announces Saga's own save, which has then already closed this draft.
			if (this.travelDraft === session) this.closeTransportation();
			else if (!this.travelDraft && this.selectedJourney === session.key) this.focusTravel('open');
		} catch (error) {
			const text = error instanceof Error ? error.message : 'Transportation could not be saved.'; new Notice(text);
			if (this.travelDraft === session) { session.busy = false; session.error = text; this.renderTransportationDraft(); this.focusTravel('mode'); }
		}
	}
	/** Keep, Copy and Remove write at once, without a draft. */
	private transportationAction(parent: HTMLElement, label: string, icon: string, description: string, write: (source: MapsTimelineSource, current: () => boolean) => Promise<void>): void {
		const button = this.button(parent, label, icon, () => {
			const source = this.source; if (!source || button.disabled) return;
			button.disabled = true;
			void write(source, () => this.enabled && this.active && this.source === source && !this.assignment && !this.travelDraft)
				.then(() => { if (this.source === source) this.selection?.refresh?.(); })
				.catch((error: unknown) => { button.disabled = false; new Notice(error instanceof Error ? error.message : 'Transportation could not be changed.'); });
		}, this.detailListeners);
		button.setAttribute('aria-label', description);
	}
	private renderTransportationReview(panel: HTMLElement, journey: TimelineJourney, travel: ReturnType<typeof journeyTransportation>): void {
		const { match, rows, malformed } = travel; if (match.state === 'none' || match.state === 'set') return;
		panel.createDiv({ cls: match.state === 'other-start' ? 'saga-maps-hint' : 'saga-maps-warning', text: match.reason });
		if (malformed || this.assignment || this.travelDraft) return;
		for (const { event, record } of rows) {
			const path = this.source && travelReference(record.source, event, this.source.resolveReference), text = transportationText(record);
			const row = panel.createDiv('saga-maps-transportation-record');
			row.createDiv({ text: `${text}, from ${mapLabel(path ?? record.source.slice(2, -2))}` });
			const buttons = row.createDiv('saga-maps-control-group');
			if (match.state === 'locations-changed') this.transportationAction(buttons, 'Keep', 'check', `Keep ${text} for the changed Locations`, (source, current) => source.setTransportation(journey, transportationChoice(record), current));
			if (match.state === 'other-start') this.transportationAction(buttons, 'Copy to this journey', 'copy', `Copy ${text} to this journey`, (source, current) => source.setTransportation(journey, transportationChoice(record), current));
			this.transportationAction(buttons, 'Remove', 'trash-2', `Remove ${text}`, (source, current) => source.removeTransportation({ path: event }, record, current));
		}
	}
	/** Timeline event details: records no journey can show any more. */
	private renderBrokenTransportation(panel: HTMLElement, event: TimelineEventItem): void {
		const source = this.source, value = this.transportationValues().get(event.path); if (!source?.model || value === undefined) return;
		const reading = readTransportation(value);
		if (reading.error) { panel.createDiv({ cls: 'saga-maps-warning', text: reading.error }); return; }
		const events = new Map(source.model.events.map(item => [item.event.path, item.event] as const));
		for (const { record, reason } of brokenTransportation(value, events.get(event.path) ?? event, path => events.get(path), source.resolveReference)) {
			const character = travelReference(record.character, event.path, source.resolveReference), row = panel.createDiv('saga-maps-travel-detail');
			const text = `${mapLabel(character ?? record.character.slice(2, -2))}: ${transportationText(record)}`;
			row.createDiv({ cls: 'saga-maps-warning', text: `Transportation needs review. ${text}. ${reason}` });
			this.transportationAction(row, 'Remove transportation', 'trash-2', `Remove transportation, ${text}`, (owner, current) => owner.removeTransportation(event, record, current));
		}
	}
	private async saveAssignment(journey: TimelineJourney, edges: TravelEdgeRef[] | null): Promise<void> {
		const source = this.source, reader = this.routeReader(), session = this.assignment; if (!source || !reader || session?.busy) return;
		if (session) { session.busy = true; this.renderAssignment(); }
		try {
			let assignment: TravelAssignment | null = edges ? journeyAssignment(journey, reader.document.mapId, edges) : null;
			if (edges && reader.checkpoint && session?.routing) {
				const draft = session.routing, street = reader.checkpoint;
				assignment = draft.legacy ?? { ...assignment!, version: isAtlasJourneyMap(reader.document) ? 6 : isImageMap(reader.document) ? 5 : reader.document.scale === 'city' ? 2 : 3, graph: street.identity, endpoints: street.endpointStamp(journey.from, journey.to), profile: draft.profile, checkpoints: draft.checkpoints.map(({ edgeId, hash, fraction, point }) => ({ edgeId, hash, fraction, point: [...point] })) };
			}
			if (assignment && reader.assigned(journey.from, journey.to, assignment).status !== 'routed') throw new Error('The selected path needs review.');
			await source.assign(journey, assignment, () => this.enabled && this.active && this.map?.() === reader.document && (isAtlasJourneyMap(reader.document) || !isImageMap(reader.document) || this.imageReady()) && (!edges || this.assignment === session));
			this.cancelAssignment(); this.journeyCache = null; this.update();
		} catch (error) { const text = error instanceof Error ? error.message : 'Travel route could not be saved.'; if (this.assignment) this.assignment.error = text; new Notice(text); }
		finally { if (this.assignment) { this.assignment.busy = false; this.renderAssignment(); } }
	}
	private renderIssues(parent: HTMLElement, issues: readonly MapsTimelineCharacterIssue[], cursor: MapsAnchor): void {
		parent.empty(); const relevant = issues.filter(issue => !this.project || issue.event.project?.id === this.project);
		const show = (target: HTMLElement, issue: MapsTimelineCharacterIssue, current = false) => {
			const row = target.createDiv({ cls: `saga-maps-warning${current ? ' saga-maps-timeline-current-issue' : ''}` });
			row.createSpan({ cls: 'saga-maps-timeline-issue-text', text: `${issue.event.title} · ${issue.character.name}: ${issue.reason}` });
			this.button(row, 'Open event', 'arrow-up-right', () => this.open(issue.event.path), this.cursorListeners);
			if (issue.character.path) this.button(row, 'Open referenced note', 'arrow-up-right', () => this.open(issue.character.path!), this.cursorListeners);
		};
		const activePaths = new Set(this.mode === 'world' ? (cursor as WorldTimeStop).events?.map(item => item.event.path) : cursor.event ? [cursor.event] : []);
		// World time can represent several Events at once; all their reference diagnostics are current.
		for (const issue of relevant.filter(issue => activePaths.has(issue.event.path))) show(parent, issue, true);
		const other = relevant.filter(issue => !activePaths.has(issue.event.path)); if (!other.length) return;
		const details = parent.createEl('details', { cls: 'saga-maps-timeline-other-issues' }); details.createEl('summary', { text: `Other events: ${other.length} Character reference issue${other.length === 1 ? '' : 's'}` });
		let expanded = false; this.on(details, 'toggle', () => { if (!details.open || expanded) return; expanded = true; const list = details.createDiv('saga-maps-timeline-reference-list'); for (const issue of other) show(list, issue); }, this.cursorListeners);
	}
	private selectEvent(event: TimelineEventItem): void { this.closePopup(); this.selected = event.path; this.refreshSelection(); }
	private markSelected(node: MarkerNode): void {
		const selected = node.data.members.some(member => member.events.some(event => event.path === this.selected)); node.pin.toggleClass('is-selected', selected); node.pin.setAttribute('aria-pressed', String(selected));
	}
	private removeNode(node: MarkerNode): void { for (const remove of node.remove) remove(); node.image.removeAttribute('src'); node.holder.remove(); }
	private renderMarkers(members: TimelineMarkerMember[]): void {
		if (!this.svg) return;
		const document = this.svg.ownerDocument;
		if (!this.group) {
			this.group = document.createElementNS(SVG_NS, 'g'); this.group.setAttribute('class', 'saga-maps-timeline-markers'); this.svg.appendChild(this.group);
			this.lines = document.createElementNS(SVG_NS, 'g'); this.group.appendChild(this.lines);
		}
		const groups = groupTimelineMarkers(members), keys = new Set(groups.map(group => group.key));
		for (const [key, node] of this.nodes) if (!keys.has(key)) { this.removeNode(node); this.nodes.delete(key); }
		for (const data of groups) {
			let node = this.nodes.get(data.key);
			if (!node) {
				const holder = document.createElementNS(SVG_NS, 'foreignObject'); holder.setAttribute('width', '1'); holder.setAttribute('height', '1'); holder.setAttribute('class', 'saga-maps-timeline-marker-holder'); this.group.appendChild(holder);
				const pin = document.createElement('button'); pin.setAttribute('class', 'saga-maps-character-marker'); pin.setAttribute('type', 'button'); holder.appendChild(pin);
				pin.createSpan('saga-maps-character-stem'); pin.createSpan('saga-maps-character-dot');
				const avatar = pin.createSpan('saga-maps-character-avatar'); setIcon(avatar.createSpan('saga-maps-character-person'), 'user-round');
				const image = avatar.createEl('img', { attr: { alt: '', draggable: 'false' } }); image.hidden = true;
				node = { data, holder, pin, avatar, image, name: pin.createSpan('saga-maps-character-name'), count: pin.createSpan('saga-maps-character-count'), badge: pin.createSpan({ cls: 'saga-maps-character-certainty', attr: { 'aria-hidden': 'true' } }), orders: pin.createSpan('saga-maps-character-orders'), remove: [] };
				this.nodes.set(data.key, node); const own = node;
				this.on(image, 'error', () => { image.hidden = true; image.removeAttribute('src'); }, own.remove);
				this.on(pin, 'pointerdown', event => event.stopPropagation(), own.remove);
				this.on(pin, 'click', event => { event.stopPropagation(); if (this.assignment) return; const connected = sharedTimelineMarkerEvent(own.data.members); if (connected) this.selectEvent(connected); else this.showMembers(pin, own.data.members, true); }, own.remove);
				this.on(pin, 'pointerenter', () => this.scheduleHover(own), own.remove);
				this.on(pin, 'focus', () => { if (!this.restoringFocus) this.showMembers(pin, own.data.members); }, own.remove);
				this.on(pin, 'pointerleave', event => { this.cancelHover(); const next = (event as PointerEvent).relatedTarget as Node | null; if (!next || !this.popup?.contains(next)) { if (document.activeElement !== pin && !this.popup?.contains(document.activeElement)) this.closePopup(); } }, own.remove);
				this.on(pin, 'focusout', event => { const next = (event as FocusEvent).relatedTarget as Node | null; if (!next || !this.popup?.contains(next)) this.closePopup(); }, own.remove);
				this.on(pin, 'keydown', raw => { const event = raw as KeyboardEvent; if (event.key === 'ArrowDown') { event.preventDefault(); this.showMembers(pin, own.data.members, true); } else if (event.key === 'Escape') this.cancelHover(); }, own.remove);
				this.on(pin, 'contextmenu', raw => { const event = raw as MouseEvent; event.preventDefault(); event.stopPropagation(); const menu = new Menu(); for (const member of own.data.members) {
					if (member.state.character.path) menu.addItem(item => item.setTitle(`Open Character: ${member.state.character.name}`).onClick(() => this.open(member.state.character.path!)));
					for (const connected of member.events) menu.addItem(item => item.setTitle(`Event details: ${connected.title}`).onClick(() => this.selectEvent(connected)));
				} menu.showAtMouseEvent(event); }, own.remove);
			}
			node.data = data;
			const first = data.members[0]!, last = data.members.every(member => member.state.lastConfirmed), mixed = data.members.some(member => member.state.lastConfirmed) && !last;
			const uncertain = data.members.some(member => member.state.lastConfirmed && member.state.pending.length || member.spatial?.area || member.spatial?.hierarchical);
			node.pin.toggleClass('is-last-confirmed', last); node.pin.toggleClass('is-mixed', mixed); node.pin.toggleClass('is-approximate', uncertain);
			const colors = new Set(data.members.map(member => member.color)); node.pin.style.setProperty('--saga-maps-character-color', colors.size === 1 && first.color ? first.color : 'var(--text-muted)');
			node.pin.setAttribute('aria-label', data.members.map(member => member.text).join('\n')); node.pin.setAttribute('data-character', first.state.character.key);
			node.holder.setAttribute('data-x', String(data.point[0])); node.holder.setAttribute('data-y', String(data.point[1]));
			node.pin.setAttribute('aria-haspopup', 'dialog');
			const names = [...new Map(data.members.map(member => [member.state.character.key, member.state.character.name])).values()];
			node.name.setText(names.join(' + ')); node.count.setText(names.length > 1 ? String(names.length) : ''); node.count.hidden = names.length < 2;
			const orders = [...new Set(data.members.flatMap(member => member.orders ?? []))].sort((a, b) => a - b);
			node.orders.setText(orders.join(' · ')); node.orders.hidden = !orders.length;
			node.orders.setAttribute('aria-label', `Event order ${orders.join(', ')}`);
			// Temporal confirmation is independent of area precision and unrelated pending/undated history.
			const certaintyIcon = mixed ? 'circle-help' : last ? 'clock' : 'check';
			if (node.certaintyIcon !== certaintyIcon) { node.certaintyIcon = certaintyIcon; setIcon(node.badge, certaintyIcon); }
			if (node.imageUrl !== first.image) { node.imageUrl = first.image; node.image.hidden = !first.image; if (first.image) node.image.setAttribute('src', first.image); else node.image.removeAttribute('src'); }
			this.markSelected(node);
		}
		this.markerScale = null; this.refreshViewport();
	}
	/** Pan/zoom/resize change transforms and collision classes only; no history reads or marker recreation. */
	refreshViewport(translationOnly = false): void {
		if (!this.active) return;
		if (translationOnly) { this.closePopup(); return; }
		const matrix = this.svg?.getScreenCTM?.();
		this.retimePlayback(matrix);
		this.refreshTrailWidth(matrix);
		if (!this.svg || !this.nodes.size) return;
		this.closePopup();
		const outer = this.svg.ownerSVGElement ?? this.svg, rect = outer.getBoundingClientRect();
		const sx = Math.abs(matrix?.a ?? 720), sy = Math.abs(matrix?.d ?? 720), height = rect.height || 720;
		if (!sx || !sy) return;
		const scale = `${sx}:${sy}:${height}`;
		if (this.markerScale === scale) return;
		this.markerScale = scale;
		const nodes = [...this.nodes.values()];
		const layout = timelineMarkerLayout(nodes.map(node => ({ x: node.data.point[0]! * sx, y: node.data.point[1]! * sy, width: Math.min(220, 68 + (node.name.textContent?.length ?? 0) * 6.5) })), sy / height < .8);
		nodes.forEach((node, index) => {
			node.holder.setAttribute('transform', `translate(${node.data.point[0]} ${node.data.point[1]}) scale(${1 / sx} ${1 / sy})`);
			node.pin.toggleClass('is-compact', layout[index]!.compact); node.pin.toggleClass('is-below', !layout[index]!.above);
		});
	}
	private cancelHover(): void { if (this.hover) { this.hover.view.clearTimeout(this.hover.timer); this.hover = null; } }
	private scheduleHover(node: MarkerNode): void {
		if (this.assignment) return;
		if (this.popupTrigger === node.pin) return;
		this.closePopup();
		const view = node.pin.ownerDocument.defaultView ?? window;
		const timer = view.setTimeout(() => {
			this.hover = null;
			if (this.enabled && this.nodes.get(node.data.key) === node) this.showMembers(node.pin, node.data.members);
		}, 500);
		this.hover = { view, timer, trigger: node.pin };
	}
	private closePopup(restore = false): void {
		this.cancelHover();
		const trigger = this.popupTrigger; this.popupTrigger = null; trigger?.setAttribute('aria-expanded', 'false');
		for (const remove of this.popupListeners.splice(0)) remove(); this.popup?.hidePopover?.(); this.popup?.remove(); this.popup = null;
		if (restore) { this.restoringFocus = true; trigger?.focus({ preventScroll: true }); this.restoringFocus = false; }
	}
	private makePopup(trigger: HTMLElement, label: string): HTMLElement | null {
		if (!this.root) return null;
		this.closePopup(); this.popupTrigger = trigger; trigger.setAttribute('aria-expanded', 'true');
		const popup = this.root.createDiv({ cls: 'saga-maps-timeline-popup', attr: { role: 'dialog', 'aria-label': label, tabindex: '-1', popover: 'manual' } }); this.popup = popup;
		this.on(popup, 'pointerdown', event => event.stopPropagation(), this.popupListeners);
		this.on(popup, 'pointerleave', event => { const next = (event as PointerEvent).relatedTarget as Node | null; if (next && trigger.contains(next)) return; if (!popup.contains(popup.ownerDocument.activeElement) && popup.ownerDocument.activeElement !== trigger) this.closePopup(); }, this.popupListeners);
		this.on(popup, 'focusout', event => { const next = (event as FocusEvent).relatedTarget as Node | null; if (!next || !popup.contains(next) && !trigger.contains(next)) this.closePopup(); }, this.popupListeners);
		this.on(popup.ownerDocument, 'pointerdown', event => { const target = event.target as Node | null; if (!target || !popup.contains(target) && !trigger.contains(target)) this.closePopup(); }, this.popupListeners);
		this.on(popup.ownerDocument, 'keydown', raw => { const event = raw as KeyboardEvent; if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); this.closePopup(true); } }, this.popupListeners);
		const dismiss = () => this.closePopup(), scroll = (event: Event) => { if (!popup.contains(event.target as Node)) this.closePopup(); };
		popup.ownerDocument.addEventListener('scroll', scroll, true); popup.ownerDocument.defaultView?.addEventListener('resize', dismiss);
		this.popupListeners.push(() => { popup.ownerDocument.removeEventListener('scroll', scroll, true); popup.ownerDocument.defaultView?.removeEventListener('resize', dismiss); });
		return popup;
	}
	private positionPopup(trigger: HTMLElement, popup: HTMLElement): void {
		popup.showPopover?.();
		const rect = trigger.getBoundingClientRect(), size = popup.getBoundingClientRect(), view = popup.ownerDocument.defaultView;
		const width = view?.innerWidth ?? 1000, height = view?.innerHeight ?? 800;
		const left = Math.max(8, Math.min(rect.left, width - size.width - 8));
		const below = rect.top + rect.height - 1, top = below + size.height <= height - 8 ? below : Math.max(8, rect.top - size.height + 1);
		popup.style.setProperty('left', `${left}px`); popup.style.setProperty('top', `${top}px`);
	}
	private showMembers(trigger: HTMLElement, members: TimelineMarkerMember[], focus = false): void {
		if (this.assignment) return;
		const popup = this.makePopup(trigger, 'Timeline character positions'); if (!popup) return;
		for (const member of members) {
			const row = popup.createDiv('saga-maps-timeline-popup-member');
			const identity = row.createDiv('saga-maps-timeline-popup-identity');
			const avatar = identity.createSpan('saga-maps-character-avatar'); setIcon(avatar.createSpan('saga-maps-character-person'), 'user-round');
			if (member.image) {
				const image = avatar.createEl('img', { attr: { src: member.image, alt: '', draggable: 'false' } });
				this.on(image, 'error', () => { image.hidden = true; image.removeAttribute('src'); }, this.popupListeners);
			}
			identity.createEl('strong', { cls: 'saga-maps-timeline-popup-name', text: member.state.character.name });
			row.createSpan({ cls: 'saga-maps-badge', text: member.label });
			const location = row.createDiv('saga-maps-timeline-position-row'); location.createSpan({ text: member.state.location?.name ?? 'No confirmed Location' });
			for (const event of member.events) {
				const button = this.button(location, `Event details: ${event.title}`, 'calendar-range', () => this.selectEvent(event), this.popupListeners); button.addClass('saga-maps-icon-button');
				this.categoryIcon(location, event);
				const date = [chronologyDateText(event), event.timeText].filter(Boolean).join(' ') || 'No date';
				row.createDiv({ cls: 'saga-maps-muted saga-maps-timeline-confirmation', text: member.state.lastConfirmed ? `Last confirmed by ${event.title} · ${date}` : date });
			}
		}
		this.positionPopup(trigger, popup); if (focus) popup.querySelector<HTMLButtonElement>('button')?.focus();
	}
	private showOffMap(trigger: HTMLElement, member: TimelineMarkerMember): void {
		const source = this.source, popup = this.makePopup(trigger, 'Character outside this map'); if (!source || !popup) return;
		popup.createDiv({ cls: 'saga-maps-timeline-warning-location', text: member.state.location ? `${member.state.lastConfirmed ? 'Last confirmed location' : 'Confirmed location'}: ${member.state.location.name}` : 'No confirmed location at or before this time.' });
		const target = source.parentTarget(member.state.location);
		const action = this.button(popup, 'Open relevant map', 'map', () => {
			if (!target.mapId || !member.state.location) return;
			// Disabling the focused button blurs it in Chromium. Keep focus inside the popup while authority is checked.
			popup.focus({ preventScroll: true });
			action.disabled = true;
			void source.validateParentTarget(member.state.location, target.mapId).then(async valid => {
				if (this.source !== source || this.popup !== popup) return;
				if (!valid) { popup.createDiv({ cls: 'saga-maps-warning', text: 'Map bindings changed. Close this popup and review the current location.' }); return; }
				await this.openMap?.(target.mapId!); if (this.popup === popup) this.closePopup();
			}).catch(error => { if (this.popup === popup) popup.createDiv({ cls: 'saga-maps-warning', text: error instanceof Error ? error.message : 'Relevant map could not open.' }); });
		}, this.popupListeners);
		action.disabled = !target.mapId || !this.openMap; action.title = target.reason; action.setAttribute('aria-description', target.reason);
		this.positionPopup(trigger, popup); if (action.disabled) popup.focus(); else action.focus();
	}
}
