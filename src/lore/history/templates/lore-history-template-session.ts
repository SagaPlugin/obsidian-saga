import { Component, TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../../main';
import { LoreTemplateAccess } from '../../creation/lore-template-access';
import { readObsidianPropertyTypes, type LorePropertyTypeRegistry } from '../../types/lore-property-types';
import { buildHistoryTemplateDefaults, clearHistoryTemplateDefaults, readHistoryTemplate } from './lore-history-template';
import { HistoryVaultIO, LoreHistoryTransactions, type HistoryJournal } from '../storage/lore-history-transaction';
import { newHistoryId, requireHistory } from '../lore-history-model';
import type { HistoryConfigurationRow } from '../editing/lore-history-configuration';

/** Template editing has no Lore owner, applicability or archive. Only this
 * explicit session reads its template and the dedicated control-write journal. */
export class TemplateHistorySession extends Component {
	readonly access: LoreTemplateAccess;
	source = '';
	rows: HistoryConfigurationRow[] = [];
	registry: LorePropertyTypeRegistry = new Map();
	pending: Awaited<ReturnType<LoreHistoryTransactions['records']>> = [];
	private configuration: string;
	private path: string;
	private closed = false;
	private guard: () => boolean = () => false;
	private transactions: LoreHistoryTransactions;
	private readonly journalOwner = { kind: 'project' as const, id: 'template-defaults' };
	constructor(readonly plugin: SagaPlugin, readonly file: TFile) {
		super(); this.path = file.path; this.configuration = this.identity();
		this.access = new LoreTemplateAccess(plugin.app, () => plugin.settings.loreTemplateFolder, plugin.lorePreparation);
		this.transactions = new LoreHistoryTransactions(plugin.app.vault, new HistoryVaultIO(plugin.app.vault, plugin.lorePreparation));
	}
	private identity() { return JSON.stringify([this.plugin.settings.loreTemplateFolder, this.plugin.getActiveLoreCatalog()]); }
	current = () => !this.closed && this.configuration === this.identity() && this.file.path === this.path && this.access.valid(this.path) === this.file;
	private folder() {
		const folder = this.plugin.settings.loreTemplateFolder; requireHistory(folder, 'Templates folder unavailable.');
		// These journals use the indexed Vault API. Dot-prefixed directories can
		// exist on disk without a TFolder, so they cannot host this protocol.
		return `${folder === '/' ? '' : `${folder}/`}Saga template history recovery`;
	}
	private catalog() { return this.plugin.getActiveLoreCatalog() ?? { loreTypes: [] }; }
	onload() { this.register(() => { this.closed = true; this.source = ''; this.rows = []; this.pending = []; }); }
	async refresh() {
		requireHistory(this.current(), 'The configured template target changed. Reopen its defaults.');
		// Recovery must remain visible even when a rejected native write left
		// conflicting splits that cannot supply one authoritative configuration.
		this.pending = await this.transactions.records(this.folder(), this.journalOwner);
		const source = await this.plugin.lorePreparation.readAuthoritative(this.file), registry = await readObsidianPropertyTypes(this.plugin.app);
		requireHistory(this.current(), 'Template configuration changed.');
		this.source = source; this.registry = registry;
		this.guard = this.plugin.lorePreparation.guardAuthoritative(this.file, source);
		this.rows = [];
		this.rows = readHistoryTemplate(source, this.catalog(), registry).rows;
	}
	async save(choices: ReadonlyMap<string, boolean>, clear = false) {
		requireHistory(this.current() && this.guard(), 'Template changed. Review its current contents before saving; your choices remain in the dialog.');
		const after = clear ? clearHistoryTemplateDefaults(this.source) : buildHistoryTemplateDefaults(this.source, this.rows, choices, this.catalog(), this.registry);
		readHistoryTemplate(after, this.catalog(), this.registry);
		if (after === this.source) return;
		await this.plugin.loreHistory.templateControlWrite(async () => {
			const registry = await readObsidianPropertyTypes(this.plugin.app);
			requireHistory(JSON.stringify([...registry]) === JSON.stringify([...this.registry]) && this.current() && this.guard(), 'Template property types or content changed.');
			const capture = await this.access.capture(this.path, this.current);
			requireHistory(capture.content === this.source && capture.valid(), 'Template changed before saving.');
			const operationId = newHistoryId('operation');
			const journal: HistoryJournal = { kind: 'saga-lore-history-transaction', schemaVersion: 1, operationId, owner: this.journalOwner, configurationIdentity: this.configuration,
				action: 'template-configure', revision: 1, status: 'prepared', stateIds: [], eventId: null,
				participants: [{ kind: 'file', role: 'template', path: this.path, before: capture.content, nativeBefore: capture.content, after, identity: operationId, attempted: false, outcome: 'unobserved' }] };
			await this.transactions.execute(this.folder(), journal, this.current);
		});
	}
	async recover(path: string, choice: 'rollback' | 'complete') {
		const expected = this.pending.find(entry => entry.path === path);
		requireHistory(this.current() && expected, 'Template recovery target changed.');
		await this.plugin.loreHistory.templateControlWrite(() => this.transactions.recover(path, choice, this.current, journal => journal.action === 'template-configure'
			&& JSON.stringify(journal) === JSON.stringify(expected.record)
			&& journal.owner.kind === this.journalOwner.kind && journal.owner.id === this.journalOwner.id && journal.configurationIdentity === this.configuration
			&& journal.participants.length === 1 && journal.participants.every(p => p.kind === 'file' && p.role === 'template' && p.path === this.path && p.identity === journal.operationId
				&& p.before === p.nativeBefore && this.access.valid(p.path) === this.file && this.plugin.app.vault.getAbstractFileByPath(this.folder()) instanceof TFolder)));
	}
}
