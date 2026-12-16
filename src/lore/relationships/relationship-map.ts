import { canonicalId, parseUniqueJson } from '../../shared/validated-json';
import { GRAPH_LIMITS } from './relationship-graph';
import { newRelationshipId, normalizeRelationshipLabel, relationshipPathKey, requireRelationships, sameRelationshipOwner, type RelationshipClaim, type RelationshipOwner } from './relationship-model';

/**
 * A named relationship map (docs/lore-relationships.md): a saved presentation of the owner's relationships, never a
 * second collection. Each map is its own document in `Relationships/maps/<mapId>.json`, so arranging cards never
 * rewrites the relationship facts. Its membership is an explicit list of notes; relationships among them appear by
 * themselves, filtered by the map's filter and minus the relationships hidden in it. Each note keeps one position per
 * presentation mode, saved when a move ends. A hidden relationship that no longer exists may be dropped on the next
 * save; a note that is not found stays in the map, marked, until the author reconnects or removes it.
 */
export type RelationshipMapMode = 'network' | 'family' | 'hierarchy';
export const RELATIONSHIP_MAP_MODES: readonly RelationshipMapMode[] = ['network', 'family', 'hierarchy'];
export interface RelationshipMapPoint { x: number; y: number }
export interface RelationshipMapNote { path: string; needsRepair?: true; positions?: Partial<Record<RelationshipMapMode, RelationshipMapPoint>> }
export interface RelationshipMapFilter { types: string[] | null; loreTypes: string[] | null; scopes: string[] | null; books: string[] | null }
export interface RelationshipMap {
	kind: 'saga-lore-relationship-map'; version: 1; owner: RelationshipOwner; collectionId: string; mapId: string; revision: number;
	name: string; mode: RelationshipMapMode; notes: RelationshipMapNote[]; filter: RelationshipMapFilter; hiddenRelationships: string[];
}
export const MAPS_FOLDER = 'maps';
export function mapFileName(mapId: string) { return mapId + '.json'; }
export function isMapFileName(name: string) { return /^relationship-map-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.json$/u.test(name); }

