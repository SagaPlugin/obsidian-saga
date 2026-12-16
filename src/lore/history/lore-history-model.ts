import { canonicalId, parseUniqueJson } from '../../shared/validated-json';

export const HISTORY_PROPERTY = 'saga-lore-history-id';
export const HISTORY_EVENT_PROPERTY = 'saga-timeline-event-id';
export const HISTORY_RESERVED_KEYS = [HISTORY_PROPERTY, HISTORY_EVENT_PROPERTY, 'saga-lore-history-template'] as const;
export type HistoryOwner = { kind: 'project' | 'series'; id: string };
export type HistoryValueType = 'markdown' | 'text' | 'list' | 'tags' | 'number' | 'checkbox' | 'date' | 'datetime';
export type ItemValue = { presence: 'absent' } | { presence: 'present'; type: HistoryValueType; value: string | number | boolean | null | string[] };
export type HistoryAnchor = { kind: 'unanchored' }
	| { kind: 'event'; projectId: string; eventId: string; pathHint: string; side: 'before' | 'after' }
	| { kind: 'scene'; projectId: string; sceneId: string; pathHint: string; side: 'before' | 'after' }
	| { kind: 'chapter'; projectId: string; relativeFolderPath: string; side: 'before' | 'after' };
export type HistoryItem = { id: string; enabled: boolean } & (
	{ kind: 'section'; markerId: string; lastHeading: string; lastPlacement: { headingFrom: number; level: number } }
	| { kind: 'property'; canonicalKey: string; storedKey: string; valueType: Exclude<HistoryValueType, 'markdown'>; eligibilityKind: 'ordinary' | 'associated' | 'population' });
export interface HistoryCapture { id: string; purpose: 'initial' | 'deferred-setup'; sourcePath: string; exactFullMarkdown: string; sourceDigest: string; capturedAt: string; }
export interface HistoryValueCell { id: string; itemId: string; value: ItemValue; sourcePath: string; rawYaml?: string; sourceKey?: string; }
export interface HistoryState { id: string; kind: 'baseline' | 'transition' | 'checkpoint'; anchor: HistoryAnchor; values: Record<string, string>; recoveryCaptureId: string | null; operationId: string; authoredAt: string;
	/** Explicit classification at this state. Omitted by legacy materialization;
	 * listed fields still read the ordinary note, never an invented past value. */
	persistentItems?: string[];
}
export interface HistoryDocument {
	kind: 'saga-lore-history'; schemaVersion: 1; historyId: string; owner: HistoryOwner;
	loreLocator: { relativePath: string }; revision: number; lastOperationId: string; setup: 'unclassified' | 'classified';
	items: HistoryItem[]; recoveryCaptures: HistoryCapture[]; values: HistoryValueCell[]; states: HistoryState[];
	livePhase: { stateId: string; predecessorStateId: string | null };
	templateOrigin?: { sourcePathAtCreation: string; sourceDigest: string };
}

/** The editing state is independent of story order. Earlier Stage 4 captures
 * used a baseline live pointer; their last explicitly saved copy is current
 * until New state establishes an explicit transition pointer. No file migration. */
