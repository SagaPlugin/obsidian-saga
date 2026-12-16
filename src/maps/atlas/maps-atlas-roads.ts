import { atlasContinue, atlasMercator, atlasRounded, type AtlasPoint, type AtlasRoadProfile } from './maps-atlas-model';

/** The one place Saga asks anyone for a road. OpenFreeMap's tiles are pictures of roads, clipped at tile edges and generalized
 * by zoom, with no junctions or restrictions, so a course can't honestly be derived from them. This is FOSSGIS's public OSRM:
 * no key, worldwide, one request per second, attribution required, requests logged. Only coordinates are sent, and only because
 * the author asked. The answer is saved as ordinary route geometry, so nothing here runs again unless that route is edited. */
export const ROAD_ROUTER_ORIGIN = 'https://routing.openstreetmap.de';
export const ROAD_ROUTER_ABOUT = `${ROAD_ROUTER_ORIGIN}/about.html`;
export const ROAD_FIX_THE_MAP = 'https://www.openstreetmap.org/fixthemap';
const ROAD_DATA_COPYRIGHT = 'https://www.openstreetmap.org/copyright';
/** The credit FOSSGIS's terms ask for wherever a course it supplied is shown: OpenStreetMap's, in a form OSMF's attribution
 * guidelines accept, with "OpenStreetMap" linking to the copyright page that states the ODbL, and a link to report errors.
 * No CC-BY-SA credit: that covers FOSSGIS's map images, and Saga shows none. The map's version is no longer than the
 * credit it replaced, so the always-expanded credit bar keeps its footprint. */
export const ROAD_CREDIT = 'Road courses © OpenStreetMap, routed by FOSSGIS';
const link = (href: string, text: string) => `<a href="${href}" target="_blank" rel="noopener">${text}</a>`;
export const ROAD_CREDIT_HTML = `Road courses © ${link(ROAD_DATA_COPYRIGHT, 'OpenStreetMap')}, routed by ${link(ROAD_ROUTER_ABOUT, 'FOSSGIS')}. ${link(ROAD_FIX_THE_MAP, 'Fix the map')}`;
export const ROAD_PROFILE_LABELS: Record<AtlasRoadProfile, string> = { car: 'By car', bike: 'By bicycle', foot: 'On foot' };
const SERVICES: Record<AtlasRoadProfile, string> = { car: 'routed-car/route/v1/driving', bike: 'routed-bike/route/v1/bike', foot: 'routed-foot/route/v1/foot' };
/** The Atlas holds `ATLAS_MAX_TOTAL_ROUTE_POINTS` in all, so one long course mustn't take a large share of it. A short course
 * stays at full detail and a very long one thins to some tens of metres, which is finer than it is ever seen at. */
const ROAD_POINT_BUDGET = 600;
const SPACING_MS = 1000;
export type RoadFetch = (url: string) => Promise<{ status: number; json: unknown }>;

const wrappedLng = (lng: number) => ((lng + 180) % 360 + 360) % 360 - 180;
export function roadRequestUrl(waypoints: readonly AtlasPoint[], profile: AtlasRoadProfile): string {
	const places = waypoints.map(([lng, lat]) => `${wrappedLng(lng).toFixed(6)},${lat.toFixed(6)}`).join(';');
	return `${ROAD_ROUTER_ORIGIN}/${SERVICES[profile]}/${places}?overview=full&geometries=geojson`;
}
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const lngLat = (v: unknown): v is [number, number] => Array.isArray(v) && v.length === 2 && typeof v[0] === 'number' && typeof v[1] === 'number' && Math.abs(v[0]) <= 180 && Math.abs(v[1]) <= 90;
/** The reply is someone else's data: its shape is checked, not assumed, and it can only ever become line geometry. */
export function parseRoadReply(reply: unknown): { line: [number, number][]; stops: [number, number][] } {
	if (!record(reply)) throw new Error('The road router sent an unreadable answer.');
	if (reply.code === 'NoRoute' || reply.code === 'NoSegment') throw new Error('No road connects these waypoints for this way of travelling.');
	const route = Array.isArray(reply.routes) ? reply.routes[0] as unknown : undefined, geometry = record(route) ? route.geometry : undefined, line = record(geometry) ? geometry.coordinates : undefined;
	const stops = Array.isArray(reply.waypoints) ? reply.waypoints.map(stop => record(stop) ? stop.location : undefined) : undefined;
	if (reply.code !== 'Ok' || !Array.isArray(line) || line.length < 2 || !line.every(lngLat) || !stops?.every(lngLat)) throw new Error('The road router sent an unreadable answer.');
	return { line, stops };
}
/** Douglas–Peucker in the plane the map is drawn in, keeping both ends. */
function thinned(line: readonly AtlasPoint[], tolerance: number): AtlasPoint[] {
	if (line.length < 3) return [...line];
	const flat = line.map(atlasMercator), keep = new Set([0, line.length - 1]), pending: [number, number][] = [[0, line.length - 1]];
	while (pending.length) {
		const [a, b] = pending.pop()!, p = flat[a]!, q = flat[b]!, dx = q[0] - p[0], dy = q[1] - p[1], length = dx * dx + dy * dy || 1;
		let far = tolerance, at = -1;
		for (let i = a + 1; i < b; i++) {
			const r = flat[i]!, t = Math.max(0, Math.min(1, ((r[0] - p[0]) * dx + (r[1] - p[1]) * dy) / length)), gap = Math.hypot(r[0] - p[0] - t * dx, r[1] - p[1] - t * dy);
			if (gap > far) { far = gap; at = i; }
		}
		if (at >= 0) { keep.add(at); pending.push([a, at], [at, b]); }
	}
	return line.filter((_, i) => keep.has(i));
}
/** The saved course. Each author's waypoint stays an exact vertex, joined to the road by a short connector, so a route still begins
 * on its pin and still joins another route at a shared vertex. The line is thinned to what a route may hold, finest first. */
