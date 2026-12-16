import type { MapGeometry, MapOwner, MapPoint } from '../maps-model';
import { inspectHierarchy, mapLocationKind, type HierarchyMap } from '../maps-hierarchy';
import { beatAt, confirmedOrder, type CharacterHistory, type MapsAnchor, type MapsBeat } from '../timeline/maps-chronology';
import type { TimelineMode, TimelineRef } from '../../timeline/timeline-view-model';
import { toParent, validTransform, type ContinuityTransform } from '../landscape/maps-continuity';

/** Small accepted frame identity; never retain terrain, inherited anchors or City projection assets here. */
export interface SpatialFrame { parentMapId: string; parentObjectId: string; continuityRevision: number; footprintHash: string; transform: ContinuityTransform; }
export type SpatialMap = Omit<HierarchyMap, 'objects' | 'childMaps'> & {
	objects: { id: string; kind?: string; lorePath?: string; point: MapPoint | null; /** The point stands for an area, not an exact spot. */ area?: boolean }[];
	childMaps: (HierarchyMap['childMaps'][number] & { frame?: Omit<SpatialFrame, 'parentMapId' | 'parentObjectId'> })[];
	frame?: SpatialFrame;
};
export interface SpatialLocation { path: string; parent: string | null; valid: boolean; reason?: string; kind?: string | null; }
export interface SpatialContext { owner: MapOwner; currentMapId: string; maps: readonly SpatialMap[]; locations: ReadonlyMap<string, SpatialLocation>; issues?: readonly { message: string }[]; }
export interface SpatialPosition { status: 'resolved' | 'unplaced' | 'outside' | 'repair'; point?: MapPoint; objectId?: string; hierarchical?: boolean; area?: boolean; reason: string; }

/** Visual anchor only. No centroid/representative point is written into map documents. */
export function geometryMarker(geometry: MapGeometry | null): MapPoint | null {
	if (!geometry) return null;
	if (geometry.type === 'point') return [...geometry.point];
	if (geometry.type === 'multipolygon') {
		// The largest part's centroid when it lies inside the area; otherwise the middle of the widest stretch of the area at that height.
		const ringArea = (ring: readonly MapPoint[]) => Math.abs(ring.reduce((sum, p, i) => { const q = ring[(i + 1) % ring.length]!; return sum + p[0] * q[1] - q[0] * p[1]; }, 0));
		const part = geometry.polygons.reduce<typeof geometry.polygons[number] | null>((best, area) => !best || ringArea(area.outer) > ringArea(best.outer) ? area : best, null); if (!part) return null;
		const centre = geometryMarker({ type: 'polygon', points: part.outer })!, crossings: number[] = [];
		for (const ring of [part.outer, ...part.holes]) ring.forEach((a, i) => { const b = ring[(i + 1) % ring.length]!; if ((a[1] > centre[1]) !== (b[1] > centre[1])) crossings.push(a[0] + (b[0] - a[0]) * (centre[1] - a[1]) / (b[1] - a[1])); });
		crossings.sort((a, b) => a - b); let widest: [number, number] | null = null;
		for (let i = 0; i + 1 < crossings.length; i += 2) { const span: [number, number] = [crossings[i]!, crossings[i + 1]!]; if (span[0] <= centre[0] && centre[0] <= span[1]) return centre; if (!widest || span[1] - span[0] > widest[1] - widest[0]) widest = span; }
		return widest ? [(widest[0] + widest[1]) / 2, centre[1]] : centre;
	}
	const points = geometry.points; if (!points.length) return null;
	if (geometry.type === 'polygon') {
		let area = 0, x = 0, y = 0;
		for (let index = 0; index < points.length; index++) {
			const a = points[index]!, b = points[(index + 1) % points.length]!, cross = a[0] * b[1] - b[0] * a[1];
			area += cross; x += (a[0] + b[0]) * cross; y += (a[1] + b[1]) * cross;
		}
		if (Math.abs(area) > 1e-12) return [x / (3 * area), y / (3 * area)];
	}
	return [points.reduce((sum, point) => sum + point[0], 0) / points.length, points.reduce((sum, point) => sum + point[1], 0) / points.length];
}

