import { setIcon } from 'obsidian';
import { areaBrushStroke, lassoPaintPolygons, paintAreaPolygons, simplifyPaintPolygons } from '../rendering/maps-area-polygons';
import { atlasAreaKm2, atlasAreaVertices, atlasContinue, atlasLengthKm, atlasPlane, atlasPolygonsValid, atlasRounded, ATLAS_MAX_AREA_VERTICES, ATLAS_MAX_ROAD_WAYPOINTS, ATLAS_MAX_ROUTE_POINTS, ATLAS_ROAD_PROFILES, type AtlasArea, type AtlasAreaRole, type AtlasPoint, type AtlasPolygon, type AtlasRoadProfile, type AtlasRoute } from './maps-atlas-model';
import { formatKm } from '../rendering/maps-presentation';
import { ROAD_CREDIT, ROAD_FIX_THE_MAP, ROAD_PROFILE_LABELS, requestRoadCourse, type RoadFetch } from './maps-atlas-roads';
import type { AtlasGesturePoint, MapsAtlasStage } from './maps-atlas-stage';
import { ROUTE_CLASSES, type RouteClass } from '../routes/maps-routes';
import { mapsSelect } from '../rendering/maps-select';

/** Drafting areas and routes on the Atlas. A draft is private to its tab until Apply, which is guarded against what it read, and the
 * map stays level while one is open. Gestures arrive from the stage as positions; nothing here touches the renderer directly. */
export interface AtlasAuthoringHost {
	button(parent: HTMLElement, text: string, action: () => void, icon?: string, key?: string): HTMLButtonElement;
	iconButton(parent: HTMLElement, text: string, icon: string, action: () => void, key?: string): HTMLButtonElement;
	listen(element: HTMLElement, type: keyof HTMLElementEventMap, callback: (event: Event) => void): void;
	clear(root: HTMLElement): void;
	saveArea(area: AtlasArea, expected: AtlasArea | null): Promise<boolean>;
	saveRoute(route: AtlasRoute, expected: AtlasRoute | null): Promise<boolean>;
	roadRequest: RoadFetch;
	/** Whether road routing is on, without asking. */
	roadsAllowed(): boolean;
	/** On, or turned on now through its disclosure. */
	allowRoads(): Promise<boolean>;
}
export interface AtlasAuthoringContext {
	stage: MapsAtlasStage;
	host: AtlasAuthoringHost;
	bar: HTMLElement;
	/** Placed Locations and every route vertex a new point can join, leaving out the route being edited. */
	snaps(editing: string): { pins: readonly AtlasPoint[]; vertices: readonly AtlasPoint[] };
	/** Something else holds the map, such as a Timeline route being set. */
	blocked(): boolean;
	/** The draft began, ended or changed what the panels show. */
	changed(): void;
	finished(selected: string): void;
}
interface RouteDraft {
	type: 'route'; id: string; original: AtlasRoute | null; class: RouteClass; waypoints: AtlasPoint[]; vertex: number;
	profile: AtlasRoadProfile | null; course: AtlasPoint[] | null; asking: boolean; again: boolean; failure: string;
}
export interface AtlasAreaStart { id: string; role: AtlasAreaRole; kind: string; title: string; location?: string; original: AtlasArea | null; }
interface AreaDraft extends AtlasAreaStart { type: 'area'; name: string; polygons: AtlasPolygon[]; tool: 'brush' | 'lasso'; erase: boolean; size: number; }
const HANDLE_REACH = 10, SNAP_REACH = 10, LINE_REACH = 8, DRAG_START = 4;
const BRUSH_PIXELS = (size: number) => 6 + size * 3;
const WORLD_PIXELS = (zoom: number) => 512 * 2 ** zoom;
const samePoint = (a: AtlasPoint, b: AtlasPoint) => a[0] === b[0] && a[1] === b[1];
/** Where in the waypoint list a point on this segment of the drawn line belongs. A road course has many vertices between waypoints, which it holds as exact vertices, in order. */
export function atlasWaypointSlot(line: readonly AtlasPoint[], waypoints: readonly AtlasPoint[], segment: number): number {
	let next = 0;
	for (let i = 0; i <= segment && next < waypoints.length; i++) if (samePoint(line[i]!, waypoints[next]!)) next++;
	return Math.max(1, Math.min(waypoints.length - 1, next));
}