export function historyActiveState(document: HistoryDocument): HistoryState | null {
	const live = document.states.find(state => state.id === document.livePhase.stateId);
	if (live?.kind === 'transition') return live;
	for (let index = document.states.length - 1; index >= 0; index--) if (document.states[index]!.kind !== 'baseline') return document.states[index]!;
	return null;
}
type RecordValue = Record<string, unknown>;
export function historyRecord(value: unknown): asserts value is RecordValue {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('History requires an object.');
}
export function historyKeys(value: unknown, required: readonly string[], optional: readonly string[] = []): asserts value is RecordValue {
	historyRecord(value);
	if (required.some(key => !Object.prototype.hasOwnProperty.call(value, key)) || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key)))
		throw new Error('Missing or unsupported history fields.');
}
export const historyId = canonicalId;
export function newHistoryId(prefix: string): string { return `${prefix}-${crypto.randomUUID()}`; }
export function requireHistory(condition: unknown, message: string): asserts condition { if (!condition) throw new Error(message); }
export function historyPath(value: unknown, allowEmpty = false): value is string {
	return typeof value === 'string' && (allowEmpty && value === '' || !!value && !/[\\:]/u.test(value) && !Array.from(value).some(char => char.charCodeAt(0) < 32)
		&& value.split('/').every(part => !!part && part !== '.' && part !== '..'));
}
export function validateHistoryOwner(owner: unknown): asserts owner is HistoryOwner {
	historyKeys(owner, ['kind', 'id']);
	requireHistory((owner.kind === 'project' || owner.kind === 'series') && typeof owner.id === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(owner.id), 'Invalid history owner.');
}
export const sameHistoryOwner = (a: HistoryOwner, b: HistoryOwner): boolean => a.kind === b.kind && a.id === b.id;
export function historyTimestamp(value: unknown): boolean { return typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/u.test(value) && Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value; }
export const historyDigestValid = (value: unknown): value is string => typeof value === 'string' && /^sha256:[0-9a-f]{64}$/u.test(value);
export async function historyDigest(content: string): Promise<string> {
	const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(content));
	return `sha256:${Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('')}`;
}
/** JSON.parse alone loses duplicate keys. Validate the original JSON tokens too. */
export const parseHistoryJson = parseUniqueJson;
export function validateHistoryAnchor(anchor: unknown): asserts anchor is HistoryAnchor {
	historyRecord(anchor);
	if (anchor.kind === 'unanchored') { historyKeys(anchor, ['kind']); return; }
	requireHistory(['event', 'scene', 'chapter'].includes(String(anchor.kind)), 'Unknown history anchor.');
	historyKeys(anchor, anchor.kind === 'chapter' ? ['kind', 'projectId', 'relativeFolderPath', 'side']
		: ['kind', 'projectId', anchor.kind === 'event' ? 'eventId' : 'sceneId', 'pathHint', 'side']);
	requireHistory(typeof anchor.projectId === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(anchor.projectId) && (anchor.side === 'before' || anchor.side === 'after'), 'Invalid anchor project/side.');
	if (anchor.kind === 'chapter') requireHistory(historyPath(anchor.relativeFolderPath), 'Invalid Chapter locator.');
	else requireHistory(historyPath(anchor.pathHint) && String(anchor.pathHint).endsWith('.md')
		&& historyId(anchor[anchor.kind === 'event' ? 'eventId' : 'sceneId'], String(anchor.kind)), 'Invalid anchor identity/path.');
}
function validPropertyDate(value: string, type: 'date' | 'datetime'): boolean {
	if (type === 'datetime') return /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})?$/u.test(value) && Number.isFinite(Date.parse(value));
	if (!/^\d{4}-\d{2}-\d{2}$/u.test(value)) return false;
	const [year, month, day] = value.split('-').map(Number), date = new Date(Date.UTC(year!, month! - 1, day));
	return date.getUTCFullYear() === year && date.getUTCMonth() === month! - 1 && date.getUTCDate() === day;
}
export function validateItemValue(value: unknown, type: HistoryValueType): asserts value is ItemValue {
	historyRecord(value);
	if (value.presence === 'absent') { historyKeys(value, ['presence']); return; }
	historyKeys(value, ['presence', 'type', 'value']);
	requireHistory(value.presence === 'present' && value.type === type, 'Historical value type changed.');
	const v = value.value;
	const valid = v === null ? type !== 'markdown' : type === 'number' ? typeof v === 'number' && Number.isFinite(v)
		: type === 'checkbox' ? typeof v === 'boolean' : type === 'list' || type === 'tags' ? Array.isArray(v) && v.every(item => typeof item === 'string')
		: typeof v === 'string' && (type !== 'date' && type !== 'datetime' || validPropertyDate(v, type));
	requireHistory(valid, 'Unsupported historical value shape.');
}
const valueTypes = ['text', 'list', 'tags', 'number', 'checkbox', 'date', 'datetime'];
/** Same normalization as Lore fieldKey, kept dependency-free at the model boundary. */
export const historyFieldKey = (key: string): string => key.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
export function historicalPropertyKind(key: string, associatedKeys: ReadonlySet<string> = new Set()): 'ordinary' | 'associated' | 'population' | null {
	const normalized = historyFieldKey(key);
	if (!normalized || ['title', 'alias', 'aliases', 'image', 'images', 'cover', 'cssclasses', 'position', 'date', 'time', 'group order', 'scene', 'chapter', 'characters', 'location', 'category'].includes(normalized)) return null;
	if (normalized === 'saga-location-population') return 'population';
	if (normalized.startsWith('saga-')) {
		if (HISTORY_RESERVED_KEYS.includes(normalized as typeof HISTORY_RESERVED_KEYS[number]) || /^saga-(?:timeline|project|series|map|travel|plotline|thread|calendar)(?:-|$)/u.test(normalized)
			|| ['saga-books', 'saga-type', 'saga-pov', 'saga-characters', 'saga-locations', 'saga-summary', 'saga-lore', 'saga-lore-images', 'saga-lore-active-image', 'saga-location-kind', 'saga-location-parent',
				'saga-scene-id', 'saga-scene-type', 'saga-scene-goal', 'saga-scene-conflict', 'saga-scene-outcome', 'saga-scene-plotlines', 'saga-scene-threads', 'saga-scene-tension'].includes(normalized)) return null;
		return associatedKeys.has(normalized) ? 'associated' : null;
	}
	return 'ordinary';
}
export function validateHistoryDocument(value: unknown, owner?: HistoryOwner): asserts value is HistoryDocument {
	historyKeys(value, ['kind', 'schemaVersion', 'historyId', 'owner', 'loreLocator', 'revision', 'lastOperationId', 'setup', 'items', 'recoveryCaptures', 'values', 'states', 'livePhase'], ['templateOrigin']);
	requireHistory(value.kind === 'saga-lore-history' && value.schemaVersion === 1 && historyId(value.historyId, 'history') && Number.isSafeInteger(value.revision) && Number(value.revision) > 0 && historyId(value.lastOperationId, 'operation'), 'Invalid history identity/version/revision.');
	validateHistoryOwner(value.owner); requireHistory(!owner || sameHistoryOwner(owner, value.owner), 'Foreign history owner; explicit transfer required.');
	historyKeys(value.loreLocator, ['relativePath']); requireHistory(historyPath(value.loreLocator.relativePath) && value.loreLocator.relativePath.endsWith('.md'), 'Invalid Lore locator.');
	requireHistory(value.setup === 'classified' || value.setup === 'unclassified', 'Invalid history setup.');
	for (const key of ['items', 'recoveryCaptures', 'values', 'states']) requireHistory(Array.isArray(value[key]), `Invalid history ${key}.`);
	const ids = new Set<string>(), markers = new Set<string>(), keys = new Set<string>();
	const unique = (id: unknown, prefix: string): string => { requireHistory(historyId(id, prefix) && !ids.has(id), `Invalid/duplicate ${prefix} ID.`); ids.add(id); return id; };
	const items = new Map<string, HistoryItem>();
	for (const item of value.items as unknown[]) {
		historyRecord(item);
		historyKeys(item, item.kind === 'section' ? ['id', 'kind', 'markerId', 'enabled', 'lastHeading', 'lastPlacement'] : ['id', 'kind', 'canonicalKey', 'storedKey', 'valueType', 'eligibilityKind', 'enabled']);
		unique(item.id, 'item'); requireHistory(typeof item.enabled === 'boolean', 'Invalid item enablement.');
		if (item.kind === 'section') {
			requireHistory(historyId(item.markerId, 'section') && !markers.has(item.markerId) && typeof item.lastHeading === 'string', 'Invalid/duplicate section marker.'); markers.add(item.markerId);
			historyKeys(item.lastPlacement, ['headingFrom', 'level']); requireHistory(Number.isSafeInteger(item.lastPlacement.headingFrom) && Number(item.lastPlacement.headingFrom) >= 0 && Number.isInteger(item.lastPlacement.level) && Number(item.lastPlacement.level) >= 1 && Number(item.lastPlacement.level) <= 6, 'Invalid section placement.');
		} else {
			requireHistory(item.kind === 'property' && typeof item.storedKey === 'string' && item.canonicalKey === historyFieldKey(item.storedKey) && !keys.has(item.canonicalKey) && valueTypes.includes(String(item.valueType)), 'Invalid/duplicate property item.');
			const kind = historicalPropertyKind(item.storedKey, new Set(item.eligibilityKind === 'associated' ? [item.canonicalKey] : []));
			requireHistory(kind !== null && kind === item.eligibilityKind && (kind !== 'population' || item.valueType === 'number'), 'Structural/ineligible historical property.'); keys.add(item.canonicalKey);
		}
		items.set(String(item.id), item as unknown as HistoryItem);
	}
	const captures = new Set<string>();
	for (const capture of value.recoveryCaptures as unknown[]) {
		historyKeys(capture, ['id', 'purpose', 'sourcePath', 'exactFullMarkdown', 'sourceDigest', 'capturedAt']);
		captures.add(unique(capture.id, 'capture')); requireHistory(['initial', 'deferred-setup'].includes(String(capture.purpose)) && historyPath(capture.sourcePath) && typeof capture.exactFullMarkdown === 'string' && historyDigestValid(capture.sourceDigest) && historyTimestamp(capture.capturedAt), 'Invalid full recovery capture.');
	}
	const cells = new Map<string, HistoryValueCell>();
	for (const cell of value.values as unknown[]) {
		historyKeys(cell, ['id', 'itemId', 'value', 'sourcePath'], ['rawYaml', 'sourceKey']); unique(cell.id, 'value');
		const item = items.get(String(cell.itemId)); requireHistory(item && historyPath(cell.sourcePath) && (cell.rawYaml === undefined || typeof cell.rawYaml === 'string') && (cell.sourceKey === undefined || typeof cell.sourceKey === 'string'), 'Invalid value source/item.');
		requireHistory(item.kind === 'property' || cell.rawYaml === undefined && cell.sourceKey === undefined, 'Section cannot carry YAML metadata.');
		validateItemValue(cell.value, item.kind === 'section' ? 'markdown' : item.valueType); cells.set(String(cell.id), cell as unknown as HistoryValueCell);
	}
	const states = new Map<string, HistoryState>(), boundaries = new Set<string>(); let baselines = 0;
	for (const state of value.states as unknown[]) {
		historyKeys(state, ['id', 'kind', 'anchor', 'values', 'recoveryCaptureId', 'operationId', 'authoredAt'], ['persistentItems']); unique(state.id, 'state'); validateHistoryAnchor(state.anchor); historyRecord(state.values);
		if (state.persistentItems !== undefined) requireHistory(Array.isArray(state.persistentItems) && new Set(state.persistentItems).size === state.persistentItems.length && state.persistentItems.every(id => typeof id === 'string' && items.has(id)), 'Invalid state Persistent classification.');
		requireHistory(['baseline', 'transition', 'checkpoint'].includes(String(state.kind)) && historyId(state.operationId, 'operation') && historyTimestamp(state.authoredAt) && (state.recoveryCaptureId === null || typeof state.recoveryCaptureId === 'string' && captures.has(state.recoveryCaptureId)), 'Invalid state/capture reference.');
		const map = state.values;
		requireHistory(Object.keys(map).length === items.size && [...items.keys()].every(id => Object.prototype.hasOwnProperty.call(map, id) && cells.get(String(map[id]))?.itemId === id), 'Incomplete or cross-item state value map.');
		if (state.kind === 'baseline') { baselines++; requireHistory(state.anchor.kind === 'unanchored', 'Baseline must be unanchored.'); }
		else if (state.anchor.kind !== 'unanchored') {
			const a = state.anchor, key = a.kind === 'chapter' ? `${a.kind}:${a.projectId}:${a.relativeFolderPath}:${a.side}` : `${a.kind}:${a.projectId}:${a.kind === 'event' ? a.eventId : a.sceneId}:${a.side}`;
			requireHistory(!boundaries.has(key), 'Conflicting duplicate history boundary.'); boundaries.add(key);
		}
		requireHistory(value.setup !== 'unclassified' || state.recoveryCaptureId !== null, 'Unclassified states require complete recovery captures.');
		states.set(String(state.id), state as unknown as HistoryState);
	}
	requireHistory(baselines === 1 && [...states.values()].find(state => state.kind === 'baseline')?.recoveryCaptureId !== null, 'Exactly one recoverable baseline is required.');
	historyKeys(value.livePhase, ['stateId', 'predecessorStateId']);
	const live = states.get(String(value.livePhase.stateId)); requireHistory(live && live.kind !== 'checkpoint' && (value.livePhase.predecessorStateId === null || typeof value.livePhase.predecessorStateId === 'string' && states.has(value.livePhase.predecessorStateId) && value.livePhase.predecessorStateId !== live.id), 'Invalid live phase reference.');
	if (value.templateOrigin !== undefined) { historyKeys(value.templateOrigin, ['sourcePathAtCreation', 'sourceDigest']); requireHistory(historyPath(value.templateOrigin.sourcePathAtCreation) && historyDigestValid(value.templateOrigin.sourceDigest), 'Invalid template provenance.'); }
}
export function parseHistory(content: string, owner?: HistoryOwner): HistoryDocument { const value = parseHistoryJson(content); validateHistoryDocument(value, owner); return value; }
export function serializeHistory(document: HistoryDocument): string { validateHistoryDocument(document); return JSON.stringify(document, null, 2) + '\n'; }
