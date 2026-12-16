import { parseLedger } from '../../../planning/knowledge/knowledge-model';
import { parseCollection } from '../../relationships/relationship-model';
import { TFile, TFolder, type TAbstractFile, type Vault } from 'obsidian';
import { historyDigest, historyDigestValid, historyId, historyKeys, historyPath, parseHistory, parseHistoryJson, requireHistory, sameHistoryOwner, validateHistoryOwner, type HistoryOwner } from '../lore-history-model';
import type { LoreApplicabilityPreparation } from '../../lore-preparation';
import type { FullDocumentSnapshot, LoreLinkDocuments } from '../../linking/lore-link-documents';

export interface HistoryTreeEntry { path: string; kind: 'file' | 'binary' | 'folder'; content: string | null; }
interface ParticipantProgress { attempted: boolean; outcome: 'unobserved' | 'before' | 'after' | 'conflict'; }
export type HistoryParticipant = ParticipantProgress & (
	{ kind: 'file'; role: 'history' | 'lore' | 'event' | 'scene' | 'maps' | 'template' | 'knowledge' | 'relationships'; path: string; before: string | null; nativeBefore: string | null; after: string; identity: string; temporaryPath?: string }
	| { kind: 'rename'; path: string; to: string; entries: HistoryTreeEntry[]; afterEntries: HistoryTreeEntry[]; journalOperationId: string }
	| { kind: 'configuration'; path: 'data.json'; before: string; after: string });
