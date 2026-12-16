import { canonicalId, parseUniqueJson } from '../../shared/validated-json';

export interface KnowledgeOwner { kind: 'project' | 'series'; id: string }
export interface KnowledgeClaim { owner: KnowledgeOwner; folder: string; ledgerId: string }
export interface LoreReference { path: string; needsRepair?: true }
export interface KnowledgeScene { kind: 'scene'; projectId: string; sceneId: string }
export interface KnowledgeEvent { kind: 'event'; projectId: string; eventId: string }
export type KnowledgeAnchor = KnowledgeScene | KnowledgeEvent | { kind: 'initial' | 'unassigned' };
/** Whether a record's learners learn the item or forget it. A learner's records are their history of the item. */
export type KnowledgeChange = 'learns' | 'forgets';
/** One record: its learners learn (an acquisition) or forget the item at one anchor. Forgetting never removes a record. */
export interface Acquisition { id: string; change: KnowledgeChange; characters: LoreReference[]; anchor: KnowledgeAnchor }
export interface KnowledgeItem {
	id: string; title: string; description?: string; relatedLore: LoreReference[];
	acquisitions: Acquisition[]; revelation: KnowledgeScene | null;
}
export interface KnowledgeLedger {
	kind: 'saga-knowledge'; version: 2; owner: KnowledgeOwner; ledgerId: string; revision: number; items: KnowledgeItem[];
}
export function requireKnowledge(condition: unknown, reason: string): asserts condition {
	if (!condition) throw new Error(reason);
}
export function sameOwner(a: KnowledgeOwner, b: KnowledgeOwner): boolean { return a.kind === b.kind && a.id === b.id; }
export function newKnowledgeId(kind: 'ledger' | 'knowledge' | 'acquisition'): string { return kind + '-' + crypto.randomUUID(); }
export function isKnowledgeId(id: unknown): id is string { return canonicalId(id, 'knowledge'); }
function fields(value: unknown, required: string[], optional: string[] = []): asserts value is Record<string, unknown> {
	requireKnowledge(value && typeof value === 'object' && !Array.isArray(value) && required.every(key => Object.prototype.hasOwnProperty.call(value, key))
		&& Object.keys(value).every(key => required.includes(key) || optional.includes(key)), 'Unexpected or missing Knowledge fields.');
}
function unique(seen: Set<string>, key: string, label: string) {
	requireKnowledge(!seen.has(key), 'Duplicate ' + label + ': ' + key); seen.add(key);
}
function ownerId(value: unknown): value is string { return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(value); }
function validateOwner(value: unknown): asserts value is KnowledgeOwner {
	fields(value, ['id', 'kind']); requireKnowledge(ownerId(value.id) && (value.kind === 'project' || value.kind === 'series'), 'Invalid Knowledge owner.');
}
function path(value: unknown): value is string {
	return typeof value === 'string' && !/[\\:*?"<>|]/u.test(value) && [...value].every(c => c.charCodeAt(0) >= 32)
		&& value.split('/').every(part => !!part && part !== '.' && part !== '..' && part === part.trim() && !part.endsWith('.'));
}
export function knowledgeClaims(value: unknown): KnowledgeClaim[] {
	if (value === undefined) return [];
	requireKnowledge(Array.isArray(value), 'Knowledge locators need repair.');
	const owners = new Set<string>(), folders = new Set<string>(), ids = new Set<string>();
	for (const claim of value as unknown[]) {
		fields(claim, ['owner', 'folder', 'ledgerId']); validateOwner(claim.owner);
		requireKnowledge(path(claim.folder) && canonicalId(claim.ledgerId, 'ledger'), 'Invalid Knowledge locator.');
		unique(owners, claim.owner.kind + ':' + claim.owner.id, 'Knowledge owner');
		unique(folders, claim.folder.toLowerCase(), 'Knowledge folder'); unique(ids, claim.ledgerId, 'Knowledge ledger');
	}
	return value as KnowledgeClaim[];
}
function references(value: unknown, seen: Set<string>) {
	requireKnowledge(Array.isArray(value), 'Expected a Knowledge Lore reference list.');
	for (const ref of value as unknown[]) {
		fields(ref, ['path'], ['needsRepair']);
		requireKnowledge(path(ref.path) && /\.md$/iu.test(ref.path) && (ref.needsRepair === undefined || ref.needsRepair === true), 'Invalid Knowledge Lore reference.');
		unique(seen, ref.path.toLowerCase(), 'Lore assignment');
	}
}
/** Validates one stored anchor, also reused for relationship changes (docs/lore-relationships.md). */
export function validateKnowledgeAnchor(value: unknown): asserts value is KnowledgeAnchor {
	requireKnowledge(value && typeof value === 'object' && 'kind' in value, 'Invalid acquisition anchor.');
	if (value.kind === 'initial' || value.kind === 'unassigned') { fields(value, ['kind']); return; }
	requireKnowledge(value.kind === 'event' || value.kind === 'scene', 'Unknown Knowledge anchor.');
	const field = value.kind + 'Id'; fields(value, ['kind', 'projectId', field]);
	const record: Record<string, unknown> = value;
	requireKnowledge(ownerId(record.projectId) && canonicalId(record[field], String(value.kind)), 'Invalid project or anchor identity.');
}
/** An anchor's identity among one learner's records; Unassigned may repeat, any other anchor may not. */
export function anchorKey(anchor: KnowledgeAnchor) {
	return anchor.kind === 'event' ? 'event:' + anchor.projectId + ':' + anchor.eventId : anchor.kind === 'scene' ? 'scene:' + anchor.projectId + ':' + anchor.sceneId : anchor.kind;
}
/**
 * The structural history rules, without chronology: per learner, learning records minus forgetting records is 0 or 1;
 * only learning may be Initial; no two of one learner's records share an anchor other than Unassigned.
 */
export function validateLearnerHistories(item: Pick<KnowledgeItem, 'title' | 'acquisitions'>) {
	const histories = new Map<string, { path: string; balance: number; anchors: Set<string> }>();
	for (const group of item.acquisitions) for (const ref of group.characters) {
		const key = ref.path.toLowerCase(), history = histories.get(key) ?? { path: ref.path, balance: 0, anchors: new Set<string>() };
		history.balance += group.change === 'learns' ? 1 : -1;
		const at = anchorKey(group.anchor);
		requireKnowledge(at === 'unassigned' || !history.anchors.has(at), ref.path + ' has two records for “' + item.title + '” at the same anchor.');
		history.anchors.add(at); histories.set(key, history);
	}
	for (const history of histories.values())
		requireKnowledge(history.balance === 0 || history.balance === 1, history.balance > 1
			? history.path + ' already knows “' + item.title + '”. Record forgetting before learning it again.'
			: history.path + ' forgets “' + item.title + '” without having learned it.');
}
function validateItems(items: unknown[], version: 1 | 2) {
	const ids = new Set<string>();
	for (const item of items) {
		fields(item, ['id', 'title', 'relatedLore', 'acquisitions', 'revelation'], ['description']);
		requireKnowledge(isKnowledgeId(item.id) && typeof item.title === 'string' && !!item.title.trim() && (item.description === undefined || typeof item.description === 'string')
			&& Array.isArray(item.acquisitions), 'Invalid Knowledge item.');
		unique(ids, item.id, 'Knowledge item ID'); references(item.relatedLore, new Set());
		// Version 1 holds one first acquisition per learner; version 2 holds each learner's history across records.
		const learners = new Set<string>(), groups = new Set<string>();
		for (const group of item.acquisitions as unknown[]) {
			if (version === 1) fields(group, ['id', 'characters', 'anchor']);
			else {
				fields(group, ['id', 'change', 'characters', 'anchor']);
				requireKnowledge(group.change === 'learns' || group.change === 'forgets', 'Invalid Knowledge record change.');
			}
			requireKnowledge(canonicalId(group.id, 'acquisition') && Array.isArray(group.characters) && group.characters.length > 0, 'Invalid Knowledge acquisition.');
			unique(groups, group.id, 'acquisition ID'); references(group.characters, version === 1 ? learners : new Set()); validateKnowledgeAnchor(group.anchor);
			requireKnowledge(version === 1 || group.change === 'learns' || group.anchor.kind !== 'initial', 'Forgetting cannot be Initial.');
		}
		if (version === 2) validateLearnerHistories(item as unknown as KnowledgeItem);
		if (item.revelation !== null) { fields(item.revelation, ['kind', 'projectId', 'sceneId']); validateKnowledgeAnchor(item.revelation); }
	}
}
function validateEnvelope(value: unknown, claim: Pick<KnowledgeClaim, 'owner' | 'ledgerId'> | undefined, versions: readonly number[]): asserts value is Record<string, unknown> & { items: unknown[]; version: 1 | 2 } {
	fields(value, ['kind', 'version', 'owner', 'ledgerId', 'revision', 'items']); validateOwner(value.owner);
	requireKnowledge(value.kind === 'saga-knowledge' && versions.includes(value.version as number), 'Unsupported Knowledge ledger format or version.');
	requireKnowledge(canonicalId(value.ledgerId, 'ledger') && (!claim || sameOwner(value.owner, claim.owner) && value.ledgerId === claim.ledgerId)
		&& Number.isSafeInteger(value.revision) && Number(value.revision) > 0 && Array.isArray(value.items), 'Invalid or foreign Knowledge ledger.');
}
/** The current format, version 2. Every writer validates through this. */
export function validateLedger(value: unknown, claim?: Pick<KnowledgeClaim, 'owner' | 'ledgerId'>): asserts value is KnowledgeLedger {
	validateEnvelope(value, claim, [2]); validateItems(value.items, 2);
}
/**
 * Version 1 stays readable (persistent Undo and recovery restore exact earlier bytes). It is read into version 2, every
 * record learning, so the next save writes version 2; version 1 is never written.
 */
export function parseLedger(bytes: string, claim?: Pick<KnowledgeClaim, 'owner' | 'ledgerId'>): KnowledgeLedger {
	const value = parseUniqueJson(bytes);
	validateEnvelope(value, claim, [1, 2]);
	if (value.version === 2) { validateLedger(value, claim); return value; }
	validateItems(value.items, 1);
	const upgraded = { ...value, version: 2, items: (value.items as KnowledgeItem[]).map(item => ({ ...item,
		acquisitions: item.acquisitions.map(group => ({ id: group.id, change: 'learns' as const, characters: group.characters, anchor: group.anchor })) })) };
	validateLedger(upgraded, claim); return upgraded;
}
export function ledgerBytes(value: KnowledgeLedger): string { validateLedger(value); return JSON.stringify(value, null, 2) + '\n'; }