export function projectLocation(location: TimelineRef, context: SpatialContext): SpatialPosition {
	const repair = (reason: string): SpatialPosition => ({ status: 'repair', reason });
	const path = location.path, semantic = path ? context.locations.get(path) : undefined;
	if (!path || !semantic?.valid) return repair(semantic?.reason ?? 'Location Lore is missing, outside its owner scope, or has an unresolved semantic type.');
	const current = context.maps.find(map => map.mapId === context.currentMapId);
	if (!current) return repair('Displayed map is missing or invalid.');
	if (current.owner.kind !== context.owner.kind || current.owner.id !== context.owner.id || !context.locations.get(current.locationPath)?.valid) return repair('Displayed map owner or Location binding needs repair.');
	const currentKind = context.locations.get(current.locationPath)?.kind;
	if (current.scale && current.scale !== 'region' && currentKind !== undefined && currentKind?.toLowerCase() !== mapLocationKind(current)) return repair('Displayed Location kind no longer matches its map scale. Review Geography.');
	const direct = current.objects.filter(object => object.lorePath === path);
	if (direct.length > 1) return repair('Competing direct Location bindings need repair.');
	if (current.scale && current.scale !== 'region' && direct[0]?.kind === (current.scale === 'world' ? 'continent' : current.scale === 'continent' ? 'country' : 'region')
		&& semantic.kind !== undefined && semantic.kind?.toLowerCase() !== direct[0].kind) return repair('Placed area kind no longer matches its Location Lore. Review Geography.');
	if (direct[0]?.point) return { status: 'resolved', point: direct[0].point, objectId: direct[0].id, area: direct[0].area === true, reason: direct[0].area ? 'Known within this area; the marker stands for the area, not an exact spot.' : 'Direct Location placement.' };
	if (current.source === 'image') {
		if (direct.length) return { status: 'unplaced', reason: 'This Location has no accepted manual pin on the image.' };
		let ancestor: string | null = path; const seen = new Set<string>();
		while (ancestor && ancestor !== current.locationPath) {
			if (seen.has(ancestor)) return repair('Location parent chain has a cycle.'); seen.add(ancestor);
			const record = context.locations.get(ancestor); if (!record?.valid) return repair(record?.reason ?? 'Location parent chain is unresolved.'); ancestor = record.parent;
		}
		return ancestor === current.locationPath ? { status: 'unplaced', reason: 'Place this Location directly on the image; semantic parenthood supplies no pixel coordinates.' }
			: { status: 'outside', reason: 'Location has no direct placement within this image map’s semantic scope.' };
	}
	const statuses = inspectHierarchy(context.maps, context.owner, candidate => context.locations.get(candidate)?.valid === true,
		context.locations.get(current.locationPath)?.kind !== undefined ? candidate => context.locations.get(candidate)?.kind : undefined);
	const byId = new Map(context.maps.map(map => [map.mapId, map]));
	const results: (SpatialPosition & { scopePath?: string })[] = [];
	for (const map of context.maps) {
		const placements = map.objects.filter(object => object.lorePath === path && object.point);
		if (map.mapId === current.mapId || !placements.length) continue;
		if (placements.length > 1) { results.push(repair('Competing child Location placements need repair.')); continue; }
		const follow = (id: string, seen: Set<string>, point: MapPoint, scopePath: string, identities: string[], area: boolean): void => {
			if (seen.has(id)) { results.push(repair('Child-map hierarchy cycle.')); return; }
			const parents = statuses.filter(binding => binding.childMapId === id);
			if (!parents.length) return;
			for (const binding of parents) {
				if (binding.status !== 'valid') { results.push(repair(binding.reason ?? 'Invalid child-map binding.')); continue; }
				const parent = byId.get(binding.parentMapId), object = parent?.objects.find(item => item.id === binding.objectId);
				if (!object?.point) { results.push({ status: 'unplaced', reason: 'A bound parent object has no accepted spatial placement.' }); continue; }
				// Prefer an accepted representation of the most specific bound place, rather than collapsing it to an administrative centroid.
				const representedPath = identities.slice(0, Math.max(0, identities.indexOf(scopePath)) + 1).find(identity => parent!.objects.some(item => item.lorePath === identity && item.point));
				const represented = representedPath ? parent!.objects.filter(item => item.lorePath === representedPath && item.point) : [];
				if (represented.length > 1) { results.push(repair('Competing parent Location representations need repair.')); continue; }
				const child = byId.get(id)!, held = child.frame, frame = parent!.childMaps.find(item => item.objectId === binding.objectId)?.frame;
				const physical = held && frame && held.parentMapId === parent!.mapId && held.parentObjectId === object.id
					&& held.continuityRevision === frame.continuityRevision && held.footprintHash === frame.footprintHash
					&& JSON.stringify(held.transform) === JSON.stringify(frame.transform) && validTransform(frame.transform);
				const transformed = physical ? toParent(frame.transform, point) : null;
				const placed = represented[0], exact = transformed?.every(value => value >= 0 && value <= 1) ? transformed : null;
				const nextPoint = placed?.point ?? exact ?? object.point, nextScope = placed?.lorePath ?? (exact ? scopePath : object.lorePath!);
				const nextArea = placed ? placed.area === true : exact ? area : object.area === true;
				if (parent!.mapId === current.mapId) results.push({ status: 'resolved', point: nextPoint, objectId: placed?.id ?? object.id, scopePath: nextScope, hierarchical: true, area: nextArea, reason: 'Projected through the explicit child-map binding chain.' });
				else follow(parent!.mapId, new Set([...seen, id]), nextPoint, nextScope, [...identities, parent!.locationPath], nextArea);
			}
		};
		follow(map.mapId, new Set(), placements[0]!.point!, map.scale === 'city' ? map.locationPath : path, [...new Set([path, map.locationPath])], placements[0]!.area === true);
	}
	const resolved = results.filter(result => result.status === 'resolved');
	const containsScope = (outer: string, inner: string, seen = new Set<string>()): boolean => {
		if (seen.has(inner)) return false; seen.add(inner);
		return statuses.some(binding => binding.status === 'valid' && byId.get(binding.childMapId ?? '')?.locationPath === inner
			&& (byId.get(binding.parentMapId)?.locationPath === outer || containsScope(outer, byId.get(binding.parentMapId)!.locationPath, seen)));
	};
	const precise = resolved.filter(result => !resolved.some(other => result.scopePath !== other.scopePath && containsScope(result.scopePath!, other.scopePath!)));
	if (new Set(precise.map(result => `${result.objectId}:${result.point!.map(value => Math.round(value * 1e9)).join(':')}`)).size > 1) return repair('Multiple child-map chains project to competing parent objects.');
	if (precise.length) {
		const result = precise[0]!;
		return { status: 'resolved', point: result.point, objectId: result.objectId, hierarchical: result.hierarchical, area: result.area, reason: result.reason };
	}
	if (results.length) return results[0]!;
	// Explicit accepted placements/bindings precede semantic ancestry classification. Parent Lore never invents a coordinate.
	const chain = new Set<string>(); let ancestor: string | null = path;
	while (ancestor && ancestor !== current.locationPath) {
		if (chain.has(ancestor)) return repair('Semantic Location parent cycle.'); chain.add(ancestor);
		const record = context.locations.get(ancestor); if (!record?.valid) return repair(record?.reason ?? 'Location parent chain is missing or unresolved.');
		ancestor = record.parent;
	}
	if (ancestor !== current.locationPath) return { status: 'outside', reason: 'Location is outside the displayed geography.' };
	const broken = statuses.find(binding => binding.status === 'repair' && ((binding.locationPath && chain.has(binding.locationPath))
		|| (binding.childMapId && chain.has(byId.get(binding.childMapId)?.locationPath ?? ''))));
	if (broken) return repair(broken.reason ?? 'Repair the incomplete child-map binding.');
	if (context.issues?.length) return repair('An invalid map file may interrupt this placement/binding chain. Review the owner Maps repair files.');
	return { status: 'unplaced', reason: 'Location belongs under this geography but has no complete accepted placement/binding chain.' };
}

