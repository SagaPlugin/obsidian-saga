import { canonicalId, parseUniqueJson } from '../../shared/validated-json';
import { anchorKey, validateKnowledgeAnchor, type KnowledgeEvent, type KnowledgeScene } from '../../planning/knowledge/knowledge-model';

/**
 * The Lore relationship collection (docs/lore-relationships.md): one strictly validated, versioned document per
 * project or Series owner holding the relationship type catalogue and the relationships under one revision. Lore
 * identity is the note's vault path; relationship and type identities are Saga-assigned UUIDs, never reused. Nothing
 * here touches the vault: storage (`relationship-storage.ts`) reads and writes the document.
 */
export interface RelationshipOwner { kind: 'project' | 'series'; id: string }
export interface RelationshipClaim { owner: RelationshipOwner; folder: string; collectionId: string }
export type RelationshipDirectionality = 'directional' | 'mutual';
export type RelationshipRole = 'general' | 'parentage' | 'partnership' | 'hierarchy';
export interface RelationshipType {
	id: string; label: string; directionality: RelationshipDirectionality; role: RelationshipRole;
	/** Directional types only: the label read from the target's side. */
	reverseLabel?: string;
	/** `#rrggbb`, as the native colour picker gives it. */
	color?: string;
}
/** A Lore note by path. `needsRepair` marks a reference that rename maintenance could not follow. */
export interface RelationshipEndpoint { path: string; needsRepair?: true }
/** A change's anchor: Knowledge's stored Event or Scene shape. IDs only, so nothing needs rename maintenance. */
export type RelationshipAnchor = KnowledgeEvent | KnowledgeScene;
/** One recorded change: the end of one period and the start of the next. */
export interface RelationshipChange {
	id: string; anchor: RelationshipAnchor;
	/** Plain text, normalized like a label; not maintained and creates nothing. */
	note?: string;
}
/** A period before Latest, ending at `until`. `reversed` reads it against the record's source and target (directional types
 * only); `ended` marks the gap between an Ended change and a resumption. Exactly one of `typeId` and `ended`. */
export interface RelationshipPeriod { typeId?: string; reversed?: true; ended?: true; until: RelationshipChange }
/** Present only when changes are recorded (docs/lore-relationships.md#relationship-history). */
export interface RelationshipHistory {
	/** The first period starts at this change; omitted when it starts at Initial. */
	start?: RelationshipChange;
	/** The periods before Latest, oldest first. */
	earlier?: RelationshipPeriod[];
	/** Latest is Ended at this change: a former relationship. */
	ended?: RelationshipChange;
}
export interface LoreRelationship {
	id: string;
	/** The Latest period's type. */
	typeId: string;
	/** For a directional type, the side its label reads from (the parent, the superior); unordered for a mutual type.
	 * This is the Latest reading; earlier periods read against it. */
	source: RelationshipEndpoint; target: RelationshipEndpoint;
	/** Plain text; wikilinks typed here are not maintained and create nothing. */
	description?: string;
	history?: RelationshipHistory;
}
/** Version 2 only when some relationship has history: writers emit the lowest version that holds the content. */
export interface RelationshipCollection {
	kind: 'saga-lore-relationships'; version: 1 | 2; owner: RelationshipOwner; collectionId: string; revision: number;
	types: RelationshipType[]; relationships: LoreRelationship[];
}

/** A role fixes directionality where it implies an orientation (docs/lore-relationships.md). */
export const RELATIONSHIP_ROLES: Readonly<Record<RelationshipRole, { label: string; directionality: RelationshipDirectionality | null; orientation: string }>> = {
	general: { label: 'General', directionality: null, orientation: '' },
	parentage: { label: 'Parentage', directionality: 'directional', orientation: 'The source is the parent; the target is the child.' },
	partnership: { label: 'Partnership', directionality: 'mutual', orientation: '' },
	hierarchy: { label: 'Hierarchy', directionality: 'directional', orientation: 'The source is the superior; the target is the subordinate.' },
};
const ROLES = Object.keys(RELATIONSHIP_ROLES) as RelationshipRole[];