/** One stroke painted into a draft, in a plane fitted to the draft and the stroke. Accepted geometry is never simplified, only new paint.
 * Refuses, leaving the draft as it was, if the result can't be a valid area. */
export function atlasPaint(base: readonly AtlasPolygon[], stroke: readonly AtlasPoint[], tool: 'brush' | 'lasso', radius: number, erase: boolean): AtlasPolygon[] {
	const plane = atlasPlane(base, stroke, radius), into = (polygon: AtlasPolygon) => ({ outer: polygon.outer.map(plane.into), holes: polygon.holes.map(hole => hole.map(plane.into)) });
	const r = radius * plane.scale, path = stroke.map(plane.into);
	let paint;
	if (tool === 'lasso') paint = lassoPaintPolygons(path, 1, Math.max(r * .05, 1e-5));
	else {
		// In short runs, as the image tools do: a long stroke's circles at once are far slower to union.
		paint = [] as ReturnType<typeof areaBrushStroke>;
		for (let i = 0; i < path.length; i += 15) paint = simplifyPaintPolygons(paintAreaPolygons(paint, areaBrushStroke(path.slice(Math.max(0, i - 1), i + 16), r, 1)), r * .025, 1);
	}
	let planar: ReturnType<typeof paintAreaPolygons>;
	try { planar = paintAreaPolygons(base.map(into), paint, erase); }
	catch { throw new Error('This stroke could not be joined to the area. The previous draft is unchanged.'); }
	if (!planar.length) return [];
	// Stored coordinates are rounded, which can pinch a sliver the clipper left. Each pass removes a little more of that detail, all of it far below a pixel.
	const stored = (polygons: typeof planar): AtlasPolygon[] => polygons.map(polygon => ({ outer: polygon.outer.map(p => atlasRounded(plane.out(p))), holes: polygon.holes.map(hole => hole.map(p => atlasRounded(plane.out(p)))) }));
	const step = 1e-7 / 360 * plane.scale;
	for (let tolerance = 0; tolerance <= step * 64; tolerance = tolerance ? tolerance * 2 : step * 2) {
		const out = stored(tolerance ? simplifyPaintPolygons(planar, tolerance, 1) : planar);
		if (atlasPolygonsValid(out)) return out;
	}
	throw new Error('This area has an unresolved boundary. The previous draft is unchanged.');
}

export class AtlasAuthoring {
	private draft: RouteDraft | AreaDraft | null = null;
	private releaseGestures: (() => void) | null = null;
	private busy = false;
	private stroke: AtlasPoint[] | null = null;
	private dragging = -1;
	/** Where a press began, until the pointer has moved far enough to be a drag. A plain click on a waypoint selects it and leaves it exactly where it is. */
	private pressed: { x: number; y: number } | null = null;
	private waypointsAtPress = 0;
	private cursor: AtlasPoint | null = null;
	/** Where a click would insert a waypoint, shown while the pointer is on the line. */
	private ghost: AtlasPoint | null = null;
	private refreshStatus: () => void = () => {};
	private frame: number | null = null;
	constructor(private context: AtlasAuthoringContext) {}
	get active(): boolean { return !!this.draft; }
	get routeDraft(): boolean { return this.draft?.type === 'route'; }
	private begin(draft: RouteDraft | AreaDraft): void {
		this.draft = draft; this.stroke = null; this.dragging = -1; this.cursor = null;
		this.releaseGestures = this.context.stage.captureGestures({ down: point => this.down(point), move: (point, held) => this.move(point, held), up: point => this.up(point) });
		this.renderBar(); this.draw(); this.context.changed();
	}
	beginRoute(start?: AtlasPoint, route?: AtlasRoute): void {
		if (this.draft || this.context.blocked()) return;
		this.begin({ type: 'route', id: route?.id ?? `route-${crypto.randomUUID()}`, original: route ?? null, class: route?.class ?? 'primary', waypoints: route ? structuredClone(route.roads?.waypoints ?? route.points) : start ? [[...start]] : [], vertex: 0, profile: route?.roads?.profile ?? null, course: route?.roads ? structuredClone(route.points) : null, asking: false, again: false, failure: '' });
	}
	beginArea(start: AtlasAreaStart): void {
		if (this.draft || this.context.blocked()) return;
		this.begin({ ...start, type: 'area', name: start.original?.name ?? '', polygons: structuredClone(start.original?.polygons ?? []), tool: 'brush', erase: false, size: 4 });
	}
	cancel(): void { this.end(); this.context.finished(''); }
	private stopFrame(): void { if (this.frame !== null) window.cancelAnimationFrame(this.frame); this.frame = null; }
	private end(): void {
		this.stopFrame(); this.draft = null; this.releaseGestures?.(); this.releaseGestures = null; this.refreshStatus = () => {};
		this.context.stage.setDraft(null); this.renderBar();
	}
	dispose(): void { this.stopFrame(); this.draft = null; this.releaseGestures?.(); this.releaseGestures = null; }

