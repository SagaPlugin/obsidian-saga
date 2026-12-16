/** Authored references only. Automatic routes and animation positions are never saved. */
export const TIMELINE_TRAVEL_PROPERTY = 'saga-travel-routes';
export function travelPropertyValue(values: Record<string, unknown>): unknown {
	const matches = Object.keys(values).filter(key => key.toLowerCase() === TIMELINE_TRAVEL_PROPERTY);
	return matches.length > 1 ? { invalid: 'Competing travel property keys' } : values[matches[0] ?? TIMELINE_TRAVEL_PROPERTY];
}
export interface TravelEdgeRef { edgeId: string; from: string; to: string; hash: string; start?: number; end?: number; }
export type TravelProfile = 'shortest' | 'main-roads' | 'back-streets';
export const TRAVEL_PROFILES: readonly [TravelProfile, string][] = [['shortest', 'Shortest'], ['main-roads', 'Main roads'], ['back-streets', 'Back streets']];
export interface TravelCheckpoint { edgeId: string; hash: string; fraction: number; point: [number, number]; }
interface TravelIdentities {
	character: string; source: string; sourceLocation: string; destinationLocation: string;
	mapId: string; edges: TravelEdgeRef[];
}
export interface LandscapeTravelAssignment extends TravelIdentities {
	version: 1; character: string; source: string; sourceLocation: string; destinationLocation: string;
	mapId: string; edges: TravelEdgeRef[];
}
export interface SettlementTravelAssignment extends TravelIdentities {
	version: 2; graph: string; endpoints: string; profile: TravelProfile; checkpoints: TravelCheckpoint[];
}
export interface LandscapeCheckpointTravelAssignment extends TravelIdentities {
	version: 3; graph: string; endpoints: string; profile: TravelProfile; checkpoints: TravelCheckpoint[];
}
export interface ImageTravelAssignment extends Omit<TravelIdentities, 'edges'> {
	version: 4; kind: 'image-path'; owner: { kind: 'project' | 'series'; id: string };
	sourceAsset: { id: string; sha256: string; width: number; height: number };
	fromObject: string; toObject: string; projection: string; points: [number, number][];
}
export interface ImageCheckpointTravelAssignment extends Omit<LandscapeCheckpointTravelAssignment, 'version'> { version: 5; }
/** The Geographical Atlas's saved routes. Same shape; its stamps name places rather than a plane, and each reference proves its own stretch of road. */
export interface AtlasCheckpointTravelAssignment extends Omit<LandscapeCheckpointTravelAssignment, 'version'> { version: 6; }
export type CheckpointTravelAssignment = SettlementTravelAssignment | LandscapeCheckpointTravelAssignment | ImageCheckpointTravelAssignment | AtlasCheckpointTravelAssignment;
export type TravelAssignment = LandscapeTravelAssignment | CheckpointTravelAssignment | ImageTravelAssignment;
const record = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const id = (v: unknown): v is string => typeof v === 'string' && /^[a-zA-Z0-9_-]+$/u.test(v);
const link = (v: unknown): v is string => typeof v === 'string' && v.startsWith('[[') && v.endsWith(']]') && v.length > 4 && !/[\r\n|#]/u.test(v.slice(2, -2)) && !v.slice(2, -2).includes('[') && !v.slice(2, -2).includes(']');
const keys = (v: Record<string, unknown>, expected: string[]) => Object.keys(v).length === expected.length && expected.every(k => Object.prototype.hasOwnProperty.call(v, k));
const stamp = (v: unknown): v is string => typeof v === 'string' && /^[0-9a-f]{8}$/u.test(v);
const fraction = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 1;
/** Malformed authored data is retained and disclosed, never normalized or partially dropped. */
export function readTravelAssignments(value: unknown): { assignments: TravelAssignment[]; error: string } {
	if (value === undefined) return { assignments: [], error: '' };
	const invalid = () => ({ assignments: [], error: 'Needs review: invalid saga-travel-routes metadata. Open the Event note to repair its schema; authored data was preserved.' });
	if (!Array.isArray(value) || value.length > 256) return invalid();
	for (const row of value) {
		if (record(row) && row.version === 4) {
			if (!keys(row, ['version', 'kind', 'character', 'source', 'sourceLocation', 'destinationLocation', 'mapId', 'owner', 'sourceAsset', 'fromObject', 'toObject', 'projection', 'points'])
				|| row.kind !== 'image-path' || ![row.character, row.source, row.sourceLocation, row.destinationLocation].every(link) || !id(row.mapId)
				|| !record(row.owner) || !keys(row.owner, ['kind', 'id']) || !['project', 'series'].includes(String(row.owner.kind)) || typeof row.owner.id !== 'string' || !row.owner.id
				|| !record(row.sourceAsset) || !keys(row.sourceAsset, ['id', 'sha256', 'width', 'height']) || !id(row.sourceAsset.id) || typeof row.sourceAsset.sha256 !== 'string' || !/^[a-f0-9]{64}$/u.test(row.sourceAsset.sha256)
				|| !Number.isSafeInteger(row.sourceAsset.width) || Number(row.sourceAsset.width) < 1 || !Number.isSafeInteger(row.sourceAsset.height) || Number(row.sourceAsset.height) < 1
				|| !Number.isSafeInteger(Number(row.sourceAsset.width) * Number(row.sourceAsset.height) * 4) || !id(row.fromObject) || !id(row.toObject) || row.fromObject === row.toObject || !stamp(row.projection)
				|| !Array.isArray(row.points) || row.points.length < 2 || row.points.length > 2048 || !row.points.every((p: unknown) => Array.isArray(p) && p.length === 2 && p.every(fraction))) return invalid();
			const points = row.points as [number, number][];
			if (points.some((p, i) => i > 0 && p[0] === points[i - 1]![0] && p[1] === points[i - 1]![1])) return invalid();
			continue;
		}
		if (!record(row) || ![1, 2, 3, 5, 6].includes(row.version as number) || !keys(row, ['version', 'character', 'source', 'sourceLocation', 'destinationLocation', 'mapId', 'edges', ...(row.version !== 1 ? ['graph', 'endpoints', 'profile', 'checkpoints'] : [])])
			|| ![row.character, row.source, row.sourceLocation, row.destinationLocation].every(link) || !id(row.mapId)
			|| !Array.isArray(row.edges) || !row.edges.length || row.edges.length > 2048) return invalid();
		if (!row.edges.every((e: unknown) => record(e) && keys(e, ['edgeId', 'from', 'to', 'hash', ...(row.version !== 1 ? ['start', 'end'] : [])]) && id(e.edgeId) && id(e.from) && id(e.to)
			&& e.from !== e.to && stamp(e.hash) && (row.version === 1 || fraction(e.start) && fraction(e.end) && e.start !== e.end))) return invalid();
		if (row.version !== 1 && (!stamp(row.graph) || !stamp(row.endpoints) || !TRAVEL_PROFILES.some(([profile]) => profile === row.profile)
			|| !Array.isArray(row.checkpoints) || row.checkpoints.length > 16 || !row.checkpoints.every((p: unknown) => record(p) && keys(p, ['edgeId', 'hash', 'fraction', 'point'])
				&& id(p.edgeId) && stamp(p.hash) && fraction(p.fraction) && Array.isArray(p.point) && p.point.length === 2 && p.point.every(fraction)))) return invalid();
	}
	return { assignments: value as TravelAssignment[], error: '' };
}
export const travelLink = (path: string): string => `[[${path}]]`;
export function travelReference(value: string, source: string, resolve: (target: string, source: string) => string | null): string | null {
	return link(value) ? resolve(value.slice(2, -2), source) : null;
}
export const DEFAULT_TRAVEL_COLORS: readonly string[] = ['#55C3DC', '#EEAE4D', '#C981DB'];
export function travelCharacterColors(value: unknown, mapId: string): Record<string, string> {
	if (!record(value) || !record(value[mapId])) return {};
	return Object.fromEntries(Object.entries(value[mapId]).filter((entry): entry is [string, string] => !!entry[0] && typeof entry[1] === 'string' && /^#[0-9a-f]{6}$/iu.test(entry[1])));
}
export function travelSlotColor(slot: number, defaults: unknown): string {
	if (slot < 3) return travelColors(defaults)[slot]!;
	const hue = (slot * 137.508 + 24) % 360;
	return '#' + [0, 8, 4].map(n => { const k = (n + hue / 30) % 12; return Math.round(255 * (.55 - .62 * .45 * Math.max(-1, Math.min(k - 3, 9 - k, 1)))).toString(16).padStart(2, '0'); }).join('');
}
export function travelColors(value: unknown): string[] {
	const candidates: unknown[] = Array.isArray(value) ? value : [];
	return candidates.length === 3 && candidates.every((c): c is string => typeof c === 'string' && /^#[0-9a-f]{6}$/iu.test(c))
		&& new Set(candidates.map(c => c.toLowerCase())).size === 3 ? [...candidates] : [...DEFAULT_TRAVEL_COLORS];
}
/** Distinct displayed identities, never marker groups or segment count. */
export function travelAnimationKeys(displayed: ReadonlySet<string>, filtered: string, loop: boolean, reduced: boolean): Set<string> {
	return !loop || reduced || displayed.size > 3 && !filtered ? new Set() : new Set([...displayed].filter(key => !filtered || key === filtered).slice(0, 3));
}
