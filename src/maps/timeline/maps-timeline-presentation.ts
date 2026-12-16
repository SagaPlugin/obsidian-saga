import { characterAt, type CharacterHistory, type CharacterState, type MapsAnchor } from './maps-chronology';
import { chronologyDateText } from '../../timeline/timeline-chronology';
import { inspectHierarchy } from '../maps-hierarchy';
import { projectLocation, type SpatialContext, type SpatialPosition } from '../rendering/maps-projection';
import type { TimelineEventItem, TimelineRef } from '../../timeline/timeline-view-model';
import type { TimelineJourney } from './maps-timeline-journeys';
import type { MapRecord } from '../image/maps-image-model';
import type { MapPoint } from '../maps-model';
import { samePoint, type RouteEdge } from '../routes/maps-routes';
import type { AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import type { CheckpointRouteReader } from '../routes/maps-checkpoint-travel';
import type { TravelEdgeRef } from '../../timeline/timeline-travel';
import type { TravelLeg } from './maps-timeline-animation';

/** Static paint buckets, derived only from accepted journeys. Canonical edge direction
 * aligns the dots even for opposing travel; repeated visits never overpaint a color.
 * Unshared roads keep the same density regardless of unrelated displayed Characters. */
export function timelineTravelStrokes(journeys: readonly TimelineJourney[], network?: ReadonlyMap<string, Pick<RouteEdge, 'from' | 'to' | 'points'>>, checkpoint?: CheckpointRouteReader<MapRecord | AtlasJourneyMap>) {
	const segments = new Map<string, { points: readonly MapPoint[]; journeys: Set<TimelineJourney>; characters: Set<string> }>();
	const add = (id: string, points: readonly MapPoint[], journey: TimelineJourney) => {
		const segment = segments.get(id) ?? { points, journeys: new Set(), characters: new Set() };
		segment.journeys.add(journey); segment.characters.add(journey.character.key); segments.set(id, segment);
	};
	const connector = (a: MapPoint, b: MapPoint, journey: TimelineJourney) => {
		if (samePoint(a, b)) return;
		const points = [a, b].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
		add(`connector:${JSON.stringify(points)}`, points, journey);
	};
	const cuts = new Map<string, number[]>();
	const ranged = (ref: TravelEdgeRef): TravelEdgeRef => {
		if (ref.start !== undefined && ref.end !== undefined) return ref;
		const edge = network?.get(ref.edgeId);
		return { ...ref, start: edge?.from === ref.from ? 0 : 1, end: edge?.from === ref.from ? 1 : 0 };
	};
	if (checkpoint) for (const journey of journeys) if (journey.status === 'routed') for (const ref of journey.edges) {
		const range = ranged(ref), list = cuts.get(ref.edgeId) ?? []; list.push(range.start!, range.end!); cuts.set(ref.edgeId, list);
	}
	for (const [id, values] of cuts) cuts.set(id, [...new Set(values)].sort((a, b) => a - b));
	// Automatic journeys reuse the same accepted reference arrays across Events and
	// Characters. Resolve each reference's fractional paint pieces once per draw.
	const pieces = new Map<TravelEdgeRef, { id: string; points: readonly MapPoint[] }[]>(); let cachedPieces = 0;
	for (const journey of journeys) {
		if (!journey.points.length) continue;
		if (journey.status !== 'routed') { add(journey.key, journey.points, journey); continue; }
		if (journey.drawingLength !== undefined) { for (let i = 1; i < journey.points.length; i++) connector(journey.points[i - 1]!, journey.points[i]!, journey); continue; }
		if (checkpoint) {
			for (const original of journey.edges) {
				let parts = pieces.get(original);
				if (!parts) {
					parts = []; const ref = ranged(original), spans = cuts.get(ref.edgeId)!;
					for (let i = 1; i < spans.length; i++) {
						const start = spans[i - 1]!, end = spans[i]!;
						if (start >= Math.min(ref.start!, ref.end!) && end <= Math.max(ref.start!, ref.end!)) {
							const id = `${ref.edgeId}:${start}:${end}`; parts.push({ id, points: segments.get(id)?.points ?? checkpoint.geometry({ ...ref, start, end }) });
						}
					}
					if (pieces.size < 4096 && cachedPieces + parts.length <= 32000) { pieces.set(original, parts); cachedPieces += parts.length; }
				}
				for (const part of parts) add(part.id, part.points, journey);
			}
			const first = journey.edges[0], last = journey.edges.at(-1);
			if (first) connector(journey.points[0]!, checkpoint.geometry(ranged(first))[0]!, journey);
			if (last) connector(journey.points.at(-1)!, checkpoint.geometry(ranged(last)).at(-1)!, journey);
			continue;
		}
		for (const ref of journey.edges) {
			const edge = network?.get(ref.edgeId); if (edge) add(ref.edgeId, edge.points, journey);
		}
		// The reader admits only straight, bounded land connectors at either end.
		const first = journey.edges[0], last = journey.edges.at(-1);
		const entry = first && network?.get(first.edgeId), exit = last && network?.get(last.edgeId);
		if (entry) connector(journey.points[0]!, first.from === entry.from ? entry.points[0]! : entry.points.at(-1)!, journey);
		if (exit) connector(journey.points.at(-1)!, last.to === exit.to ? exit.points.at(-1)! : exit.points[0]!, journey);
	}
	const buckets = new Map<string, { points: (readonly MapPoint[])[]; journeys: Set<TimelineJourney>; count: number; slot: number }>();
	for (const segment of segments.values()) {
		const characters = [...segment.characters].sort();
		for (const character of characters) {
			const own = [...segment.journeys].filter(j => j.character.key === character), journey = own[0]!;
			const count = journey.status === 'routed' ? characters.length : 1, slot = characters.indexOf(character), key = `${character}:${journey.status}:${count}:${slot}`;
			const bucket = buckets.get(key) ?? { points: [], journeys: new Set(), count, slot };
			bucket.points.push(segment.points); for (const item of own) bucket.journeys.add(item); buckets.set(key, bucket);
		}
	}
	return [...buckets.values()].map(bucket => ({ ...bucket, journeys: [...bucket.journeys] }));
}

/** A playback part. `legs` gives each journey's playback time where the caller times them. */
export interface TimelineTravelPart { d: string; km: number; legs?: TravelLeg[]; }
/** A polyline's length on the drawn plane, in the units of a course's path. Never `lengthKm`, which differs from the
 * drawing on a World or the Atlas. */
export const travelDrawnSpan = (points: readonly MapPoint[], extent: { widthKm: number; heightKm: number }): number =>
	points.reduce((sum, p, i) => i ? sum + Math.hypot((p[0] - points[i - 1]![0]) * extent.widthKm, (p[1] - points[i - 1]![1]) * extent.heightKm) : 0, 0);
/** SVG dashes restart at M. Join genuinely consecutive legs into one physical course;
 * retain gaps as separate sequential playback parts, never a connecting line.
 * `leg` gives each routed journey's span (`travelDrawnSpan`) and playback time; its result is never mutated. */
export function timelineTravelCourse(journeys: readonly TimelineJourney[], extent: { widthKm: number; heightKm: number },
	leg?: (journey: TimelineJourney) => TravelLeg): { parts: TimelineTravelPart[]; totalKm: number } {
	const runs: { points: MapPoint[]; km: number; legs: TravelLeg[] }[] = []; let previous: TimelineJourney | null = null;
	for (const journey of journeys) {
		if (journey.status !== 'routed') { previous = null; continue; }
		const last = runs[runs.length - 1], legs: TravelLeg[] = leg ? [leg(journey)] : [];
		if (previous && last && previous.destinationEvents.some(e => journey.sourceEvents.some(source => source.path === e.path)) && samePoint(last.points[last.points.length - 1]!, journey.points[0])) {
			for (let i = 1; i < journey.points.length; i++) last.points.push(journey.points[i]!); last.km += journey.drawingLength ?? journey.lengthKm!; last.legs.push(...legs);
		} else runs.push({ points: [...journey.points], km: journey.drawingLength ?? journey.lengthKm!, legs });
		previous = journey;
	}
	return { parts: runs.map(run => ({ d: `M${run.points.map(p => `${p[0] * extent.widthKm},${p[1] * extent.heightKm}`).join('L')}`, km: run.km, ...leg ? { legs: run.legs } : {} })),
		totalKm: runs.reduce((sum, run) => sum + run.km, 0) };
}

/** Presentation only: every member retains its own certainty and establishing events. */
export interface TimelineMarkerMember {
	state: CharacterState;
	spatial: SpatialPosition | null;
	label: string;
	text: string;
	events: TimelineEventItem[];
	color?: string;
	image?: string;
	/** Event orders when several Events share this selected World date/time. */
	orders?: readonly number[];
}

export { worldTimeStops, type WorldTimeStop } from '../../timeline/timeline-chronology';
import type { WorldTimeStop } from '../../timeline/timeline-chronology';
/** Each marker is an existing resolver-confirmed Event assertion within the selected time, never an invented winner. */
export function worldStatesAt(history: CharacterHistory, cursor: WorldTimeStop): { state: CharacterState; orders?: number[] }[] {
	const active = cursor.events.filter(item => item.event.characters.some(character => character.key === history.character.key));
	const current = active.flatMap(item => {
		const state = characterAt(history, 'world', { at: cursor.at, event: item.event.path, anchor: item, label: cursor.label });
		if (!state.confirming.some(event => event.path === item.event.path) || state.location?.key !== item.event.location?.key) return [];
		return [{ state: { ...state, confirming: [item.event], lastConfirmed: false }, ...(cursor.events.length > 1 && item.event.groupOrder !== null ? { orders: [item.event.groupOrder] } : {}) }];
	});
	if (current.length) return current;
	const state = characterAt(history, 'world', cursor);
	return [{ state: { ...state, lastConfirmed: !!state.location } }];
}
export function markerMember(state: CharacterState, spatial: SpatialPosition | null, cursor: MapsAnchor, image?: string): TimelineMarkerMember {
	const exact = state.confirming.find(event => event.path === cursor.event);
	const events = exact ? [exact] : state.confirming;
	const colors = new Set(events.map(event => event.category.status === 'resolved' ? event.category.category.color : undefined));
	const status = spatial?.status === 'resolved' ? `${state.lastConfirmed ? 'Last confirmed' : 'Confirmed'}${spatial.area ? ' · Within area' : spatial.hierarchical ? ' · Projected location' : ''}`
		: spatial?.status === 'outside' ? 'Outside current map' : spatial?.status === 'unplaced' ? 'Unplaced' : spatial?.status === 'repair' ? 'Repair / unresolved' : 'Ambiguous / unresolved';
	const label = state.lastConfirmed && spatial?.status !== 'resolved' ? `Last confirmed · ${status}` : status;
	const confirmation = events.map(event => `${event.title} (${[chronologyDateText(event), event.timeText].filter(Boolean).join(' ') || 'No date'})`).join('; ');
	const pending = state.pending.map(event => `${event.title}: ${event.location?.name ?? 'unresolved'}`).join('; ');
	return { state, spatial, label, events, color: colors.size === 1 ? [...colors][0] : undefined, image,
		text: `${state.character.name} · ${state.location?.name ?? 'No confirmed Location'} · ${label}${confirmation ? ` · ${confirmation}` : ''}${state.reason ? ` · ${state.reason}` : ''}${pending ? ` Pending: ${pending}.` : ''}${spatial?.reason ? ` ${spatial.reason}` : ''}` };
}
export function groupTimelineMarkers(members: readonly TimelineMarkerMember[]): { key: string; point: readonly number[]; members: TimelineMarkerMember[] }[] {
	const grouped = new Map<string, { key: string; point: readonly number[]; members: TimelineMarkerMember[] }>();
	for (const member of members) {
		if (member.spatial?.status !== 'resolved' || !member.spatial.point) continue;
		const point = member.spatial.point, key = `${point[0]}:${point[1]}`;
		let group = grouped.get(key); if (!group) { group = { key, point, members: [] }; grouped.set(key, group); } group.members.push(member);
	}
	return [...grouped.values()];
}

/** A shared marker is a direct Event action only when every member has the same single establishing Event. */
export function sharedTimelineMarkerEvent(members: readonly TimelineMarkerMember[]): TimelineEventItem | null {
	const event = members[0]?.events[0];
	return event && members.every(member => member.events.length === 1 && member.events[0]!.path === event.path) ? event : null;
}

export interface TimelineParentTarget { mapId?: string; reason: string; /** Transient route for targeted action-time identity checks. */ mapIds?: readonly string[]; }
/** Only actual, valid bindings admit navigation, including a sibling reached through a containing map. */
export function timelineParentTarget(location: TimelineRef | null, context: SpatialContext): TimelineParentTarget {
	if (!location?.path || !context.locations.get(location.path)?.valid) return { reason: 'No confirmed, valid Location is available for navigation.' };
	const bindings = inspectHierarchy(context.maps, context.owner, path => context.locations.get(path)?.valid === true,
		context.locations.get(context.maps.find(map => map.mapId === context.currentMapId)?.locationPath ?? '')?.kind !== undefined ? path => context.locations.get(path)?.kind : undefined);
	let frontier = [context.currentMapId]; const seen = new Set(frontier), previous = new Map<string, string>();
	while (frontier.length) {
		const links = bindings.filter(binding => binding.status === 'valid' && (frontier.includes(binding.parentMapId) || frontier.includes(binding.childMapId ?? '')));
		const ids = [...new Set(links.flatMap(binding => [binding.parentMapId, binding.childMapId!]))].filter(id => !seen.has(id));
		for (const id of ids) {
			const link = links.find(binding => binding.parentMapId === id || binding.childMapId === id)!;
			previous.set(id, frontier.includes(link.parentMapId) ? link.parentMapId : link.childMapId!); seen.add(id);
		}
		frontier = ids;
	}
	const target = (mapId: string, reason: string): TimelineParentTarget => {
		const mapIds = [mapId]; let prior = previous.get(mapId);
		while (prior) { mapIds.push(prior); prior = previous.get(prior); }
		return { mapId, reason, mapIds };
	};
	const reachable = context.maps.filter(map => map.mapId !== context.currentMapId && seen.has(map.mapId));
	const exact = reachable.filter(map => map.locationPath === location.path);
	if (exact.length === 1) return target(exact[0]!.mapId, 'Open this Location’s existing map through its accepted map bindings.');
	if (exact.length > 1) return { reason: 'Several existing maps represent this Location; navigation is ambiguous. Repair the competing primary maps.' };
	const candidates = reachable.filter(map => projectLocation(location, { ...context, currentMapId: map.mapId }).status === 'resolved').map(map => map.mapId);
	const ancestorOf = (ancestor: string, child: string, visited = new Set<string>()): boolean => {
		if (ancestor === child) return true; if (visited.has(child)) return false; visited.add(child);
		return bindings.some(binding => binding.status === 'valid' && binding.childMapId === child && ancestorOf(ancestor, binding.parentMapId, visited));
	};
	const nearest = candidates.filter(id => !candidates.some(other => other !== id && ancestorOf(id, other)));
	if (nearest.length > 1) return { reason: 'Several containing maps are valid; navigation is ambiguous. Choose a map explicitly in Maps.' };
	if (nearest.length === 1) return target(nearest[0]!, 'Open the containing map through its accepted map bindings.');
	return { reason: 'No existing relevant map has an unambiguous accepted binding and placement. Review Geography or the map bindings.' };
}

/** Stable partition preserves the established candidate order and every eligible result. */
export function rankTimelineCandidates<T>(items: readonly T[], relevant: (item: T) => boolean): T[] {
	const first: T[] = [], rest: T[] = []; for (const item of items) (relevant(item) ? first : rest).push(item); return [...first, ...rest];
}

/** Bounded screen-space layout: a spatial hash avoids a quadratic collision pass. No coordinates are moved. */
export function timelineMarkerLayout(points: readonly { x: number; y: number; width: number }[], distant: boolean): { compact: boolean; above: boolean }[] {
	const cells = new Map<string, { x: number; y: number; width: number; height: number }[]>();
	return points.map(point => {
		let compact = distant, above = true;
		const box = (small: boolean, up: boolean) => ({ x: point.x - 12, y: point.y - (up ? 54 : -12), width: small ? 46 : point.width, height: 36 });
		const keys = (b: ReturnType<typeof box>) => { const result: string[] = []; for (let x = Math.floor(b.x / 220); x <= Math.floor((b.x + b.width) / 220); x++) for (let y = Math.floor(b.y / 80); y <= Math.floor((b.y + b.height) / 80); y++) result.push(`${x}:${y}`); return result; };
		const collides = (b: ReturnType<typeof box>) => keys(b).some(key => cells.get(key)?.some(a => b.x < a.x + a.width + 4 && b.x + b.width + 4 > a.x && b.y < a.y + a.height + 4 && b.y + b.height + 4 > a.y));
		if (collides(box(compact, true))) { above = false; if (collides(box(compact, false))) { compact = true; above = true; if (collides(box(true, true))) above = false; } }
		const chosen = box(compact, above); for (const key of keys(chosen)) { const bucket = cells.get(key) ?? []; bucket.push(chosen); cells.set(key, bucket); }
		return { compact, above };
	});
}