export interface HistoryJournal {
	kind: 'saga-lore-history-transaction'; schemaVersion: 1; operationId: string; owner: HistoryOwner;
	resultOwner?: HistoryOwner; configurationIdentity: string; action: 'initialize' | 'configure' | 'new-state' | 'checkpoint' | 'edit' | 'delete-state' | 'reset-initial' | 'reassign' | 'owner-transition' | 'reference-maintenance' | 'template-configure' | 'event-states' | 'knowledge-create' | 'knowledge-event' | 'relationships-create';
	revision: number; status: 'prepared' | 'applying' | 'committed' | 'rolled-back' | 'needs-repair';
	stateIds: string[]; eventId: string | null; participants: HistoryParticipant[];
}
export interface HistoryReceipt {
	kind: 'saga-lore-history-transaction'; schemaVersion: 1; operationId: string; owner: HistoryOwner;
	resultOwner?: HistoryOwner; configurationIdentity: string; action: HistoryJournal['action']; revision: number; status: 'committed' | 'rolled-back';
	stateIds: string[]; eventId: string | null;
	receipt: { kind: HistoryParticipant['kind']; path: string; to: string | null; identity: string | null; beforeDigest: string; afterDigest: string }[];
}
export async function historyParticipantReceipts(participants: readonly HistoryParticipant[]) {
	const receipt: HistoryReceipt['receipt'] = [];
	for (const p of participants) receipt.push({ kind: p.kind, path: p.path, to: p.kind === 'rename' ? p.to : null, identity: p.kind === 'file' ? p.identity : null,
		beforeDigest: await historyDigest(p.kind === 'rename' ? JSON.stringify(p.entries) : JSON.stringify([p.before, p.kind === 'file' ? p.nativeBefore : null])),
		afterDigest: await historyDigest(p.kind === 'rename' ? JSON.stringify(p.afterEntries) : p.after) });
	return receipt;
}
export type HistoryTransactionRecord = HistoryJournal | HistoryReceipt;
export function validateHistoryTransaction(value: unknown): asserts value is HistoryTransactionRecord {
	historyKeys(value, ['kind', 'schemaVersion', 'operationId', 'owner', 'configurationIdentity', 'action', 'revision', 'status', 'stateIds', 'eventId'], ['participants', 'receipt', 'resultOwner']);
	if (value.resultOwner !== undefined) validateHistoryOwner(value.resultOwner);
	validateHistoryOwner(value.owner);
	requireHistory(value.kind === 'saga-lore-history-transaction' && value.schemaVersion === 1 && historyId(value.operationId, 'operation')
		&& Number.isSafeInteger(value.revision) && Number(value.revision) > 0 && typeof value.configurationIdentity === 'string' && !!value.configurationIdentity
		&& ['initialize', 'configure', 'new-state', 'checkpoint', 'edit', 'delete-state', 'reset-initial', 'reassign', 'owner-transition', 'reference-maintenance', 'template-configure', 'event-states', 'knowledge-create', 'knowledge-event', 'relationships-create'].includes(String(value.action))
		&& ['prepared', 'applying', 'committed', 'rolled-back', 'needs-repair'].includes(String(value.status))
		&& Array.isArray(value.stateIds) && value.stateIds.every(id => historyId(id, 'state')) && new Set(value.stateIds).size === value.stateIds.length
		&& (value.eventId === null || historyId(value.eventId, 'event')), 'Invalid History transaction header.');
	const destinations = new Set<string>();
	if ('receipt' in value) {
		requireHistory(!('participants' in value) && ['committed', 'rolled-back'].includes(String(value.status)) && Array.isArray(value.receipt) && value.receipt.length > 0, 'Pending History payload cannot be trimmed.');
		for (const entry of value.receipt as unknown[]) {
			historyKeys(entry, ['kind', 'path', 'to', 'identity', 'beforeDigest', 'afterDigest']);
			requireHistory(['file', 'rename', 'configuration'].includes(String(entry.kind)) && historyPath(entry.path) && (entry.to === null || historyPath(entry.to)) && (entry.identity === null || typeof entry.identity === 'string') && historyDigestValid(entry.beforeDigest) && historyDigestValid(entry.afterDigest), 'Invalid History receipt.');
		}
		return;
	}
	requireHistory(Array.isArray(value.participants) && value.participants.length > 0, 'Missing History transaction participants.');
	for (const participant of value.participants as unknown[]) {
		historyKeys(participant, ['kind', 'path', 'attempted', 'outcome'], ['role', 'before', 'nativeBefore', 'after', 'identity', 'to', 'entries', 'afterEntries', 'journalOperationId', 'temporaryPath']);
		requireHistory(historyPath(participant.path) && typeof participant.attempted === 'boolean' && ['unobserved', 'before', 'after', 'conflict'].includes(String(participant.outcome)), 'Invalid transaction participant.');
		const destination = participant.kind === 'rename' ? participant.to : participant.path;
		requireHistory(typeof destination === 'string' && !destinations.has(destination.toLocaleLowerCase()), 'Duplicate transaction destination.'); destinations.add(destination.toLocaleLowerCase());
		if (participant.kind === 'file') {
			historyKeys(participant, ['kind', 'role', 'path', 'before', 'nativeBefore', 'after', 'identity', 'attempted', 'outcome'], ['temporaryPath']);
			requireHistory(['history', 'lore', 'event', 'scene', 'maps', 'template', 'knowledge', 'relationships'].includes(String(participant.role)) && (participant.before === null || typeof participant.before === 'string') && (participant.nativeBefore === null || typeof participant.nativeBefore === 'string') && typeof participant.after === 'string' && historyId(participant.identity, participant.role === 'knowledge' ? 'ledger' : participant.role === 'relationships' ? 'collection' : participant.role === 'template' ? 'operation' : participant.role === 'lore' ? 'history' : participant.role === 'maps' ? 'map' : String(participant.role)), 'Invalid transaction file payload.');
			if (participant.role === 'knowledge') {
				requireHistory((value.action === 'knowledge-create' || value.action === 'knowledge-event') && participant.nativeBefore === null && participant.path.endsWith('/knowledge.json'), 'Invalid Knowledge ledger participant.');
				const document = parseLedger(participant.after);
				requireHistory(document.ledgerId === participant.identity && sameHistoryOwner(document.owner, value.owner), 'Knowledge ledger authority changed.');
				if (participant.before !== null) requireHistory(typeof participant.before === 'string' && parseLedger(participant.before, document).revision + 1 === document.revision, 'Invalid Knowledge revision.');
				else requireHistory(document.revision === 1 && participant.temporaryPath !== undefined, 'First Knowledge publication needs its temporary path.');
			}
			if (participant.role === 'relationships') {
				// First publication of a Lore relationship collection, journaled with its claim; later saves are exact replacements.
				requireHistory(value.action === 'relationships-create' && participant.nativeBefore === null && participant.before === null && participant.path.endsWith('/relationships.json')
					&& participant.temporaryPath !== undefined, 'Invalid Lore relationship collection participant.');
				const collection = parseCollection(participant.after);
				requireHistory(collection.collectionId === participant.identity && sameHistoryOwner(collection.owner, value.owner) && collection.revision === 1, 'Lore relationship collection authority changed.');
			}
			if (participant.role === 'template') requireHistory(value.action === 'template-configure' && participant.before !== null && participant.nativeBefore !== null, 'Template changes require their own native transaction.');
			if (participant.temporaryPath !== undefined) {
				requireHistory((participant.role === 'lore' && value.action === 'initialize' || participant.role === 'event' && (value.action === 'event-states' || value.action === 'knowledge-event') || participant.role === 'knowledge' && (value.action === 'knowledge-event' || value.action === 'knowledge-create') || participant.role === 'relationships' && value.action === 'relationships-create') && participant.before === null && participant.nativeBefore === null && historyPath(participant.temporaryPath)
					&& participant.temporaryPath === `${String(participant.path).slice(0, String(participant.path).lastIndexOf('/') + 1)}__saga_${participant.role === 'event' ? 'timeline_event' : participant.role === 'knowledge' ? 'knowledge' : participant.role === 'relationships' ? 'relationships' : 'lore'}_pending_${value.operationId}.tmp`
					&& !destinations.has(participant.temporaryPath.toLocaleLowerCase()), 'Invalid journaled Lore publication.'); destinations.add(participant.temporaryPath.toLocaleLowerCase());
			}
			requireHistory(participant.before !== null || participant.nativeBefore === null, 'Created file cannot have a native before buffer.');
			if (participant.role === 'history') requireHistory(parseHistory(participant.after).historyId === participant.identity, 'History journal payload/identity mismatch.');
			if (participant.role === 'maps') requireHistory(value.action === 'owner-transition' && participant.nativeBefore === null && participant.before !== null, 'Maps stays in the existing configuration transaction only.');
		} else if (participant.kind === 'rename') {
			historyKeys(participant, ['kind', 'path', 'to', 'entries', 'afterEntries', 'journalOperationId', 'attempted', 'outcome']);
			requireHistory(historyId(participant.journalOperationId, 'operation') && historyPath(participant.to) && Array.isArray(participant.entries) && participant.entries.length > 0 && Array.isArray(participant.afterEntries), 'Invalid transaction rename.');
			const paths = new Set<string>();
			for (const entry of participant.entries as unknown[]) {
				historyKeys(entry, ['path', 'kind', 'content']); requireHistory(historyPath(entry.path, true) && !paths.has(entry.path) && (entry.kind === 'folder' && entry.content === null || (entry.kind === 'file' || entry.kind === 'binary') && typeof entry.content === 'string'), 'Invalid exact rename tree.'); paths.add(entry.path);
			}
			requireHistory(paths.has(''), 'Missing rename tree root.');
			const afterEntries = participant.afterEntries as HistoryTreeEntry[];
			requireHistory(afterEntries.length === participant.entries.length && afterEntries.every((entry, index) => { const before = (participant.entries as HistoryTreeEntry[])[index]; return before && entry.path === before.path && entry.kind === before.kind && (entry.kind === 'file' ? typeof entry.content === 'string' : entry.content === before.content); }), 'Rename must preserve exact tree identities and binary bytes.');
		} else {
			historyKeys(participant, ['kind', 'path', 'before', 'after', 'attempted', 'outcome']);
			requireHistory(participant.kind === 'configuration' && participant.path === 'data.json' && typeof participant.before === 'string' && typeof participant.after === 'string', 'Invalid configuration participant.');
			JSON.parse(participant.before); JSON.parse(participant.after);
		}
		requireHistory(value.status !== 'prepared' || participant.attempted === false && participant.outcome === 'unobserved', 'Prepared journal has attempted writes.');
		requireHistory(value.status !== 'committed' || participant.attempted === true && participant.outcome === 'after', 'Committed journal has unverified participants.');
		requireHistory(value.status !== 'rolled-back' || participant.outcome === 'before', 'Rolled-back journal has unverified participants.');
	}
	if (value.action === 'knowledge-create' || value.action === 'knowledge-event') {
		const participants = value.participants as HistoryParticipant[], ledger = participants.filter(p => p.kind === 'file' && p.role === 'knowledge');
		requireHistory(ledger.length === 1 && ledger[0]?.kind === 'file', 'Expected one Knowledge ledger.');
		const first = ledger[0].before === null;
		requireHistory(participants.filter(p => p.kind === 'configuration').length === Number(first) && (!first || participants[0]?.kind === 'configuration'),
			'Only first-use publication can add a Knowledge claim.');
		if (value.action === 'knowledge-create') requireHistory(first && value.eventId === null && participants.length === 2, 'Invalid Knowledge publication.');
		else requireHistory(value.eventId !== null && participants.every(p => p.kind === 'configuration' || p.kind === 'file' && ['knowledge', 'scene', 'history', 'lore', 'event'].includes(p.role))
			&& participants.filter(p => p.kind === 'file' && p.role === 'event').length === 1 && participants.filter(p => p.kind === 'file' && p.role === 'scene').length <= 2
			&& participants.at(-1)?.kind === 'file' && (participants.at(-1) as Extract<HistoryParticipant, {kind:'file'}>).role === 'event', 'Knowledge Event publication requires a single final Event.');
	}
	if (value.action === 'relationships-create') {
		const participants = value.participants as HistoryParticipant[];
		requireHistory(value.eventId === null && participants.length === 2 && participants[0]?.kind === 'configuration'
			&& participants[1]?.kind === 'file' && participants[1].role === 'relationships', 'Invalid Lore relationship collection publication.');
	}
	if (value.action === 'event-states') {
		const participants = value.participants as HistoryParticipant[];
		requireHistory(value.eventId !== null && participants.every(p => p.kind === 'file' && ['event', 'scene', 'lore', 'history'].includes(p.role))
			&& participants.filter(p => p.kind === 'file' && p.role === 'event').length === 1 && participants.filter(p => p.kind === 'file' && p.role === 'scene').length <= 1
			&& participants.some(p => p.kind === 'file' && p.role === 'history') && participants.at(-1)?.kind === 'file' && (participants.at(-1) as Extract<HistoryParticipant, { kind: 'file' }>).role === 'event', 'Event states require one final Event participant and scoped Lore/Scene files.');
	}
}
export function parseHistoryTransaction(content: string): HistoryTransactionRecord { const value = parseHistoryJson(content); validateHistoryTransaction(value); return value; }
export function serializeHistoryTransaction(value: HistoryTransactionRecord): string { validateHistoryTransaction(value); return JSON.stringify(value, null, 2) + '\n'; }
/** Exact read dependencies stay in the durable journal even when no edit is needed. */
function unchanged(p: HistoryParticipant): boolean { return p.kind === 'file' && p.before === p.after && (p.nativeBefore === null || p.nativeBefore === p.after); }
function beforeObserved(p: HistoryParticipant, outcome: string): boolean { return outcome === 'before' || unchanged(p) && outcome === 'after'; }
export interface HistoryConfigurationIO {
	versions?(before: string, after: string): { before: string; after: string };
	read(expected?: string): Promise<unknown>;
	write(value: unknown, expected?: string): Promise<void>;
}
export interface HistoryTransactionIO {
	currentIdentity(participant: HistoryParticipant): boolean;
	observe(participant: HistoryParticipant): Promise<'before' | 'after' | 'conflict'>;
	apply(participant: HistoryParticipant, guard: () => boolean): Promise<void>;
	reverse(participant: HistoryParticipant): Promise<void>;
	rollbackComplete?(participant: HistoryParticipant): boolean;
}
export async function historyTree(vault: Vault, path: string, operationId?: string): Promise<HistoryTreeEntry[]> {
	const root = vault.getAbstractFileByPath(path); requireHistory(root, `${path} is missing.`);
	const entries: HistoryTreeEntry[] = [];
	const visit = async (file: TAbstractFile): Promise<void> => {
		if (operationId && file.path === `${path}/transactions/${operationId}.json`) return;
		if (file instanceof TFolder) { entries.push({ path: file.path.slice(path.length).replace(/^\//u, ''), kind: 'folder', content: null }); for (const child of [...file.children].sort((a, b) => a.path.localeCompare(b.path))) await visit(child); }
		else {
			requireHistory(file instanceof TFile, 'Unsupported History participant.');
			const text = ['md', 'json', 'canvas', 'base', 'txt', 'csv', 'css', 'js', 'ts', 'yaml', 'yml'].includes(file.extension.toLocaleLowerCase());
			let content: string;
			if (text) content = await vault.read(file);
			else { const bytes = new Uint8Array(await vault.readBinary(file)); let raw = ''; for (let offset = 0; offset < bytes.length; offset += 8192) raw += String.fromCharCode(...bytes.subarray(offset, offset + 8192)); content = btoa(raw); }
			entries.push({ path: file.path.slice(path.length).replace(/^\//u, ''), kind: text ? 'file' : 'binary', content });
		}
	};
	await visit(root); return entries;
}
export class HistoryVaultIO implements HistoryTransactionIO {
	private identities = new WeakMap<HistoryParticipant, TAbstractFile>();
	private beforeGuards = new WeakMap<HistoryParticipant, () => boolean>();
	private sceneSnapshots = new WeakMap<HistoryParticipant, FullDocumentSnapshot>();
	constructor(private vault: Vault, private preparation?: LoreApplicabilityPreparation, private configuration?: HistoryConfigurationIO, private removeCreated?: (file: TFile) => Promise<void>, private sceneDocuments?: () => LoreLinkDocuments,
		private publishCreated?: (participant: Extract<HistoryParticipant, { kind: 'file' }>, guard: () => boolean) => Promise<void>) {}
	currentIdentity(p: HistoryParticipant): boolean {
		if (p.kind === 'configuration') return true;
		const file = this.vault.getAbstractFileByPath(p.path) ?? (p.kind === 'rename' ? this.vault.getAbstractFileByPath(p.to) : null), held = this.identities.get(p);
		if (held && file !== held) return false;
		if (file) this.identities.set(p, file);
		return true;
	}
	rollbackComplete(p: HistoryParticipant): boolean { return p.kind !== 'file' || !p.temporaryPath || !this.vault.getAbstractFileByPath(p.temporaryPath); }
	private async stored(path: string): Promise<string | null> {
		const file = this.vault.getAbstractFileByPath(path); if (!file) return null; requireHistory(file instanceof TFile, `${path} is not a file.`); const bytes = await this.vault.read(file); requireHistory(this.vault.getAbstractFileByPath(path) === file && file.path === path, 'File identity changed during History read.'); return bytes;
	}
	async observe(p: HistoryParticipant): Promise<'before' | 'after' | 'conflict'> {
		if (!this.currentIdentity(p)) return 'conflict';
		if (p.kind === 'configuration') {
			requireHistory(this.configuration, 'Configuration recovery is unavailable.');
			const { before, after } = this.configuration.versions?.(p.before, p.after) ?? p;
			const bytes = JSON.stringify(await this.configuration.read(before));
			return bytes === after ? 'after' : bytes === before ? 'before' : 'conflict';
		}
		if (p.kind === 'rename') {
			const from = this.vault.getAbstractFileByPath(p.path), to = this.vault.getAbstractFileByPath(p.to);
			if (p.path !== p.to && !!from === !!to || !from && !to) return 'conflict';
			const tree = JSON.stringify(await historyTree(this.vault, from ? p.path : p.to, p.journalOperationId));
			if (tree === JSON.stringify(p.afterEntries) && (p.path === p.to || to)) return 'after';
			return tree === JSON.stringify(p.entries) && from ? 'before' : 'conflict';
		}
		const stored = await this.stored(p.path), file = this.vault.getAbstractFileByPath(p.path);
		if (p.temporaryPath) {
			const pending = await this.stored(p.temporaryPath);
			if (pending !== null) return stored === null && pending === p.after ? 'before' : 'conflict';
		}
		const sceneSnapshot = file instanceof TFile && p.nativeBefore !== null && p.role === 'scene' && this.sceneDocuments ? await this.sceneDocuments().snapshot(file) : null;
		const native = sceneSnapshot?.content ?? (file instanceof TFile && (p.nativeBefore !== null || p.temporaryPath && p.role !== 'knowledge' && this.preparation) ? await this.nativeContent(file) : stored);
		if (!this.currentIdentity(p)) return 'conflict';
		const outcome = stored === p.after && native === p.after ? 'after' : stored === p.before && native === (p.nativeBefore ?? p.before) ? 'before' : 'conflict';
		if (outcome === 'before' && file instanceof TFile && !this.beforeGuards.has(p)) {
			const mtime = file.stat?.mtime, size = file.stat?.size;
			this.beforeGuards.set(p, (p.role !== 'knowledge' ? this.preparation?.guardAuthoritative(file, p.nativeBefore ?? p.before!) : undefined) ?? (() => file.stat?.mtime === mtime && file.stat?.size === size && this.currentIdentity(p)));
			if (sceneSnapshot) this.sceneSnapshots.set(p, sceneSnapshot);
		}
		return outcome;
	}
	private nativeContent(file: TFile): Promise<string> { requireHistory(this.preparation, 'Native document recovery is unavailable.'); return this.preparation.readAuthoritative(file); }
	async apply(p: HistoryParticipant, guard: () => boolean): Promise<void> {
		if (unchanged(p)) { requireHistory(await this.observe(p) === 'after' && guard(), `Read dependency changed: ${p.path}.`); return; }
		requireHistory(await this.observe(p) === 'before' && guard() && this.currentIdentity(p) && (this.beforeGuards.get(p)?.() ?? true), `${p.path} changed before application.`);
		if (p.kind === 'configuration') {
			requireHistory(this.configuration, 'No configuration writer.');
			const { before, after } = this.configuration.versions?.(p.before, p.after) ?? p;
			await this.configuration.write(JSON.parse(after), before);
		}
		else if (p.kind === 'rename') {
			for (let index = 0; index < p.entries.length; index++) {
				const entry = p.entries[index]!, after = p.afterEntries[index]!; if (entry.kind !== 'file' || entry.content === after.content) continue;
				const file = this.vault.getAbstractFileByPath(`${p.path}${entry.path ? `/${entry.path}` : ''}`); requireHistory(file instanceof TFile && guard(), 'History owner rewrite changed.');
				await this.vault.process(file, bytes => { requireHistory(bytes === entry.content && guard(), 'History owner bytes changed.'); return after.content!; });
				requireHistory(guard() && await this.vault.read(file) === after.content && guard(), 'History owner rewrite failed verification.');
			}
			if (p.path !== p.to) { const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file && !this.vault.getAbstractFileByPath(p.to) && guard(), 'History rename changed.'); await this.vault.rename(file, p.to); }
		}
		else if (p.role === 'scene' && this.sceneDocuments && p.nativeBefore !== null) {
			const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile, 'Missing Scene identity target.');
			const documents = this.sceneDocuments(), snapshot = this.sceneSnapshots.get(p);
			requireHistory(snapshot && snapshot.content === p.nativeBefore && snapshot.stored === p.before && guard(), 'Scene changed before identity assignment.');
			await documents.applyMetadata(snapshot, p.after, guard);
		}
		else if (p.nativeBefore !== null) {
			requireHistory(this.preparation, 'No guarded native writer.'); const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile, 'Missing native file.');
			await this.preparation.editFile(file, source => { requireHistory(source === p.nativeBefore, 'Native buffer changed.'); return { content: p.after, edit: { from: 0, to: source.length, text: p.after } }; }, () => guard() && (this.beforeGuards.get(p)?.() ?? true));
		} else if (p.before === null) {
			requireHistory(guard() && !this.vault.getAbstractFileByPath(p.path), 'History destination changed.');
			if (p.temporaryPath) { requireHistory(this.publishCreated, 'Lore publication recovery is unavailable.'); await this.publishCreated(p, guard); }
			else await this.vault.create(p.path, p.after);
		}
		else {
			const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile, 'Missing History participant.');
			await this.vault.process(file, current => { requireHistory(current === p.before && guard() && this.currentIdentity(p) && (this.beforeGuards.get(p)?.() ?? true), 'Stale History write.'); return p.after; });
		}
		requireHistory(guard() && await this.observe(p) === 'after' && guard(), `${p.path} did not verify after application.`);
	}
	async reverse(p: HistoryParticipant): Promise<void> {
		requireHistory(this.currentIdentity(p), `Participant identity changed: ${p.path}.`);
		if (unchanged(p)) { requireHistory(await this.observe(p) === 'after', `Read dependency changed: ${p.path}.`); return; }
		if (p.kind === 'file' && p.temporaryPath) {
			const pending = this.vault.getAbstractFileByPath(p.temporaryPath);
			if (pending) { requireHistory(pending instanceof TFile && !this.vault.getAbstractFileByPath(p.path) && await this.vault.read(pending) === p.after && this.removeCreated, 'Temporary Lore changed; retain creation recovery.'); await this.removeCreated(pending); }
		}
		if (p.kind === 'file' && p.role === 'scene' && this.sceneDocuments && p.nativeBefore !== null) {
			if (await this.observe(p) === 'before') return;
			const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile && p.before === p.nativeBefore, 'Scene rollback requires exact flushed bytes.');
			const documents = this.sceneDocuments(), snapshot = await documents.snapshot(file);
			requireHistory(snapshot.content === p.after && snapshot.stored === p.after, 'Scene changed; retain the identity journal for repair.');
			await documents.applyMetadata(snapshot, p.before, () => this.currentIdentity(p));
			requireHistory(await this.observe(p) === 'before', 'Scene identity rollback failed verification.'); return;
		}
		if (p.kind === 'file' && p.nativeBefore !== null) {
			const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile && this.preparation && p.before !== null, 'Missing native rollback authority.');
			await this.preparation.restoreExact(file, p.nativeBefore, p.after, p.before);
			requireHistory(await this.observe(p) === 'before', `Native rollback verification failed: ${p.path}.`); return;
		}
		const observed = await this.observe(p); if (observed === 'before') return;
		// A native write can update only some splits before rejecting. restoreExact
		// validates each buffer and stored bytes independently; no blanket disk fallback.
		if (p.kind === 'rename') {
			const from = this.vault.getAbstractFileByPath(p.path), to = this.vault.getAbstractFileByPath(p.to);
			requireHistory((p.path === p.to ? !!from : !!from !== !!to), 'History folder identity conflict during rollback.');
			const root = from ? p.path : p.to, tree = await historyTree(this.vault, root, p.journalOperationId);
			requireHistory(tree.length === p.entries.length && tree.every((entry, index) => { const before = p.entries[index]!, after = p.afterEntries[index]!; return entry.path === before.path && entry.kind === before.kind && (entry.content === before.content || entry.content === after.content); }), 'History folder has unrelated changes; retain recovery payload.');
			for (let index = p.entries.length - 1; index >= 0; index--) { const before = p.entries[index]!, after = p.afterEntries[index]!; if (before.kind !== 'file' || before.content === after.content) continue; const file = this.vault.getAbstractFileByPath(`${root}${before.path ? `/${before.path}` : ''}`); requireHistory(file instanceof TFile, 'Missing rollback participant.'); await this.vault.process(file, bytes => { requireHistory(bytes === before.content || bytes === after.content, 'Conflicting owner rollback.'); return before.content!; }); }
			if (!from) { const file = this.vault.getAbstractFileByPath(p.to); requireHistory(file && !this.vault.getAbstractFileByPath(p.path), 'Rename rollback conflict.'); await this.vault.rename(file, p.path); }
		} else {
			requireHistory(observed === 'after', `Repair required: ${p.path} differs from both exact transaction versions.`);
			if (p.kind === 'configuration') {
				requireHistory(this.configuration, 'No configuration rollback.');
				const { before, after } = this.configuration.versions?.(p.before, p.after) ?? p;
				await this.configuration.write(JSON.parse(before), after);
			}
			else {
				const file = this.vault.getAbstractFileByPath(p.path); requireHistory(file instanceof TFile, 'Missing rollback file.');
				if (p.before === null) { requireHistory(await this.vault.read(file) === p.after && this.vault.getAbstractFileByPath(p.path) === file, 'Created file changed.'); requireHistory(this.removeCreated, 'Created-file recovery requires the configured deletion route.'); await this.removeCreated(file); this.identities.delete(p); }
				else await this.vault.process(file, current => { requireHistory(current === p.after, 'Rollback bytes changed.'); return p.before!; });
			}
		}
		requireHistory(await this.observe(p) === 'before', `Rollback verification failed: ${p.path}.`);
	}
}
/** Durable history-specific protocol. Caller holds the owner queue/configuration barrier. */
export class LoreHistoryTransactions {
	constructor(private vault: Vault, private io: HistoryTransactionIO, private sealReceipt?: (receipt: HistoryReceipt) => Promise<void>) {}
	async records(folder: string, owner: HistoryOwner): Promise<{ path: string; content: string; record: HistoryTransactionRecord }[]> {
		const root = this.vault.getAbstractFileByPath(`${folder}/transactions`); if (!root) return [];
		requireHistory(root instanceof TFolder, 'History transactions path needs repair.');
		const result = [];
		for (const file of [...root.children]) {
			requireHistory(file instanceof TFile && file.extension === 'json', 'Unknown History recovery record.');
			const content = await this.vault.read(file), record = parseHistoryTransaction(content);
			requireHistory(file.name === `${record.operationId}.json` && (sameHistoryOwner(record.owner, owner) || !!record.resultOwner && sameHistoryOwner(record.resultOwner, owner)), 'Foreign/duplicate transaction identity.'); result.push({ path: file.path, content, record });
		}
		return result;
	}
	async assertAvailable(folder: string, owner: HistoryOwner): Promise<void> {
		for (const entry of await this.records(folder, owner)) if ('participants' in entry.record)
			throw new Error(`History needs explicit recovery: ${entry.path}. Status ${entry.record.status}; affected paths: ${entry.record.participants.map(p => p.path).join(', ')}.`);
	}
	private async replace(path: string, expected: string, record: HistoryTransactionRecord): Promise<string> {
		const file = this.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Missing durable History journal.');
		const after = serializeHistoryTransaction(record);
		try { await this.vault.process(file, current => { requireHistory(current === expected, 'Journal changed externally.'); return after; }); }
		catch (error) { if (await this.vault.read(file) !== after) throw error; }
		requireHistory(await this.vault.read(file) === after && this.vault.getAbstractFileByPath(path) === file, 'Journal verification failed.'); return after;
	}
	private async receipt(journal: HistoryJournal): Promise<HistoryReceipt> {
		requireHistory(journal.status === 'committed' || journal.status === 'rolled-back', 'Cannot compact pending recovery.');
		const receipt = await historyParticipantReceipts(journal.participants);
		const { participants: _participants, ...header } = journal;
		return { ...header, configurationIdentity: await historyDigest(journal.configurationIdentity), owner: journal.status === 'committed' ? journal.resultOwner ?? journal.owner : journal.owner, status: journal.status, revision: journal.revision + 1, receipt };
	}
	private async compact(path: string, bytes: string, journal: HistoryJournal) {
		const receipt = await this.receipt(journal);
		await this.sealReceipt?.(receipt);
		await this.replace(path, bytes, receipt);
	}
	async execute(folder: string, prepared: HistoryJournal, guard: () => boolean,
		authorizePrepared?: () => Promise<void>, rolledBackReceipt?: string): Promise<void> {
		validateHistoryTransaction(prepared); requireHistory(prepared.status === 'prepared' && prepared.revision === 1 && prepared.participants.every(p => !p.attempted && p.outcome === 'unobserved'), 'Use a fresh prepared operation.');
		const journal = structuredClone(prepared);
		await this.assertAvailable(folder, prepared.owner); requireHistory(guard(), 'History operation is stale.');
		for (const p of journal.participants) requireHistory(beforeObserved(p, await this.io.observe(p)) && guard(), `Preflight conflict: ${p.path}.`);
		const transactions = `${folder}/transactions`;
		for (const path of [folder, transactions]) { if (!this.vault.getAbstractFileByPath(path)) await this.vault.createFolder(path); requireHistory(this.vault.getAbstractFileByPath(path) instanceof TFolder && guard(), 'History folder changed.'); }
		const path = `${transactions}/${prepared.operationId}.json`; let bytes = serializeHistoryTransaction(journal);
		if (rolledBackReceipt !== undefined) {
			requireHistory(prepared.action === 'knowledge-event' && guard(), 'Invalid operation retry.');
			await this.replace(path, rolledBackReceipt, journal);
		} else {
			requireHistory(!this.vault.getAbstractFileByPath(path) && guard(), 'Operation ID already exists; inspect/recover the original operation.');
			// If create writes and rejects, the full prepared payload survives. No participant is touched.
			await this.vault.create(path, bytes);
		}
		const file = this.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile && await this.vault.read(file) === bytes && guard(), 'Journal was not durably verified.');
		try {
			if (authorizePrepared) { await authorizePrepared(); requireHistory(guard(), 'Operation changed before its first write.'); }
			journal.status = 'applying'; journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			for (const p of journal.participants) {
				requireHistory(guard(), 'History operation changed.'); p.attempted = true; journal.revision++; bytes = await this.replace(file.path, bytes, journal);
				requireHistory(guard(), 'History operation changed before write.'); await this.io.apply(p, guard); requireHistory(guard(), 'History operation changed after write.');
				p.outcome = await this.io.observe(p); requireHistory(p.outcome === 'after' && guard(), 'Participant failed exact verification.'); journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			}
			for (const p of journal.participants) requireHistory(await this.io.observe(p) === 'after' && guard(), `Commit verification failed: ${p.path}.`);
			journal.status = 'committed'; journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			await this.compact(file.path, bytes, journal);
		} catch (error) {
			// A completed compact receipt is success even if its final read rejected.
			const observed = parseHistoryTransaction(await this.vault.read(file));
			if ('receipt' in observed && observed.status === 'committed' && JSON.stringify(observed) === JSON.stringify(await this.receipt(journal))) return;
			try { requireHistory(journal.participants.every(p => this.io.currentIdentity(p)), 'Participant identity changed; inspect retained recovery payload.'); await this.recover(file.path, 'rollback', () => true, pending => {
				const payload = (record: HistoryJournal) => JSON.stringify({ ...record, revision: 0, status: 'prepared', participants: record.participants.map(p => ({ ...p, attempted: false, outcome: 'unobserved' })) });
				return payload(pending) === payload(prepared);
			}); }
			catch (recoveryError) { throw new AggregateError([error, recoveryError], `History needs repair: ${path}. All before/after payloads are retained. ${recoveryError instanceof Error ? recoveryError.message : ''}`); }
			throw error;
		}
	}
	/** Explicit retry only; startup/reads never resume or roll back authored data. */
	async recover(path: string, choice: 'rollback' | 'complete', guard: () => boolean, authorize: (journal: HistoryJournal) => boolean): Promise<void> {
		const file = this.vault.getAbstractFileByPath(path); requireHistory(file instanceof TFile, 'Missing History recovery journal.');
		let bytes = await this.vault.read(file); const journal = parseHistoryTransaction(bytes); if ('receipt' in journal) return;
		requireHistory(typeof guard === 'function' && guard() && typeof authorize === 'function' && authorize(journal), 'Recovery requires current owner/configuration and participant authority.');
		try {
			journal.status = 'applying'; journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			const participants = choice === 'rollback' ? [...journal.participants].reverse() : journal.participants;
			for (const p of participants) {
				requireHistory(guard(), 'Recovery authority changed.');
				if (choice === 'rollback') {
					if (p.attempted) { try { await this.io.reverse(p); } catch (error) { if (!beforeObserved(p, await this.io.observe(p)) || this.io.rollbackComplete?.(p) === false) throw error; } }
					else requireHistory(beforeObserved(p, await this.io.observe(p)), `Unattempted participant changed: ${p.path}.`);
				} else {
					const outcome = await this.io.observe(p); requireHistory(outcome !== 'conflict', `Recovery conflict: ${p.path}.`);
					if (outcome === 'before') { p.attempted = true; journal.revision++; bytes = await this.replace(file.path, bytes, journal); await this.io.apply(p, guard); }
				}
				p.outcome = await this.io.observe(p); if (choice === 'rollback' && beforeObserved(p, p.outcome)) p.outcome = 'before';
				requireHistory(p.outcome === (choice === 'rollback' ? 'before' : 'after') && (choice !== 'rollback' || this.io.rollbackComplete?.(p) !== false) && guard(), `Recovery verification failed: ${p.path}.`);
				journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			}
			for (const p of journal.participants) { const outcome = await this.io.observe(p); requireHistory((choice === 'rollback' ? beforeObserved(p, outcome) : outcome === 'after') && (choice !== 'rollback' || this.io.rollbackComplete?.(p) !== false) && guard(), `Final recovery conflict: ${p.path}.`); }
			journal.status = choice === 'rollback' ? 'rolled-back' : 'committed'; journal.revision++; bytes = await this.replace(file.path, bytes, journal);
			await this.compact(file.path, bytes, journal);
		} catch (error) {
			journal.status = 'needs-repair'; journal.revision++;
			try { await this.replace(file.path, bytes, journal); } catch { /* The last durable full payload remains the authority. */ }
			throw error;
		}
	}
}
