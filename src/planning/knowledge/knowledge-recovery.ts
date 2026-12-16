import { configurationKey } from './knowledge-configuration';
import { TFile, TFolder, type App } from 'obsidian';
import { historyDigest, historyDigestValid, historyId, historyPath, validateHistoryOwner } from '../../lore/history/lore-history-model';
import { LoreHistoryTransactions, historyParticipantReceipts, parseHistoryTransaction, type HistoryJournal, type HistoryTransactionIO } from '../../lore/history/storage/lore-history-transaction';
import { trashVaultEntry } from '../../shared/vault-trash';
import { requireKnowledge, sameOwner, type KnowledgeOwner } from './knowledge-model';

/** Kept in plugin configuration. Before/after document bytes stay in the vault journal. */
export interface KnowledgePending {
	operationId: string; owner: KnowledgeOwner; resultOwner: KnowledgeOwner; folders: string[]; digest: string; receiptDigest: string | null; terminalStatus: 'committed' | 'rolled-back' | null;
	ownerTransition: boolean; historyParticipant: boolean; authorized: boolean; freshFolder: boolean; eventPath: string | null; configuration: string;
}
export interface KnowledgeRecoveryHost {
	pending(): readonly KnowledgePending[];
	setPending(value: KnowledgePending[]): Promise<void>;
	configuration(): string;
	configurationRecovery?: (journal: HistoryJournal, action: (guard: () => boolean) => Promise<void>) => Promise<void>;
	/** Names the store in messages; Knowledge by default. The Lore relationship collection reuses this locator. */
	label?: string;
}
function proposalDigest(record: HistoryJournal) {
	return historyDigest(JSON.stringify({
		...record, revision: 1, status: 'prepared',
		participants: record.participants.map(p => ({ ...p, attempted: false, outcome: 'unobserved' }))
	}));
}
export class KnowledgeRecovery {
	constructor(private app: App, private host: KnowledgeRecoveryHost) { }
	private get label() { return this.host.label ?? 'Knowledge'; }
	assertAvailable(owner: KnowledgeOwner, historyOnly = false) {
		const pending = this.host.pending().find(p => (!historyOnly || p.historyParticipant || p.ownerTransition)
			&& (sameOwner(p.owner, owner) || sameOwner(p.resultOwner, owner)));
		requireKnowledge(!pending, 'Review pending ' + this.label + ' operation ' + pending?.operationId + ' before changing this owner.');
	}
	private async finish(p: KnowledgePending) {
		await this.host.setPending(this.host.pending().filter(other => other.operationId !== p.operationId));
	}
	private locate(p: KnowledgePending) {
		validateHistoryOwner(p.owner); validateHistoryOwner(p.resultOwner);
		requireKnowledge(historyId(p.operationId, 'operation') && historyDigestValid(p.digest) && (p.receiptDigest === null || historyDigestValid(p.receiptDigest))
			&& historyDigestValid(p.configuration) && Array.isArray(p.folders) && p.folders.length >= 1 && p.folders.length <= 2
			&& p.folders.every(folder => historyPath(folder)) && typeof p.authorized === 'boolean' && typeof p.freshFolder === 'boolean',
			'Invalid ' + this.label + ' recovery locator. Review the saved operation.');
		const files = p.folders.map(folder => this.app.vault.getAbstractFileByPath(folder + '/transactions/' + p.operationId + '.json')).filter(Boolean);
		requireKnowledge(files.length <= 1 && (!files.length || files[0] instanceof TFile), 'Ambiguous ' + this.label + ' recovery journal.');
		return files[0] instanceof TFile ? files[0] : undefined;
	}
	private protocol(operationId: string, io: HistoryTransactionIO) {
		return new LoreHistoryTransactions(this.app.vault, io, async receipt => {
			const receiptDigest = await historyDigest(JSON.stringify(receipt));
			await this.host.setPending(this.host.pending().map(p => p.operationId === operationId
				? { ...p, receiptDigest, terminalStatus: receipt.status } : p));
		});
	}
	private async clearFreshFolder(p: KnowledgePending, file?: TFile) {
		if (!p.freshFolder) return;
		const folder = this.app.vault.getAbstractFileByPath(p.folders[0]!);
		if (!folder) return;
		requireKnowledge(folder instanceof TFolder && folder.children.every(entry => entry instanceof TFolder && entry.name === 'transactions'
			&& entry.children.every(child => child === file)), 'First-use ' + this.label + ' folder contains other data. Inspect it before releasing the locator.');
		await trashVaultEntry(this.app, folder);
	}
	/** Caller holds the common project configuration barrier, including for a combined History operation. */
	async execute(folder: string, journal: HistoryJournal, io: HistoryTransactionIO, current: () => boolean, freshFolder = false) {
		this.assertAvailable(journal.owner);
		const move = journal.participants.find(p => p.kind === 'rename' && p.path === folder);
		const event = journal.participants.find(p => p.kind === 'file' && p.role === 'event');
		const pending: KnowledgePending = {
			operationId: journal.operationId, owner: journal.owner, resultOwner: journal.resultOwner ?? journal.owner,
			folders: [...new Set([folder, ...(move?.kind === 'rename' ? [move.to] : [])])], digest: await proposalDigest(journal), receiptDigest: null, terminalStatus: null,
			ownerTransition: journal.action === 'owner-transition',
			historyParticipant: journal.participants.some(p => p.kind === 'file' && (p.role === 'history' || p.role === 'lore')), authorized: false, freshFolder, eventPath: event?.path ?? null, configuration: await historyDigest(configurationKey(this.host.configuration()))
		};
		let rolledBackReceipt: string | undefined;
		const prior = this.locate(pending);
		if (prior) {
			rolledBackReceipt = await this.app.vault.read(prior);
			const record = parseHistoryTransaction(rolledBackReceipt);
			requireKnowledge(journal.action === 'knowledge-event' && 'receipt' in record && record.status === 'rolled-back'
				&& record.operationId === journal.operationId && record.action === journal.action && sameOwner(record.owner, journal.owner)
				&& record.eventId === journal.eventId && record.configurationIdentity === await historyDigest(journal.configurationIdentity)
				&& JSON.stringify(record.stateIds) === JSON.stringify(journal.stateIds)
				&& JSON.stringify(record.receipt) === JSON.stringify(await historyParticipantReceipts(journal.participants)),
				'Review the original operation before retrying.');
			pending.receiptDigest = await historyDigest(JSON.stringify(record));
			pending.terminalStatus = 'rolled-back';
		}
		requireKnowledge(current() && (!freshFolder || !this.app.vault.getAbstractFileByPath(folder)), this.label + ' changed before reserving publication.');
		await this.host.setPending([...this.host.pending(), pending]);
		const protocol = this.protocol(pending.operationId, io);
		try {
			requireKnowledge(current() && (!freshFolder || !this.app.vault.getAbstractFileByPath(folder)), this.label + ' destination changed after reservation.');
			if (freshFolder) {
				await this.app.vault.createFolder(folder);
				const created = this.app.vault.getAbstractFileByPath(folder);
				requireKnowledge(created instanceof TFolder && !created.children.length && created.parent?.children.filter(f => f.name.toLowerCase() === created.name.toLowerCase()).length === 1,
					this.label + ' destination became occupied.');
			}
			await protocol.execute(folder, journal, current, () => this.host.setPending(this.host.pending().map(p =>
				p.operationId === pending.operationId ? { ...p, authorized: true, terminalStatus:null, receiptDigest:null } : p)), rolledBackReceipt);
		} catch (error) {
			const file = this.locate(pending);
			if (file) {
				const record = parseHistoryTransaction(await this.app.vault.read(file));
				if ('receipt' in record && record.status === 'rolled-back' && record.operationId === pending.operationId
					&& await historyDigest(JSON.stringify(record)) === this.host.pending().find(p => p.operationId === pending.operationId)?.receiptDigest) {
					await this.clearFreshFolder(pending, file); await this.finish(pending);
				}
			}
			throw error;
		}
		await this.finish(pending);
	}
	async describe(p: KnowledgePending) {
		const file = this.locate(p);
		if (!file) return 'Reserved journal folder: ' + p.folders.join(' or ');
		const record = parseHistoryTransaction(await this.app.vault.read(file));
		const participants = 'receipt' in record ? record.receipt : record.participants;
		return record.status + ' / ' + participants.map(entry => entry.path).join(', ');
	}
	async recover(id: string, choice: 'rollback' | 'complete', io: HistoryTransactionIO, current: () => boolean) {
		const pending = this.host.pending().find(p => p.operationId === id);
		requireKnowledge(pending && current(), 'Pending ' + this.label + ' operation or scope changed.');
		const file = this.locate(pending);
		const configuration = this.host.configuration(), key = configurationKey(configuration);
		const sameConfiguration = await historyDigest(key) === pending.configuration || await historyDigest(configuration) === pending.configuration;
		if (!file) {
			requireKnowledge(choice === 'rollback' && (!pending.authorized || pending.freshFolder && pending.terminalStatus === 'rolled-back'
				&& !this.app.vault.getAbstractFileByPath(pending.folders[0]!)) && sameConfiguration,
				'Missing authorized ' + this.label + ' journal. Restore its exact journal before recovery.');
			// A crash before journal publication cannot have touched a participant. An occupied unclaimed directory remains a visible collision.
			await this.finish(pending); return;
		}
		const bytes = await this.app.vault.read(file), record = parseHistoryTransaction(bytes);
		requireKnowledge(record.operationId === id && (sameOwner(record.owner, pending.owner) || sameOwner(record.owner, pending.resultOwner)), 'Foreign recovery journal.');
		if ('participants' in record) {
			requireKnowledge(pending.authorized || choice === 'rollback' && !record.participants.some(p => p.attempted), this.label + ' publication was never authorized.');
			requireKnowledge(await proposalDigest(record) === pending.digest, this.label + ' operation changed. Review retained data.');
			if (choice === 'complete' && record.action === 'knowledge-event')
				for (const p of record.participants) requireKnowledge(await io.observe(p) === 'after', 'The Event draft no longer has a live selection guard. Roll back its partial writes and review the draft.');
			const cfg = record.participants.find(p => p.kind === 'configuration');
			// A move authenticates both durable owner configurations in the proposal.
			const moveMatches = record.action === 'owner-transition' && cfg && [cfg.before, cfg.after].some(bytes => {
				const settings = JSON.parse(bytes) as Record<string, unknown>;
				return Array.isArray(settings.projects) && Array.isArray(settings.series)
					&& configurationKey(JSON.stringify([settings.projects, settings.series, settings.activeProjectId])) === key;
			});
			// An older Event journal retains the exact pre-reload representation that its locator hashed.
			const legacy = record.action !== 'owner-transition' && await historyDigest(record.configurationIdentity) === pending.configuration
				&& configurationKey(record.configurationIdentity) === key;
			requireKnowledge(sameConfiguration || legacy || moveMatches, this.label + ' operation or owner configuration changed. Review retained data.');
			const recover = (guard: () => boolean) => this.protocol(id, io).recover(file.path, choice, () => guard() && current(), journal => JSON.stringify(journal) === JSON.stringify(record));
			if (record.action === 'owner-transition' && this.host.configurationRecovery) await this.host.configurationRecovery(record, recover);
			else await recover(current);
		}
		const final = parseHistoryTransaction(await this.app.vault.read(file));
		requireKnowledge('receipt' in final, this.label + ' recovery is still pending.');
		requireKnowledge(final.operationId === pending.operationId && await historyDigest(JSON.stringify(final)) === this.host.pending().find(p => p.operationId === id)?.receiptDigest, this.label + ' recovery receipt changed.');
		if (final.status === 'rolled-back') await this.clearFreshFolder(pending, file);
		await this.finish(pending);
	}
}