function fields(value: unknown, required: string[], optional: string[] = []): asserts value is Record<string, unknown> {
	requireRelationships(value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.prototype.hasOwnProperty.call(value, key))
		&& Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'Unexpected or missing relationship map fields.');
}
function safePath(value: unknown): value is string {
	return typeof value === 'string' && /\.md$/iu.test(value) && !/[\\:*?"<>|]/u.test(value) && [...value].every(c => c.charCodeAt(0) >= 32)
		&& value.split('/').every(part => !!part && part !== '.' && part !== '..' && part === part.trim() && !part.endsWith('.'));
}
const point = (value: unknown): value is RelationshipMapPoint => {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
	const record = value as Record<string, unknown>;
	return Object.keys(record).length === 2 && [record.x, record.y].every(n => typeof n === 'number' && Number.isFinite(n) && Math.abs(n) <= 1e6);
};
const strings = (value: unknown) => value === null || Array.isArray(value) && value.every(item => typeof item === 'string' && !!item) && new Set(value).size === value.length;
export function mapName(name: string) { return normalizeRelationshipLabel(name); }

export function validateMap(value: unknown, claim?: Pick<RelationshipClaim, 'owner' | 'collectionId'>): asserts value is RelationshipMap {
	fields(value, ['kind', 'version', 'owner', 'collectionId', 'mapId', 'revision', 'name', 'mode', 'notes', 'filter', 'hiddenRelationships']);
	requireRelationships(value.kind === 'saga-lore-relationship-map' && value.version === 1, 'Unsupported relationship map format or version.');
	fields(value.owner, ['id', 'kind']);
	const owner = value.owner;
	requireRelationships((owner.kind === 'project' || owner.kind === 'series') && typeof owner.id === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(owner.id), 'Invalid relationship map owner.');
	requireRelationships(canonicalId(value.collectionId, 'collection') && canonicalId(value.mapId, 'relationship-map') && Number.isSafeInteger(value.revision) && Number(value.revision) > 0
		&& (!claim || sameRelationshipOwner(value.owner as unknown as RelationshipOwner, claim.owner) && value.collectionId === claim.collectionId), 'Invalid or foreign relationship map.');
	requireRelationships(typeof value.name === 'string' && !!value.name && value.name.length <= 100 && mapName(value.name) === value.name, 'Invalid relationship map name.');
	requireRelationships(RELATIONSHIP_MAP_MODES.includes(value.mode as RelationshipMapMode), 'Invalid relationship map mode.');
	requireRelationships(Array.isArray(value.notes) && value.notes.length <= GRAPH_LIMITS.nodes, `A relationship map holds at most ${GRAPH_LIMITS.nodes} notes.`);
	const keys = new Set<string>();
	for (const note of value.notes as unknown[]) {
		fields(note, ['path'], ['needsRepair', 'positions']);
		requireRelationships(safePath(note.path) && (note.needsRepair === undefined || note.needsRepair === true), 'Invalid relationship map note.');
		requireRelationships(!keys.has(relationshipPathKey(note.path)), 'A note appears twice in a relationship map: ' + note.path);
		keys.add(relationshipPathKey(note.path));
		if (note.positions !== undefined) {
			fields(note.positions, [], [...RELATIONSHIP_MAP_MODES]);
			requireRelationships(Object.values(note.positions).every(point), 'Invalid relationship map position.');
		}
	}
	fields(value.filter, ['types', 'loreTypes', 'scopes', 'books']);
	requireRelationships(['types', 'loreTypes', 'scopes', 'books'].every(key => strings((value.filter as Record<string, unknown>)[key])), 'Invalid relationship map filter.');
	requireRelationships(Array.isArray(value.hiddenRelationships) && value.hiddenRelationships.every(id => canonicalId(id, 'relationship'))
		&& new Set(value.hiddenRelationships).size === value.hiddenRelationships.length, 'Invalid hidden relationships in a map.');
}
export function parseMap(bytes: string, claim?: Pick<RelationshipClaim, 'owner' | 'collectionId'>): RelationshipMap {
	const value = parseUniqueJson(bytes); validateMap(value, claim); return value;
}
/** Canonical bytes with a fixed field order; positions are rounded to whole units. */
export function mapBytes(map: RelationshipMap): string {
	validateMap(map);
	const canonical: RelationshipMap = {
		kind: map.kind, version: map.version, owner: { kind: map.owner.kind, id: map.owner.id }, collectionId: map.collectionId, mapId: map.mapId, revision: map.revision,
		name: map.name, mode: map.mode,
		notes: map.notes.map(note => ({ path: note.path, ...note.needsRepair ? { needsRepair: true as const } : {},
			...note.positions && Object.keys(note.positions).length ? { positions: Object.fromEntries(RELATIONSHIP_MAP_MODES.filter(mode => note.positions![mode])
				.map(mode => [mode, { x: Math.round(note.positions![mode]!.x), y: Math.round(note.positions![mode]!.y) }])) } : {} })),
		filter: { types: map.filter.types, loreTypes: map.filter.loreTypes, scopes: map.filter.scopes, books: map.filter.books },
		hiddenRelationships: [...map.hiddenRelationships],
	};
	return JSON.stringify(canonical, null, 2) + '\n';
}
export function newMap(owner: RelationshipOwner, collectionId: string, name: string, notes: RelationshipMapNote[], filter: RelationshipMapFilter, mode: RelationshipMapMode = 'network'): RelationshipMap {
	const map: RelationshipMap = { kind: 'saga-lore-relationship-map', version: 1, owner, collectionId, mapId: newRelationshipId('relationship-map'), revision: 1,
		name: mapName(name), mode, notes, filter, hiddenRelationships: [] };
	requireRelationships(map.name, 'Enter a map name.');
	validateMap(map); return map;
}
