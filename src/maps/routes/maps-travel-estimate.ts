import type { MapDocument, MapPoint } from '../maps-model';
import type { SpatialPosition } from '../rendering/maps-projection';
import type { JourneyPath, JourneyRouteReader } from '../timeline/maps-timeline-journeys';
import type { CheckpointRouteReader } from './maps-checkpoint-travel';
import { isImageMap, type MapRecord } from '../image/maps-image-model';
import { imagePathLength } from '../image/maps-image-calibration';
import { atlasFromPlane, isAtlasJourneyMap, type AtlasJourneyMap } from '../atlas/maps-atlas-journeys';
import { atlasLengthKm } from '../atlas/maps-atlas-model';
import { distanceProvider, worldAtlas } from '../landscape/maps-v2-recipe';
import { worldDistanceKm } from '../landscape/maps-world-projection';
import { TRAVEL_PROFILES, type TravelProfile } from '../../timeline/timeline-travel';

/**
 * Travel estimates between two chosen ends, without Events. Pure: it asks a map's own route reader and measures,
 * and never saves, assigns or requests anything. A planned course is never a journey's assignment.
 */
/** A Location exactly as a journey would see it, or any point. Points are in the map's plane. */
export type PlannedEnd = { kind: 'location'; objectId: string; name: string; point: MapPoint }
	/** `reachMetres`: how far from the click a route may be, where the map's own snap limit ignores zoom (the Atlas). */
	| { kind: 'point'; point: MapPoint; reachMetres?: number };
export interface TravelOption {
	id: TravelProfile | 'straight';
	label: string;
	/** The course in the map's plane, for the preview. */
	points: MapPoint[];
	/** Null where the map can't measure it, such as an uncalibrated image map: never a zero instead. */
	km: number | null;
	straight: boolean;
}
export interface TravelPlan {
	/** Distinct valid routes in profile order, then Straight line where a distance can be measured. */
	options: TravelOption[];
	/** Why there are no routes, where there is a reason. */
	reason: string;
}
type PlannerReader = Pick<JourneyRouteReader, 'automatic'> & { readonly checkpoint: CheckpointRouteReader<MapRecord | AtlasJourneyMap> | null; readonly settlementError?: string };

export const samePlannedEnd = (a: PlannedEnd, b: PlannedEnd): boolean =>
	a.kind === 'location' && b.kind === 'location' ? a.objectId === b.objectId : a.point[0] === b.point[0] && a.point[1] === b.point[1];

/** A Location gets the position a journey has on this map, so its rules and distance apply. Any other end is a planned point,
 * which only `core` routes; without a route reader it is measured in a straight line only. */
export function plannedPosition(end: PlannedEnd, core: CheckpointRouteReader<MapRecord | AtlasJourneyMap> | null, atlas: boolean): SpatialPosition {
	if (end.kind === 'location') return atlas ? { status: 'resolved', point: [...end.point], objectId: end.objectId, reason: 'Placed on the atlas.' }
		: { status: 'resolved', point: [...end.point], objectId: end.objectId, area: false, reason: 'Direct Location placement.' };
	return core?.plannedPoint(end.point, end.reachMetres) ?? { status: 'resolved', point: [...end.point], reason: 'Planned point.' };
}

/** A straight line as each map measures one: great-circle on the Atlas and a World atlas, by the scale on an image map, planar otherwise. */
export function straightKm(document: MapRecord | AtlasJourneyMap, a: MapPoint, b: MapPoint, imageReady: boolean): number | null {
	if (isAtlasJourneyMap(document)) return atlasLengthKm([atlasFromPlane(document.frame, a), atlasFromPlane(document.frame, b)]);
	if (isImageMap(document)) return imagePathLength(document, [a, b], imageReady);
	const map: MapDocument = document, extent = map.generator.v2?.recipe.extent;
	if (!extent) return null;
	return worldAtlas(map) ? worldDistanceKm(extent, a, b) : distanceProvider({ type: 'planar', ...extent }).distance(a, b);
}

/** As Journey details word them: streets are a settlement's, roads everywhere else. */
const label = (profile: TravelProfile, settlement: boolean): string => profile === 'back-streets' && !settlement ? 'Back roads' : TRAVEL_PROFILES.find(([id]) => id === profile)?.[1] ?? profile;

/**
 * The choices a journey has between these ends: two Locations take Shortest from the journey's own automatic route, so the
 * distance agrees, and the other profiles from the suggestions, without a course identical to it. Any free end takes every
 * option from the suggestions. Straight line comes last. A search that fails leaves Straight line and its reason: a route
 * is never invented.
 */
export function planTravel(reader: PlannerReader | null, document: MapRecord | AtlasJourneyMap, from: PlannedEnd, to: PlannedEnd, imageReady = true): TravelPlan {
	let core: CheckpointRouteReader<MapRecord | AtlasJourneyMap> | null = null, reason = '';
	try { core = reader?.checkpoint ?? null; } catch (error) { reason = error instanceof Error ? error.message : 'Route search is unavailable.'; }
	const atlas = isAtlasJourneyMap(document), a = plannedPosition(from, core, atlas), b = plannedPosition(to, core, atlas), options: TravelOption[] = [];
	const settlement = !atlas && document.scale === 'city';
	const option = (id: TravelProfile, path: JourneyPath): TravelOption => ({ id, label: label(id, settlement), points: path.points, km: path.lengthKm ?? null, straight: false });
	try {
		if (reader && from.kind === 'location' && to.kind === 'location') {
			const automatic = reader.automatic(a, b), shortest = automatic.status === 'routed' ? automatic : null;
			if (shortest) options.push(option('shortest', shortest)); else reason = automatic.reason;
			for (const path of core?.suggestions(a, b) ?? []) {
				if (shortest && (path.profile === 'shortest' || Math.abs((path.lengthKm ?? -1) - (shortest.lengthKm ?? -2)) < 1e-9)) continue;
				options.push(option(path.profile, path));
			}
		} else if (core) {
			for (const path of core.suggestions(a, b)) options.push(option(path.profile, path));
			if (!options.length) reason = 'No accepted road or path reaches both ends within its access limit.';
		} else if (!reason) reason = reader?.settlementError || 'This map has no road network to search.';
	} catch (error) { options.length = 0; reason = error instanceof Error ? error.message : 'Route search is unavailable.'; }
	const km = straightKm(document, from.point, to.point, imageReady);
	if (km !== null || isImageMap(document)) options.push({ id: 'straight', label: 'Straight line', points: [[...from.point], [...to.point]], km, straight: true });
	return { options, reason: options.some(item => !item.straight) ? '' : reason };
}