export interface TravelSegment { from: MapPoint; to: MapPoint; fromLocation: TimelineRef; toLocation: TimelineRef; }
export interface ProjectedTravel { beat: MapsBeat; fromBeat: MapsBeat | null; segment: TravelSegment | null; }
export function projectTravel(history: CharacterHistory, resolve: (location: TimelineRef) => SpatialPosition): ProjectedTravel[] {
	let previous: { point?: MapPoint; location: TimelineRef; beat: MapsBeat } | null = null;
	const unordered = new Map<string, MapsBeat[]>();
	for (const beat of history.beats) if (beat.unordered) { const bucket = unordered.get(beat.scope.key) ?? []; bucket.push(beat); unordered.set(beat.scope.key, bucket); }
	return history.beats.map(beat => {
		if (beat.unordered || !beat.location) { previous = null; return { beat, fromBeat: null, segment: null }; }
		const position = resolve(beat.location);
		const prior = previous, mode = beat.scope.precision === 'scene' || beat.scope.precision === 'chapter' ? 'manuscript' : 'world';
		const intervening = unordered.size > 0 && prior && [...new Set([prior.beat.scope.key, beat.scope.key])].some(key => unordered.get(key)?.some(unknown => unknown.events.some(item =>
			!prior.beat.events.every(last => confirmedOrder(item, last, mode) === -1) && !beat.events.every(next => confirmedOrder(item, next, mode) === 1))));
		const fromBeat = prior && !intervening && prior.location.key !== beat.location.key ? prior.beat : null;
		const point = position.status === 'resolved' ? position.point : undefined;
		const segment = fromBeat && prior?.point && point ? { from: prior.point, to: point, fromLocation: prior.location, toLocation: beat.location } : null;
		previous = { point, location: beat.location, beat }; return { beat, fromBeat, segment };
	});
}
export function travelAt(projected: readonly ProjectedTravel[], mode: TimelineMode, cursor: MapsAnchor): TravelSegment[] {
	const result: TravelSegment[] = [];
	for (const item of projected) { if (item.beat.unordered) continue; if (!beatAt(item.beat, mode, cursor).complete) break; if (item.segment) result.push(item.segment); }
	return result;
}
/** Only consecutive confirmed resolved beats connect. Unknown/ambiguous/outside beats break the sequence. */
export function travelSegments(history: CharacterHistory, mode: TimelineMode, cursor: MapsAnchor, context: SpatialContext): TravelSegment[] {
	return travelAt(projectTravel(history, location => projectLocation(location, context)), mode, cursor);
}