export function roadCourse(waypoints: readonly AtlasPoint[], line: readonly [number, number][], stops: readonly [number, number][]): AtlasPoint[] {
	if (stops.length !== waypoints.length) throw new Error('The road router sent an unreadable answer.');
	const nearest = (stop: readonly [number, number], from: number) => { let best = from, gap = Infinity; for (let i = from; i < line.length; i++) { const d = Math.hypot(line[i]![0] - stop[0], line[i]![1] - stop[1]); if (d < gap) { gap = d; best = i; } } return best; };
	const cuts: number[] = []; let from = 0;
	for (const stop of stops) { from = nearest(stop, from); cuts.push(from); }
	let last = waypoints[0]![0];
	const legs = waypoints.slice(1).map((_, i) => line.slice(cuts[i], cuts[i + 1]! + 1).map((p): AtlasPoint => { last = atlasContinue(last, p[0]); return atlasRounded([last, p[1]]); }));
	let tolerance = 1 / (40075016 / 2), course: AtlasPoint[] = [];   // About half a metre at the equator.
	for (let attempt = 0; attempt < 24; attempt++, tolerance *= 2) {
		course = [];
		const add = (p: AtlasPoint) => { const end = course.at(-1); if (!end || end[0] !== p[0] || end[1] !== p[1]) course.push(p); };
		waypoints.forEach((waypoint, i) => { add([...waypoint]); const leg = legs[i]; if (leg) for (const p of thinned(leg, tolerance)) add(p); });
		if (course.length <= ROAD_POINT_BUDGET) return course;
	}
	throw new Error('This road course is too long to save. Use fewer or closer waypoints.');
}
/** Requests start at most one a second across every tab, as the service asks. A reply slower than that can overlap the next
 * request, within the two connections its terms allow. */
let nextSlot = 0;
async function slot(now: () => number, wait: (ms: number) => Promise<void>): Promise<void> {
	const at = Math.max(now(), nextSlot); nextSlot = at + SPACING_MS;
	if (at > now()) await wait(at - now());
}
const pause = (ms: number) => new Promise<void>(resolve => { window.setTimeout(resolve, ms); });
/** Asks for a course through the waypoints. Refuses plainly when it can't: a failed request never becomes a straight line. */
export async function requestRoadCourse(waypoints: readonly AtlasPoint[], profile: AtlasRoadProfile, fetchRoad: RoadFetch, timing: { now: () => number; wait: (ms: number) => Promise<void> } = { now: () => Date.now(), wait: pause }): Promise<AtlasPoint[]> {
	await slot(timing.now, timing.wait);
	let reply: { status: number; json: unknown };
	try { reply = await fetchRoad(roadRequestUrl(waypoints, profile)); }
	catch { throw new Error('The road router could not be reached. Check your connection, or turn Follow roads off to draw this route by hand.'); }
	if (reply.status === 429) throw new Error('The road router is busy. Wait a moment and try again.');
	if (reply.status >= 500) throw new Error('The road router is unavailable right now. Try again later, or turn Follow roads off to draw this route by hand.');
	const { line, stops } = parseRoadReply(reply.json);
	return roadCourse(waypoints, line, stops);
}