	private snap(point: AtlasGesturePoint, last: AtlasPoint | undefined): AtlasPoint {
		const { pins, vertices } = this.context.snaps(this.draft?.id ?? ''), stage = this.context.stage;
		for (const candidates of [pins, vertices]) {
			let best: AtlasPoint | null = null, reach = SNAP_REACH;
			for (const candidate of candidates) {
				const at = stage.screenOf(candidate), gap = at ? Math.hypot(at.x - point.x, at.y - point.y) : Infinity;
				if (gap <= reach) { best = candidate; reach = gap; }
			}
			if (best) return [...best];
		}
		return atlasRounded([last ? atlasContinue(last[0], point.lng) : point.lng, point.lat]);
	}
	private handleAt(draft: RouteDraft, point: AtlasGesturePoint): number {
		let found = -1, reach = HANDLE_REACH;
		draft.waypoints.forEach((waypoint, index) => { const at = this.context.stage.screenOf(waypoint), gap = at ? Math.hypot(at.x - point.x, at.y - point.y) : Infinity; if (gap <= reach) { found = index; reach = gap; } });
		return found;
	}
	/** The nearest spot on the drawn line within reach of the pointer, and the segment it's on. */
	private onLine(draft: RouteDraft, point: AtlasGesturePoint): { segment: number; at: AtlasPoint } | null {
		const line = draft.course ?? draft.waypoints, stage = this.context.stage;
		let best: { segment: number; at: AtlasPoint } | null = null, reach = LINE_REACH, previous = line[0] ? stage.screenOf(line[0]) : null;
		for (let i = 1; i < line.length; i++) {
			const next = stage.screenOf(line[i]!); if (!previous || !next) { previous = next; continue; }
			const dx = next.x - previous.x, dy = next.y - previous.y, t = Math.max(0, Math.min(1, ((point.x - previous.x) * dx + (point.y - previous.y) * dy) / (dx * dx + dy * dy || 1)));
			const gap = Math.hypot(previous.x + t * dx - point.x, previous.y + t * dy - point.y);
			if (gap <= reach) { const a = line[i - 1]!, b = line[i]!; best = { segment: i - 1, at: atlasRounded([a[0] + t * (b[0] - a[0]), a[1] + t * (b[1] - a[1])]) }; reach = gap; }
			previous = next;
		}
		return best;
	}
	private canAddWaypoint(draft: RouteDraft): boolean { return draft.waypoints.length < (draft.profile ? ATLAS_MAX_ROAD_WAYPOINTS : ATLAS_MAX_ROUTE_POINTS); }
	private brushRadius(draft: AreaDraft): number { return BRUSH_PIXELS(draft.size) / WORLD_PIXELS(this.context.stage.zoomNow()); }
	private down(point: AtlasGesturePoint): void {
		const draft = this.draft; if (!draft || this.busy) return;
		if (draft.type === 'route') {
			this.dragging = this.handleAt(draft, point); this.waypointsAtPress = draft.waypoints.length;
			// On the line, a press makes a new waypoint there, which the same press can drag into place.
			const hit = this.dragging < 0 && draft.waypoints.length >= 2 && this.canAddWaypoint(draft) ? this.onLine(draft, point) : null;
			if (hit) { this.dragging = atlasWaypointSlot(draft.course ?? draft.waypoints, draft.waypoints, hit.segment); draft.waypoints.splice(this.dragging, 0, hit.at); }
			this.ghost = null;
			if (this.dragging >= 0) { this.pressed = { x: point.x, y: point.y }; draft.vertex = this.dragging; this.draw(); this.refreshStatus(); }
			return;
		}
		this.stroke = [atlasRounded([point.lng, point.lat])]; this.draw();
	}
	private move(point: AtlasGesturePoint, held: boolean): void {
		const draft = this.draft; if (!draft) return;
		if (draft.type === 'route') {
			if (!held) {
				const ghost = this.handleAt(draft, point) < 0 && this.canAddWaypoint(draft) ? this.onLine(draft, point)?.at ?? null : null;
				if (ghost || this.ghost) { this.ghost = ghost; this.drawNextFrame(); }
				return;
			}
			if (this.dragging < 0) return;
			if (this.pressed && Math.hypot(point.x - this.pressed.x, point.y - this.pressed.y) < DRAG_START) return;
			this.pressed = null;
			const before = draft.waypoints[this.dragging - 1] ?? draft.waypoints[this.dragging + 1];
			draft.waypoints[this.dragging] = atlasRounded([before ? atlasContinue(before[0], point.lng) : point.lng, point.lat]);
			this.draw(); return;
		}
		const previous = this.stroke?.at(-1);
		this.cursor = [previous ? atlasContinue(previous[0], point.lng) : point.lng, point.lat];
		if (previous) {
			const spacing = draft.tool === 'lasso' ? 4 : BRUSH_PIXELS(draft.size) * .5, at = this.context.stage.screenOf(previous);
			if (at && Math.hypot(at.x - point.x, at.y - point.y) >= spacing) this.stroke!.push(atlasRounded(this.cursor));
		}
		this.drawNextFrame();
	}
	/** A large draft goes to the renderer's worker in whole, so pointer moves send it at most once a frame. */
	private drawNextFrame(): void { if (this.frame === null) this.frame = window.requestAnimationFrame(() => { this.frame = null; this.draw(); }); }
	private up(point: AtlasGesturePoint): void {
		const draft = this.draft; if (!draft || this.busy) return;
		if (draft.type === 'route') {
			if (this.dragging >= 0 && this.pressed) {
				// Inserted or selected, and not dragged. An inserted waypoint changes the course; a selected one changes nothing.
				const inserted = draft.waypoints.length !== this.waypointsAtPress; this.dragging = -1; this.pressed = null;
				if (inserted) this.routeEdited(draft); else { this.draw(); this.refreshStatus(); }
				return;
			}
			if (this.dragging >= 0) {
				const others = draft.waypoints[this.dragging - 1] ?? draft.waypoints[this.dragging + 1];
				const moved = this.snap(point, others), at = this.dragging; draft.waypoints[at] = moved; this.dragging = -1;
				// Dropped onto its neighbour, the two are one waypoint.
				const neighbour = [draft.waypoints[at - 1], draft.waypoints[at + 1]].some(other => other && samePoint(other, moved));
				if (neighbour && draft.waypoints.length > 2) { draft.waypoints.splice(at, 1); draft.vertex = Math.max(0, at - 1); }
			} else {
				if (!this.canAddWaypoint(draft)) return;
				const next = this.snap(point, draft.waypoints.at(-1)); if (draft.waypoints.at(-1) && samePoint(draft.waypoints.at(-1)!, next)) return;
				draft.waypoints.push(next); draft.vertex = draft.waypoints.length - 1;
			}
			this.routeEdited(draft); return;
		}
		const stroke = this.stroke; this.stroke = null; if (!stroke) return;
		try { if (draft.tool === 'brush' || stroke.length >= 3) draft.polygons = atlasPaint(draft.polygons, stroke, draft.tool, this.brushRadius(draft), draft.erase); }
		catch (error) { this.statusNote = error instanceof Error ? error.message : 'The area geometry needs review.'; }
		this.draw(); this.refreshStatus();
	}
	private statusNote = '';
	private routeEdited(draft: RouteDraft): void {
		draft.course = null; draft.failure = '';
		if (draft.profile && draft.waypoints.length >= 2) this.askForCourse(draft);
		this.draw(); this.refreshStatus();
	}
	/** One question at a time per draft. Edits made while one is out are asked once after it returns, so a burst of clicks stays polite. */
	private askForCourse(draft: RouteDraft): void {
		if (draft.asking) { draft.again = true; return; }
		const profile = draft.profile; if (!profile) return;
		// A road route being edited after road routing was turned off: say so once, rather than asking at every waypoint.
		if (!this.context.host.roadsAllowed()) { draft.failure = 'Online road routing is off, so this course can’t be updated. Turn it on in Saga’s settings, or choose Draw by hand.'; return; }
		draft.asking = true; this.refreshStatus();
		void requestRoadCourse(draft.waypoints, profile, this.context.host.roadRequest).then(course => {
			if (this.draft === draft && !draft.again) { draft.course = course; draft.failure = ''; }
		}, (error: unknown) => {
			if (this.draft === draft && !draft.again) draft.failure = error instanceof Error ? error.message : 'The road router could not be reached.';
		}).finally(() => {
			draft.asking = false;
			if (this.draft !== draft) return;
			if (draft.again) { draft.again = false; if (draft.profile && draft.waypoints.length >= 2) this.askForCourse(draft); }
			this.draw(); this.refreshStatus();
		});
	}
	private draw(): void {
		const draft = this.draft; if (!draft) return;
		if (draft.type === 'route') {
			const line = draft.course ?? draft.waypoints;
			this.context.stage.setDraft({ polygons: [], lines: line.length >= 2 ? [{ points: line, tentative: !!draft.profile && !draft.course }] : [], points: [...draft.waypoints.map((at, index) => ({ at, radius: 5, active: index === draft.vertex })), ...(this.ghost ? [{ at: this.ghost, radius: 4, ring: true }] : [])] });
			return;
		}
		const width = BRUSH_PIXELS(draft.size) * 2;
		this.context.stage.setDraft({ polygons: draft.polygons, lines: this.stroke && this.stroke.length > 1 ? [{ points: draft.tool === 'lasso' ? [...this.stroke, this.stroke[0]!] : this.stroke, ...(draft.tool === 'brush' ? { width } : {}), tentative: draft.tool === 'lasso' }] : [], points: this.cursor && draft.tool === 'brush' ? [{ at: this.cursor, radius: BRUSH_PIXELS(draft.size), ring: true }] : [] });
	}
	private routeValid(draft: RouteDraft): boolean {
		const points = draft.course ?? draft.waypoints;
		return draft.waypoints.length >= 2 && points.length >= 2 && points.length <= ATLAS_MAX_ROUTE_POINTS && !points.some((p, i) => i > 0 && samePoint(p, points[i - 1]!)) && (!draft.profile || !!draft.course && !draft.asking);
	}
	private async applyRoute(draft: RouteDraft): Promise<void> {
		if (this.busy || !this.routeValid(draft)) return;
		this.busy = true; this.refreshStatus();
		const route: AtlasRoute = { id: draft.id, class: draft.class, points: draft.course ?? draft.waypoints, ...(draft.profile ? { roads: { profile: draft.profile, waypoints: draft.waypoints } } : {}) };
		const saved = await this.context.host.saveRoute(route, draft.original).finally(() => { this.busy = false; });
		if (saved && this.draft === draft) { this.end(); this.context.finished(draft.id); } else this.refreshStatus();
	}
	private areaValid(draft: AreaDraft): boolean { return draft.polygons.length > 0 && atlasAreaVertices(draft.polygons) <= ATLAS_MAX_AREA_VERTICES; }
	private async applyArea(draft: AreaDraft): Promise<void> {
		if (this.busy || !this.areaValid(draft)) return;
		this.busy = true; this.refreshStatus();
		const name = draft.name.trim();
		const area: AtlasArea = { id: draft.id, role: draft.role, kind: draft.kind, polygons: draft.polygons, ...(draft.location ? { location: draft.location } : {}), ...(!draft.location && name ? { name } : {}) };
		const saved = await this.context.host.saveArea(area, draft.original).finally(() => { this.busy = false; });
		if (saved && this.draft === draft) { this.end(); this.context.finished(draft.location ?? draft.id); } else this.refreshStatus();
	}
	/** Area tools sit on the map like Locate, since an area has nothing to show in the inspector until it has a shape. */
	private renderBar(): void {
		const { bar, host } = this.context, draft = this.draft; host.clear(bar); bar.empty();
		bar.toggleClass('is-hidden', draft?.type !== 'area');
		if (draft?.type !== 'area') return;
		const status = bar.createSpan({ attr: { role: 'status' } }), tools = bar.createDiv({ cls: 'saga-maps-control-group', attr: { role: 'group', 'aria-label': 'Area tools' } }), toggles: (() => void)[] = [];
		const toggle = (label: string, icon: string, key: string, active: () => boolean, run: () => void) => {
			const button = host.button(tools, label, () => { run(); for (const sync of toggles) sync(); this.refreshStatus(); this.draw(); }, icon, key); button.addClass('saga-maps-toggle');
			const sync = () => { button.toggleClass('is-active', active()); button.setAttribute('aria-pressed', String(active())); }; toggles.push(sync); sync();
		};
		toggle('Brush', 'brush', 'area-tool:brush', () => draft.tool === 'brush', () => { draft.tool = 'brush'; });
		toggle('Lasso', 'lasso', 'area-tool:lasso', () => draft.tool === 'lasso', () => { draft.tool = 'lasso'; });
		toggle('Erase', 'eraser', 'area-erase', () => draft.erase, () => { draft.erase = !draft.erase; });
		const size = bar.createEl('label', { cls: 'saga-maps-seed', text: 'Brush size' }).createEl('input', { type: 'number', value: String(draft.size), attr: { min: '0', max: '12', step: '1', 'aria-label': 'Brush size', 'data-maps-focus': 'area-brush-size' } });
		host.listen(size, 'input', () => { const value = Number(size.value); if (Number.isFinite(value)) draft.size = Math.max(0, Math.min(12, value)); });
		if (!draft.location) {
			const name = bar.createEl('input', { value: draft.name, attr: { placeholder: 'Area name', 'aria-label': 'Area name', 'data-maps-focus': 'area-name' } });
			host.listen(name, 'input', () => { draft.name = name.value; });
		}
		const apply = host.button(bar, 'Apply', () => { void this.applyArea(draft); }, 'check', 'area-apply'); apply.addClass('saga-maps-primary-action');
		host.button(bar, 'Cancel area edit', () => this.cancel(), 'x', 'area-cancel');
		this.statusNote = '';
		this.refreshStatus = () => {
			const vertices = atlasAreaVertices(draft.polygons), over = vertices > ATLAS_MAX_AREA_VERTICES, measured = draft.polygons.length ? ` About ${Math.round(atlasAreaKm2(draft.polygons)).toLocaleString()} km².` : '';
			status.setText(this.statusNote || (over ? `This area has ${vertices.toLocaleString()} points, more than the ${ATLAS_MAX_AREA_VERTICES.toLocaleString()} it can hold. Erase some detail.` : `${draft.title}.${measured} ${draft.tool === 'lasso' ? 'Draw a loop' : 'Drag over the map'} to ${draft.erase ? 'erase' : 'paint'}; Shift-drag pans. Nothing is saved until you apply.`));
			this.statusNote = ''; apply.disabled = this.busy || !this.areaValid(draft);
		};
		this.refreshStatus();
	}
	/** The route draft fills the inspector, as on an image map. */
	routeDetails(panel: HTMLElement): void {
		const draft = this.draft; if (draft?.type !== 'route') return;
		const { host } = this.context, identity = panel.createDiv('saga-maps-detail-identity');
		setIcon(identity.createSpan('saga-maps-icon'), 'signpost');
		const heading = identity.createDiv('saga-maps-detail-heading'); heading.createEl('h2', { text: draft.original ? 'Edit route' : 'Add new route' });
		heading.createSpan({ cls: 'saga-maps-muted', text: 'Authored atlas route' });
		panel.createDiv({ cls: 'saga-maps-hint', text: 'Click to add waypoints at the end, or click the line to insert one. Drag handles to edit. Points snap to placed Locations and existing route vertices. Shift-drag pans. Apply saves the route on this atlas.' });
		const controls = panel.createDiv('saga-maps-detail-primary'), onChange = (select: HTMLSelectElement, run: () => void) => host.listen(select, 'change', run);
		let syncFollow: () => void = () => {};
		const routeClass = mapsSelect(controls, ROUTE_CLASSES.map(value => [value, value[0]!.toUpperCase() + value.slice(1)] as const), draft.class, { 'aria-label': 'Route class', 'data-maps-focus': 'route-class' }, onChange);
		host.listen(routeClass, 'change', () => { draft.class = routeClass.value as RouteClass; });
		const follow = mapsSelect(controls, [['', 'Draw by hand'], ...ATLAS_ROAD_PROFILES.map(profile => [profile, `Follow roads: ${ROAD_PROFILE_LABELS[profile].toLowerCase()}`] as const)], draft.profile ?? '', { 'aria-label': 'Follow roads', 'data-maps-focus': 'route-follow' }, (select, sync) => { syncFollow = sync; host.listen(select, 'change', sync); });
		host.listen(follow, 'change', () => {
			const wanted = (follow.value || null) as AtlasRoadProfile | null;
			if (!wanted) { draft.profile = null; this.routeEdited(draft); return; }
			void host.allowRoads().catch(() => false).then(allowed => {
				if (this.draft !== draft) return;
				if (allowed) { draft.profile = wanted; this.routeEdited(draft); }
				else { follow.value = draft.profile ?? ''; syncFollow(); }
			});
		});
		const privacy = panel.createDiv({ cls: 'saga-maps-muted saga-atlas-hint', text: 'Following roads sends these waypoints’ coordinates to FOSSGIS’s road router, which logs requests. No names or notes are sent. The course is then saved here and works offline.' });
		const status = panel.createDiv({ cls: 'saga-maps-hint', attr: { role: 'status' } }), actions = panel.createDiv('saga-maps-detail-actions');
		host.button(actions, 'Undo last waypoint', () => { draft.waypoints.pop(); draft.vertex = Math.max(0, draft.waypoints.length - 1); this.routeEdited(draft); }, 'undo-2');
		host.button(actions, 'Delete selected waypoint', () => { draft.waypoints.splice(draft.vertex, 1); draft.vertex = Math.max(0, draft.vertex - 1); this.routeEdited(draft); }, 'minus');
		const apply = host.button(actions, 'Apply', () => { void this.applyRoute(draft); }, 'check', 'route-apply'); apply.addClass('saga-maps-primary-action');
		host.button(actions, 'Cancel', () => this.cancel(), 'x', 'route-cancel');
		this.refreshStatus = () => {
			privacy.toggleClass('is-hidden', !draft.profile);
			const line = draft.course ?? draft.waypoints, length = line.length >= 2 ? ` About ${formatKm(atlasLengthKm(line))}.` : '';
			status.setText(draft.failure || (draft.asking ? 'Asking the road router…' : `${draft.waypoints.length} waypoint${draft.waypoints.length === 1 ? '' : 's'}.${length}`));
			status.toggleClass('saga-maps-warning', !!draft.failure);
			apply.disabled = this.busy || !this.routeValid(draft);
		};
		this.refreshStatus();
	}
}
/** What the service asks for wherever a course it supplied is shown. */
export function roadCredit(panel: HTMLElement): void {
	const line = panel.createDiv({ cls: 'saga-maps-muted', text: `${ROAD_CREDIT}. ` });
	line.createEl('a', { text: 'Report a map problem', attr: { href: ROAD_FIX_THE_MAP, target: '_blank', rel: 'noopener' } });
}