export function requireRelationships(condition: unknown, reason: string): asserts condition {
	if (!condition) throw new Error(reason);
}
export function newRelationshipId(kind: 'collection' | 'relationship-type' | 'relationship' | 'relationship-map' | 'relationship-change'): string { return kind + '-' + crypto.randomUUID(); }
export function sameRelationshipOwner(a: RelationshipOwner, b: RelationshipOwner): boolean { return a.kind === b.kind && a.id === b.id; }
/** A label as stored: NFKC, trimmed, inner whitespace collapsed. */
export function normalizeRelationshipLabel(label: string): string { return label.normalize('NFKC').trim().replace(/\s+/gu, ' '); }
export function relationshipLabelKey(label: string): string { return normalizeRelationshipLabel(label).toLocaleLowerCase(); }
export function relationshipPathKey(path: string): string { return path.toLowerCase(); }
/** A change note as stored: normalized like a label. */
export function normalizeRelationshipNote(note: string): string { return normalizeRelationshipLabel(note); }
/** The lowest format version that can hold the relationships. */
export function minimalVersion(relationships: readonly Pick<LoreRelationship, 'history'>[]): 1 | 2 { return relationships.some(r => r.history) ? 2 : 1; }
/** The collection with its version set to the lowest that holds it. In-memory edits that add or remove history use this. */
export function withMinimalVersion(collection: RelationshipCollection): RelationshipCollection {
	const version = minimalVersion(collection.relationships);
	return collection.version === version ? collection : { ...collection, version };
}
/** A former relationship: its Latest period is Ended. */
export function isFormerRelationship(relationship: Pick<LoreRelationship, 'history'>): boolean { return !!relationship.history?.ended; }

function fields(value: unknown, required: string[], optional: string[] = []): asserts value is Record<string, unknown> {
	requireRelationships(value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.prototype.hasOwnProperty.call(value, key))
		&& Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'Unexpected or missing Lore relationship fields.');
}
function ownerId(value: unknown): value is string { return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(value); }
function validateOwner(value: unknown): asserts value is RelationshipOwner {
	fields(value, ['id', 'kind']); requireRelationships(ownerId(value.id) && (value.kind === 'project' || value.kind === 'series'), 'Invalid Lore relationship owner.');
}
function safePath(value: unknown): value is string {
	return typeof value === 'string' && !/[\\:*?"<>|]/u.test(value) && [...value].every(c => c.charCodeAt(0) >= 32)
		&& value.split('/').every(part => !!part && part !== '.' && part !== '..' && part === part.trim() && !part.endsWith('.'));
}
function label(value: unknown): value is string {
	// `←` starts the presented label of a directional type without a reverse label, so no stored label may.
	return typeof value === 'string' && !!value && value.length <= 100 && normalizeRelationshipLabel(value) === value && !value.startsWith('←');
}

export function relationshipClaims(value: unknown): RelationshipClaim[] {
	if (value === undefined) return [];
	requireRelationships(Array.isArray(value), 'Relationships locators need repair.');
	const owners = new Set<string>(), folders = new Set<string>(), ids = new Set<string>();
	const unique = (seen: Set<string>, key: string, what: string) => { requireRelationships(!seen.has(key), 'Duplicate ' + what + ': ' + key); seen.add(key); };
	for (const claim of value as unknown[]) {
		fields(claim, ['owner', 'folder', 'collectionId']); validateOwner(claim.owner);
		requireRelationships(safePath(claim.folder) && canonicalId(claim.collectionId, 'collection'), 'Invalid Relationships locator.');
		unique(owners, claim.owner.kind + ':' + claim.owner.id, 'Relationships owner');
		unique(folders, claim.folder.toLowerCase(), 'Relationships folder'); unique(ids, claim.collectionId, 'Relationships collection');
	}
	return value as RelationshipClaim[];
}

function validateType(value: unknown): asserts value is RelationshipType {
	fields(value, ['id', 'label', 'directionality', 'role'], ['reverseLabel', 'color']);
	requireRelationships(canonicalId(value.id, 'relationship-type'), 'Invalid relationship type identity.');
	requireRelationships(label(value.label), 'Invalid relationship type label.');
	requireRelationships(value.directionality === 'directional' || value.directionality === 'mutual', 'Invalid relationship directionality.');
	requireRelationships(ROLES.includes(value.role as RelationshipRole), 'Invalid relationship structural role.');
	const fixed = RELATIONSHIP_ROLES[value.role as RelationshipRole].directionality;
	requireRelationships(!fixed || fixed === value.directionality, `“${String(value.label)}” has the ${RELATIONSHIP_ROLES[value.role as RelationshipRole].label} role, which is ${fixed ?? ''}.`);
	requireRelationships(value.reverseLabel === undefined || value.directionality === 'directional' && label(value.reverseLabel),
		'A reverse label belongs only to a directional relationship type.');
	requireRelationships(value.color === undefined || typeof value.color === 'string' && /^#[0-9a-f]{6}$/iu.test(value.color), 'Invalid relationship type colour.');
}
function validateEndpoint(value: unknown): asserts value is RelationshipEndpoint {
	fields(value, ['path'], ['needsRepair']);
	requireRelationships(safePath(value.path) && /\.md$/iu.test(value.path) && (value.needsRepair === undefined || value.needsRepair === true), 'Invalid Lore relationship endpoint.');
}
function validateChange(value: unknown, ids: Set<string>, anchors: Set<string>): asserts value is RelationshipChange {
	fields(value, ['id', 'anchor'], ['note']);
	requireRelationships(canonicalId(value.id, 'relationship-change') && !ids.has(value.id), 'Invalid or duplicate relationship change ID.');
	ids.add(value.id);
	try { validateKnowledgeAnchor(value.anchor); } catch { throw new Error('Invalid relationship change anchor.'); }
	const anchor = value.anchor;
	requireRelationships(anchor.kind === 'event' || anchor.kind === 'scene', 'A relationship change is anchored to an Event or a Scene.');
	const key = anchorKey(anchor);
	requireRelationships(!anchors.has(key), 'Two changes of one relationship share an anchor.');
	anchors.add(key);
	requireRelationships(value.note === undefined || typeof value.note === 'string' && !!value.note && normalizeRelationshipNote(value.note) === value.note,
		'Invalid relationship change note.');
}
/** Periods compare by type and orientation; a mutual type has no orientation. */
export function periodKey(period: Pick<RelationshipPeriod, 'typeId' | 'reversed' | 'ended'>): string {
	return period.ended ? 'ended' : `${period.typeId}${period.reversed ? ':reversed' : ''}`;
}
function validateHistory(value: unknown, latestTypeId: unknown, types: ReadonlyMap<string, RelationshipType>, ids: Set<string>): asserts value is RelationshipHistory {
	fields(value, [], ['start', 'earlier', 'ended']);
	requireRelationships(Object.keys(value).length > 0, 'An empty relationship history.');
	const anchors = new Set<string>();
	if (value.start !== undefined) validateChange(value.start, ids, anchors);
	const keys: string[] = [];
	if (value.earlier !== undefined) {
		requireRelationships(Array.isArray(value.earlier) && value.earlier.length > 0, 'An empty list of earlier relationship periods.');
		for (const period of value.earlier as unknown[]) {
			fields(period, ['until'], ['typeId', 'reversed', 'ended']);
			requireRelationships((period.typeId === undefined) !== (period.ended === undefined), 'A relationship period has a type or is Ended.');
			if (period.ended !== undefined) requireRelationships(period.ended === true && period.reversed === undefined, 'Invalid Ended relationship period.');
			else {
				const type = types.get(period.typeId as string);
				requireRelationships(type, 'A relationship period refers to a missing type.');
				requireRelationships(period.reversed === undefined || period.reversed === true && type.directionality === 'directional', 'Only a directional period can be reversed.');
			}
			validateChange(period.until, ids, anchors);
			keys.push(periodKey(period));
		}
	}
	keys.push(periodKey({ typeId: latestTypeId as string }));
	if (value.ended !== undefined) { validateChange(value.ended, ids, anchors); keys.push('ended'); }
	requireRelationships(keys[0] !== 'ended', 'A relationship cannot begin as Ended.');
	requireRelationships(keys.every((key, i) => !i || key !== keys[i - 1]), 'Two consecutive relationship periods are identical.');
}

/** The identity two records share when they are the same relationship: type and endpoints, unordered for a mutual type. */
export function relationshipKey(relationship: Pick<LoreRelationship, 'typeId' | 'source' | 'target'>, type: Pick<RelationshipType, 'directionality'>): string {
	const ends = [relationshipPathKey(relationship.source.path), relationshipPathKey(relationship.target.path)];
	if (type.directionality === 'mutual') ends.sort();
	return JSON.stringify([relationship.typeId, ...ends]);
}

export function validateCollection(value: unknown, claim?: Pick<RelationshipClaim, 'owner' | 'collectionId'>): asserts value is RelationshipCollection {
	fields(value, ['kind', 'version', 'owner', 'collectionId', 'revision', 'types', 'relationships']); validateOwner(value.owner);
	requireRelationships(value.kind === 'saga-lore-relationships' && (value.version === 1 || value.version === 2), 'Unsupported Lore relationship collection format or version.');
	requireRelationships(canonicalId(value.collectionId, 'collection') && (!claim || sameRelationshipOwner(value.owner, claim.owner) && value.collectionId === claim.collectionId)
		&& Number.isSafeInteger(value.revision) && Number(value.revision) > 0 && Array.isArray(value.types) && Array.isArray(value.relationships),
		'Invalid or foreign Lore relationship collection.');
	const types = new Map<string, RelationshipType>(), labels = new Set<string>();
	for (const type of value.types as unknown[]) {
		validateType(type);
		requireRelationships(!types.has(type.id), 'Duplicate relationship type ID: ' + type.id);
		types.set(type.id, type);
		for (const presented of [type.label, type.reverseLabel]) if (presented !== undefined) {
			const key = relationshipLabelKey(presented);
			requireRelationships(!labels.has(key), `The relationship label “${presented}” is used twice. Each label and reverse label names one type.`);
			labels.add(key);
		}
	}
	const ids = new Set<string>(), keys = new Set<string>(), changeIds = new Set<string>();
	for (const relationship of value.relationships as unknown[]) {
		fields(relationship, ['id', 'typeId', 'source', 'target'], ['description', 'history']);
		requireRelationships(canonicalId(relationship.id, 'relationship') && !ids.has(relationship.id), 'Invalid or duplicate relationship ID.');
		ids.add(relationship.id);
		const type = types.get(relationship.typeId as string);
		requireRelationships(type, 'A relationship refers to a missing type: ' + String(relationship.id));
		validateEndpoint(relationship.source); validateEndpoint(relationship.target);
		requireRelationships(relationshipPathKey(relationship.source.path) !== relationshipPathKey(relationship.target.path), 'A Lore note cannot have a relationship with itself: ' + relationship.source.path);
		requireRelationships(relationship.description === undefined || typeof relationship.description === 'string' && !!relationship.description.trim(), 'Invalid relationship description.');
		if (relationship.history !== undefined) {
			requireRelationships(value.version === 2, 'Relationship history requires collection version 2.');
			validateHistory(relationship.history, relationship.typeId, types, changeIds);
			// The duplicate rule applies to Latest: a former relationship does not block a current one.
			if (relationship.history.ended) continue;
		}
		const key = relationshipKey(relationship as unknown as LoreRelationship, type);
		requireRelationships(!keys.has(key), `Duplicate relationship: ${relationship.source.path} ${type.label} ${relationship.target.path}.`);
		keys.add(key);
	}
}
export function parseCollection(bytes: string, claim?: Pick<RelationshipClaim, 'owner' | 'collectionId'>): RelationshipCollection {
	const value = parseUniqueJson(bytes);
	validateCollection(value, claim);
	requireRelationships(value.version === minimalVersion(value.relationships), 'A version 2 Lore relationship collection without history.');
	return value;
}
/** Canonical bytes with a fixed field order. Every writer validates through this. */
export function collectionBytes(value: RelationshipCollection): string {
	validateCollection(value);
	const endpoint = (end: RelationshipEndpoint): RelationshipEndpoint => ({ path: end.path, ...end.needsRepair ? { needsRepair: true as const } : {} });
	const change = (entry: RelationshipChange): RelationshipChange => ({ id: entry.id,
		anchor: entry.anchor.kind === 'event' ? { kind: 'event', projectId: entry.anchor.projectId, eventId: entry.anchor.eventId } : { kind: 'scene', projectId: entry.anchor.projectId, sceneId: entry.anchor.sceneId },
		...entry.note !== undefined ? { note: entry.note } : {} });
	const history = (entry: RelationshipHistory): RelationshipHistory => ({
		...entry.start ? { start: change(entry.start) } : {},
		...entry.earlier ? { earlier: entry.earlier.map(period => ({ ...period.typeId !== undefined ? { typeId: period.typeId } : {},
			...period.reversed ? { reversed: true as const } : {}, ...period.ended ? { ended: true as const } : {}, until: change(period.until) })) } : {},
		...entry.ended ? { ended: change(entry.ended) } : {} });
	const canonical: RelationshipCollection = {
		// The lowest version that holds the content: a collection without history stays byte-identical version 1.
		kind: value.kind, version: minimalVersion(value.relationships), owner: { kind: value.owner.kind, id: value.owner.id }, collectionId: value.collectionId, revision: value.revision,
		types: value.types.map(type => ({ id: type.id, label: type.label, directionality: type.directionality, role: type.role,
			...type.reverseLabel !== undefined ? { reverseLabel: type.reverseLabel } : {}, ...type.color !== undefined ? { color: type.color } : {} })),
		relationships: value.relationships.map(relationship => ({ id: relationship.id, typeId: relationship.typeId, source: endpoint(relationship.source),
			target: endpoint(relationship.target), ...relationship.description !== undefined ? { description: relationship.description } : {},
			...relationship.history ? { history: history(relationship.history) } : {} })),
	};
	return JSON.stringify(canonical, null, 2) + '\n';
}

/** The starter catalogue (docs/lore-relationships.md), written with the first saved relationship or type, never before. */
const STARTER: readonly [string, string | null, RelationshipRole, RelationshipDirectionality][] = [
	['Parent of', 'Child of', 'parentage', 'directional'], ['Sibling of', null, 'general', 'mutual'],
	['Partner of', null, 'partnership', 'mutual'], ['Married to', null, 'partnership', 'mutual'],
	['Friend of', null, 'general', 'mutual'], ['Rival of', null, 'general', 'mutual'], ['Enemy of', null, 'general', 'mutual'],
	['Mentor of', 'Student of', 'general', 'directional'], ['Member of', 'Has member', 'general', 'directional'],
	['Leads', 'Led by', 'hierarchy', 'directional'], ['Commands', 'Reports to', 'hierarchy', 'directional'],
	['Allied with', null, 'general', 'mutual'], ['Owns', 'Owned by', 'general', 'directional'],
	['Created', 'Created by', 'general', 'directional'], ['Contains', 'Part of', 'hierarchy', 'directional'],
	['Related to', null, 'general', 'mutual'],
];
export function starterTypes(): RelationshipType[] {
	return STARTER.map(([label, reverse, role, directionality]) => ({ id: newRelationshipId('relationship-type'), label, directionality, role, ...reverse ? { reverseLabel: reverse } : {} }));
}
export function newCollection(owner: RelationshipOwner, collectionId = newRelationshipId('collection')): RelationshipCollection {
	return { kind: 'saga-lore-relationships', version: 1, owner, collectionId, revision: 1, types: starterTypes(), relationships: [] };
}

/** Which side of a relationship a note is on; a mutual type reads the same from both. */
export type RelationshipSide = 'source' | 'target';
/** The label a relationship reads as from one side. A directional type without a reverse label reads `← Label` from its target. */
export function presentedLabel(type: Pick<RelationshipType, 'label' | 'directionality' | 'reverseLabel'>, side: RelationshipSide): string {
	if (side === 'source' || type.directionality === 'mutual') return type.label;
	return type.reverseLabel ?? '← ' + type.label;
}
/** Whether a relationship uses a type in any period, Latest or earlier. */
export function usesType(relationship: Pick<LoreRelationship, 'typeId' | 'history'>, typeId: string): boolean {
	return relationship.typeId === typeId || !!relationship.history?.earlier?.some(period => period.typeId === typeId);
}
/** The number of relationships that use a type in any period. */
export function typeInUse(collection: Pick<RelationshipCollection, 'relationships'>, typeId: string): number {
	return collection.relationships.filter(relationship => usesType(relationship, typeId)).length;
}
/** The number of changes recorded on a relationship. */
export function changeCount(relationship: Pick<LoreRelationship, 'history'>): number {
	const history = relationship.history;
	return history ? (history.start ? 1 : 0) + (history.earlier?.length ?? 0) + (history.ended ? 1 : 0) : 0;
}

/**
 * A relationship as its chain of periods in chain order (docs/lore-relationships.md#relationship-history). `typeId` is
 * null for an Ended period; `reversed` reads a period against the record's source and target; `from` is the change that
 * starts the period, or null for Initial (the first period only).
 */
export interface RelationshipChainPeriod { typeId: string | null; reversed: boolean; from: RelationshipChange | null }
export function relationshipChain(relationship: Pick<LoreRelationship, 'typeId' | 'history'>): RelationshipChainPeriod[] {
	const history = relationship.history, chain: RelationshipChainPeriod[] = [];
	let from: RelationshipChange | null = history?.start ?? null;
	for (const period of history?.earlier ?? []) {
		chain.push({ typeId: period.ended ? null : period.typeId!, reversed: !!period.reversed, from });
		from = period.until;
	}
	chain.push({ typeId: relationship.typeId, reversed: false, from });
	if (history?.ended) chain.push({ typeId: null, reversed: false, from: history.ended });
	return chain;
}
/** Chain periods compare by type and reading; an Ended period by its status. */
export function chainPeriodKey(period: Pick<RelationshipChainPeriod, 'typeId' | 'reversed'>): string {
	return period.typeId === null ? 'ended' : `${period.typeId}${period.reversed ? ':reversed' : ''}`;
}
/** The changes of a relationship in chain order: its start, each period's end and its ending. */
export function relationshipChanges(relationship: Pick<LoreRelationship, 'typeId' | 'history'>): RelationshipChange[] {
	return relationshipChain(relationship).flatMap(period => period.from ? [period.from] : []);
}
/**
 * The record holding a chain. Its type and orientation are the last typed period's, read unreversed: when that period is
 * reversed the endpoints swap and every period's reading flips, so no period changes meaning. Mutual periods carry no
 * orientation. Structural rules are checked by `validateCollection`.
 */
export function withRelationshipChain<T extends LoreRelationship>(relationship: T, chain: readonly RelationshipChainPeriod[], types: readonly RelationshipType[]): T {
	requireRelationships(chain.length && chain[0]!.typeId !== null, 'A relationship cannot begin as Ended.');
	requireRelationships(chain.every((period, i) => !i || period.from), 'Every later period starts at a recorded change.');
	const ended = chain[chain.length - 1]!.typeId === null, latest = ended ? chain.length - 2 : chain.length - 1;
	requireRelationships(chain[latest]!.typeId !== null, 'Two consecutive relationship periods are identical.');
	const directional = (typeId: string | null) => types.find(type => type.id === typeId)?.directionality === 'directional';
	const flip = directional(chain[latest]!.typeId) && chain[latest]!.reversed;
	const reads = (period: RelationshipChainPeriod) => directional(period.typeId) && period.reversed !== flip;
	const earlier: RelationshipPeriod[] = chain.slice(0, latest).map((period, i) => ({
		...period.typeId === null ? { ended: true as const } : { typeId: period.typeId }, ...reads(period) ? { reversed: true as const } : {}, until: chain[i + 1]!.from! }));
	const history: RelationshipHistory = { ...chain[0]!.from ? { start: chain[0]!.from } : {}, ...earlier.length ? { earlier } : {}, ...ended ? { ended: chain[chain.length - 1]!.from! } : {} };
	const { history: _previous, ...rest } = relationship;
	void _previous;
	return { ...rest, typeId: chain[latest]!.typeId, source: flip ? relationship.target : relationship.source, target: flip ? relationship.source : relationship.target,
		...Object.keys(history).length ? { history } : {} } as T;
}

/** A type's editable fields. Directionality cannot change while the type is in use (owner decision O1). */
export interface RelationshipTypeDraft { label: string; directionality: RelationshipDirectionality; role: RelationshipRole; reverseLabel?: string; color?: string }
export function typeFromDraft(draft: RelationshipTypeDraft, id = newRelationshipId('relationship-type')): RelationshipType {
	const name = normalizeRelationshipLabel(draft.label), reverse = draft.reverseLabel === undefined ? '' : normalizeRelationshipLabel(draft.reverseLabel);
	requireRelationships(name, 'Enter a relationship label.');
	requireRelationships([name, reverse].every(text => text.length <= 100 && !text.startsWith('←')), 'A label has at most 100 characters and cannot start with “←”.');
	const fixed = RELATIONSHIP_ROLES[draft.role].directionality;
	requireRelationships(!fixed || fixed === draft.directionality, `The ${RELATIONSHIP_ROLES[draft.role].label} role is ${fixed ?? ''}. Choose another role or directionality.`);
	return { id, label: name, directionality: draft.directionality, role: draft.role,
		...draft.directionality === 'directional' && reverse ? { reverseLabel: reverse } : {}, ...draft.color ? { color: draft.color.toLowerCase() } : {} };
}
export function withType(collection: RelationshipCollection, type: RelationshipType): RelationshipCollection {
	const existing = collection.types.find(entry => entry.id === type.id);
	if (existing && existing.directionality !== type.directionality)
		requireRelationships(!typeInUse(collection, type.id), `“${existing.label}” is used by ${typeInUse(collection, type.id)} relationship(s), so its directionality is fixed. Create or choose a type with the intended directionality and reassign them.`);
	const next = { ...collection, types: existing ? collection.types.map(entry => entry.id === type.id ? type : entry) : [...collection.types, type] };
	validateCollection(next); return next;
}

/** What happens to one record of a type being removed or reassigned. `swap` reverses source and target. */
export type RelationshipDecision = { kind: 'delete' } | { kind: 'reassign'; typeId: string; orientation?: 'keep' | 'swap' };
export interface ReassignmentPlan { collection: RelationshipCollection | null; problems: Map<string, string> }
/**
 * Applies an explicit decision to every relationship that uses `typeId` in any period and, with `remove`, removes the
 * type. A reassignment rewrites every period of the type and keeps every change; `swap` reverses those periods' reading.
 * Nothing is decided by default: a record without a decision, a mutual-to-directional reassignment without a confirmed
 * orientation, a reassignment that would make two consecutive periods identical or duplicate another current record is a
 * problem for that record, and the plan then has no collection. Records are never merged.
 */
export function planReassignment(collection: RelationshipCollection, typeId: string, decisions: ReadonlyMap<string, RelationshipDecision>, remove: boolean): ReassignmentPlan {
	const problems = new Map<string, string>(), types = new Map(collection.types.map(type => [type.id, type]));
	const from = types.get(typeId);
	requireRelationships(from, 'That relationship type no longer exists.');
	const affected = collection.relationships.filter(relationship => usesType(relationship, typeId));
	const kept = collection.relationships.filter(relationship => !usesType(relationship, typeId));
	const keys = new Set(kept.filter(relationship => !isFormerRelationship(relationship)).map(relationship => relationshipKey(relationship, types.get(relationship.typeId)!)));
	const next: LoreRelationship[] = [];
	for (const relationship of affected) {
		const decision = decisions.get(relationship.id);
		if (!decision) { problems.set(relationship.id, 'Choose what happens to this relationship.'); continue; }
		if (decision.kind === 'delete') continue;
		const to = types.get(decision.typeId);
		if (!to || to.id === typeId && remove) { problems.set(relationship.id, 'Choose another relationship type.'); continue; }
		if (from.directionality === 'mutual' && to.directionality === 'directional' && !decision.orientation) {
			problems.set(relationship.id, 'Confirm which note the relationship reads from.'); continue;
		}
		const swap = to.directionality === 'directional' && decision.orientation === 'swap';
		const chain = relationshipChain(relationship).map(period => period.typeId !== typeId ? period
			: { ...period, typeId: to.id, reversed: to.directionality === 'directional' && period.reversed !== swap });
		if (chain.some((period, i) => i && chainPeriodKey(period) === chainPeriodKey(chain[i - 1]!))) {
			problems.set(relationship.id, `This would make two consecutive periods of its history “${to.label}”. Remove one of its changes first.`); continue;
		}
		const moved = withRelationshipChain(relationship, chain, collection.types);
		if (!isFormerRelationship(moved)) {
			const key = relationshipKey(moved, types.get(moved.typeId)!);
			if (keys.has(key)) { problems.set(relationship.id, `This would duplicate an existing “${to.label}” relationship. Delete it or choose another type.`); continue; }
			keys.add(key);
		}
		next.push(moved);
	}
	if (problems.size) return { collection: null, problems };
	const result: RelationshipCollection = {
		...collection, types: remove ? collection.types.filter(type => type.id !== typeId) : collection.types,
		relationships: collection.relationships.flatMap(relationship => !usesType(relationship, typeId) ? [relationship] : next.filter(moved => moved.id === relationship.id)),
	};
	validateCollection(result);
	return { collection: result, problems };
}
