import { ButtonComponent, FuzzySuggestModal, Modal, Notice, Setting, TFile, type App, type Plugin } from 'obsidian';
import type { SagaProject, SagaSeries } from '../core/projects';
import { localDateKey, type WritingOwner } from './writing-history';
import { parseWritingCsv, writingHistoryCsv, type CsvDateOrder, type ParsedWritingCsv } from './writing-history-csv';
import type { WritingScopeKey } from './writing-history-statistics';
import { writingHistoryReport, type WritingHistoryTracker } from './writing-history-tracker';

const RECENT_DAYS = 31;

class WritingHistoryDiagnosticsModal extends Modal {
	constructor(app: App, private tracker: WritingHistoryTracker) { super(app); }

	onOpen(): void {
		this.setTitle('Writing history diagnostics');
		this.render();
	}

	private render(): void {
		const { contentEl } = this;
		contentEl.empty();
		this.tracker.flushAll();
		const report = writingHistoryReport(this.tracker, RECENT_DAYS);
		const facts: [string, string][] = [
			['Status', report.state],
			['Folder', report.directory],
			['Tracking since', report.trackingSince ? new Date(report.trackingSince).toLocaleString() : 'unknown'],
			['Unsaved or uncompacted journal entries', String(report.pendingJournalEntries)],
			['This session', `${report.session.recordedEntries} recorded, ${report.session.unattributedWindows} outside any manuscript, ${report.session.excludedTransactions} programmatic changes excluded`],
		];
		const list = contentEl.createEl('dl', { cls: 'saga-writing-history-facts' });
		for (const [term, value] of facts) { list.createEl('dt', { text: term }); list.createEl('dd', { text: value }); }
		for (const message of [...report.blockedYears, ...report.errors]) contentEl.createEl('p', { cls: 'mod-warning', text: message });
		contentEl.createEl('h3', { text: `Recorded days (latest ${RECENT_DAYS})` });
		if (!report.rows.length) contentEl.createEl('p', { text: 'No writing recorded yet.' });
		else {
			const table = contentEl.createDiv({ cls: 'saga-writing-history-table' }).createEl('table');
			const head = table.createEl('thead').createEl('tr');
			for (const label of ['Date', 'Project', 'Series', 'Words +', 'Words −', 'Net words', 'Characters +', 'Characters −', 'Net characters']) head.createEl('th', { text: label });
			const body = table.createEl('tbody');
			for (const row of report.rows) {
				const tr = body.createEl('tr');
				for (const value of [row.date, row.projectName, row.seriesName ?? '—', row.wordsAdded, row.wordsRemoved, row.netWords, row.charactersAdded, row.charactersRemoved, row.netCharacters])
					tr.createEl('td', { text: String(value) });
			}
		}
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('Copy as JSON').onClick(() => {
			void navigator.clipboard.writeText(JSON.stringify(writingHistoryReport(this.tracker), null, '\t')).then(
				() => new Notice('Writing history copied.'), () => new Notice('Could not copy writing history.'));
		});
		new ButtonComponent(buttons).setButtonText('Refresh').setCta().onClick(() => this.render());
	}

	onClose(): void { this.contentEl.empty(); }
}

class RestoreWritingHistoryModal extends FuzzySuggestModal<TFile> {
	constructor(app: App, private choose: (file: TFile) => void) {
		super(app);
		this.setPlaceholder('Choose a writing history backup to restore');
	}
	getItems(): TFile[] { return this.app.vault.getFiles().filter(file => file.extension === 'json'); }
	getItemText(file: TFile): string { return file.path; }
	onChooseItem(file: TFile): void { this.choose(file); }
}

class ConfirmRestoreModal extends Modal {
	constructor(app: App, private file: TFile, private confirm: () => Promise<void>) { super(app); }
	onOpen(): void {
		this.setTitle('Restore writing history');
		this.contentEl.createEl('p', { text: `Replace all recorded writing history with ${this.file.path}? The current history is saved to the writing history backups folder first.` });
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
		const restore = new ButtonComponent(buttons).setButtonText('Restore').setWarning().onClick(() => {
			restore.setDisabled(true);
			void this.confirm().finally(() => this.close());
		});
	}
	onClose(): void { this.contentEl.empty(); }
}

function exportName(app: App, now: Date, label: string, extension: 'json' | 'csv'): string {
	const time = `${localDateKey(now)} ${String(now.getHours()).padStart(2, '0')}${String(now.getMinutes()).padStart(2, '0')}`;
	const base = `Saga writing history${label ? ` ${label.replace(/[\\/:*?"<>|#^[\]]/gu, '-')}` : ''} ${time}`;
	let name = `${base}.${extension}`;
	for (let suffix = 2; app.vault.getAbstractFileByPath(name); suffix++) name = `${base} ${suffix}.${extension}`;
	return name;
}

/** What the export and import commands read besides the tracker: project/Series names and today's date. */
export interface WritingHistoryCommandHost {
	tracker: () => WritingHistoryTracker;
	settings: () => { projects: readonly SagaProject[]; series: readonly SagaSeries[]; activeProjectId: string | null };
	today: () => string;
}

/** Flushes open windows and writes one validated JSON backup at the vault root, which Restore reads. */
export async function backUpWritingHistory(app: App, tracker: WritingHistoryTracker): Promise<void> {
	try {
		tracker.flushAll();
		await tracker.store.flush();
		const file = await app.vault.create(exportName(app, new Date(), 'backup', 'json'), tracker.store.exportText());
		new Notice(`Writing history backed up to ${file.path}.`);
	} catch (error) { new Notice(error instanceof Error ? error.message : 'Could not back up writing history.'); }
}

/** Writes a readable CSV of one scope's recorded days at the vault root (the command exports every project). */
export async function exportWritingHistoryCsv(app: App, host: WritingHistoryCommandHost, scope: WritingScopeKey = 'all', label = ''): Promise<void> {
	try {
		const tracker = host.tracker(), store = tracker.store;
		tracker.flushAll();
		await store.flush();
		if (store.state !== 'ready') throw new Error('Writing history is not loaded.');
		const settings = host.settings();
		const csv = writingHistoryCsv(store.live, store.imported, scope, {
			project: id => settings.projects.find(project => project.id === id)?.name ?? store.live.projectNames.get(id) ?? id,
			series: id => settings.series.find(series => series.id === id)?.name ?? store.live.seriesNames.get(id) ?? id,
		});
		const file = await app.vault.create(exportName(app, new Date(), label, 'csv'), csv);
		new Notice(`Writing history exported to ${file.path}.`);
	} catch (error) { new Notice(error instanceof Error ? error.message : 'Could not export writing history.'); }
}

/** Chooses a CSV from the computer (it need not be in the vault) and opens the import dialog for it. */
export function importWritingHistoryCsv(app: App, host: WritingHistoryCommandHost): void {
	const input = createEl('input', { attr: { type: 'file', accept: '.csv,text/csv' } });
	input.addEventListener('change', () => {
		const file = input.files?.[0];
		if (!file) return;
		file.text().then(text => new ImportWritingHistoryModal(app, host, file.name, text).open(), () => new Notice(`Could not read ${file.name}.`));
	});
	input.click();
}

export function ownerOf(settings: ReturnType<WritingHistoryCommandHost['settings']>, projectId: string): WritingOwner | null {
	const project = settings.projects.find(item => item.id === projectId);
	if (!project) return null;
	const series = project.seriesId ? settings.series.find(item => item.id === project.seriesId) ?? null : null;
	return { projectId: project.id, projectName: project.name, seriesId: series?.id ?? null, seriesName: series?.name ?? null };
}

/** Previews another tool's daily totals and adds them to one project's history. */
class ImportWritingHistoryModal extends Modal {
	private projectId: string;
	private order: CsvDateOrder | undefined;

	constructor(app: App, private readonly host: WritingHistoryCommandHost, private readonly source: string, private readonly text: string) {
		super(app);
		const settings = host.settings();
		this.projectId = settings.projects.some(project => project.id === settings.activeProjectId) ? settings.activeProjectId! : settings.projects[0]?.id ?? '';
	}

	onOpen(): void {
		this.setTitle('Import writing history');
		this.contentEl.addClass('saga-wh-import-modal');
		this.render();
	}

	private render(): void {
		const { contentEl } = this, settings = this.host.settings(), store = this.host.tracker().store;
		contentEl.empty();
		let parsed: ParsedWritingCsv;
		try { parsed = parseWritingCsv(this.text, this.host.today(), this.order); }
		catch (error) {
			contentEl.createEl('p', { cls: 'mod-warning', text: `${this.source}: ${error instanceof Error ? error.message : String(error)}` });
			new ButtonComponent(contentEl.createDiv({ cls: 'modal-button-container' })).setButtonText('Close').onClick(() => this.close());
			return;
		}
		contentEl.createEl('p', { cls: 'setting-item-description', text: `Adds the daily totals in ${this.source} (${parsed.wordsColumn}${parsed.charactersColumn ? ` and ${parsed.charactersColumn}` : ''}) to one project's writing history. A positive day counts as added, a negative day as removed. Other columns, such as per-source counts and session targets, are ignored. Days already imported for the project are skipped.` });
		if (!settings.projects.length) { contentEl.createEl('p', { cls: 'mod-warning', text: 'Add a project first.' }); return; }
		new Setting(contentEl).setName('Project').addDropdown(dropdown => {
			for (const project of settings.projects) dropdown.addOption(project.id, project.name);
			dropdown.setValue(this.projectId).onChange(value => { this.projectId = value; this.render(); });
		});
		if (parsed.ambiguous) new Setting(contentEl).setName('Dates').setDesc('Every date in the file reads both ways; choose how to read them.').addDropdown(dropdown => dropdown
			.addOption('mdy', 'Month/day/year').addOption('dmy', 'Day/month/year').setValue(parsed.order)
			.onChange(value => { this.order = value === 'dmy' ? 'dmy' : 'mdy'; this.render(); }));
		const already = store.state === 'ready' ? store.importedDates(this.projectId) : new Set<string>();
		const fresh = parsed.days.filter(day => !already.has(day.date));
		const sum = (field: 'wordsAdded' | 'wordsRemoved') => fresh.reduce((total, day) => total + day.counts[field], 0).toLocaleString();
		const summary = contentEl.createDiv({ cls: 'saga-wh-import-summary' });
		summary.createEl('p', { text: fresh.length
			? `${fresh.length.toLocaleString()} days from ${fresh[0]!.date} to ${fresh.at(-1)!.date}: ${sum('wordsAdded')} words added, ${sum('wordsRemoved')} removed.`
			: 'Nothing new to import.' });
		if (parsed.days.length > fresh.length) summary.createEl('p', { text: `${(parsed.days.length - fresh.length).toLocaleString()} days were already imported for this project and are skipped.` });
		if (parsed.skipped.length) {
			const details = summary.createEl('details');
			details.createEl('summary', { text: `${parsed.skipped.length.toLocaleString()} rows are not imported` });
			details.createEl('p', { cls: 'setting-item-description', text: parsed.skipped.slice(0, 20).map(row => `Line ${row.line}: ${row.reason}`).join(' · ') + (parsed.skipped.length > 20 ? ' …' : '') });
		}
		if (store.state !== 'ready' || store.importsError) summary.createEl('p', { cls: 'mod-warning', text: store.importsError ?? 'Writing history is not loaded.' });
		const buttons = contentEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
		const run = new ButtonComponent(buttons).setButtonText('Import').setCta().setDisabled(!fresh.length || store.state !== 'ready' || !!store.importsError).onClick(() => {
			const owner = ownerOf(settings, this.projectId);
			if (!owner) return;
			run.setDisabled(true);
			store.importDays(owner, fresh, this.source).then(result => {
				new Notice(`Imported ${result.imported.toLocaleString()} days into ${owner.projectName}.${result.backup ? ` The previous history was saved to ${result.backup}.` : ''}`);
				this.close();
			}, error => { run.setDisabled(false); new Notice(error instanceof Error ? error.message : 'Could not import writing history.'); });
		});
	}

	onClose(): void { this.contentEl.empty(); }
}

/** Diagnostics (read-only), backup, CSV export/import and restore commands; the tracker and store are owned by the plugin lifecycle. */
export function registerWritingHistoryCommands(plugin: Plugin, host: WritingHistoryCommandHost) {
	const app = plugin.app, tracker = host.tracker;
	plugin.addCommand({ id: 'show-writing-history-diagnostics', name: 'Show writing history diagnostics', callback: () => new WritingHistoryDiagnosticsModal(app, tracker()).open() });
	// The stable ID of the original export command; it writes the JSON backup that Restore reads.
	plugin.addCommand({ id: 'export-writing-history', name: 'Back up writing history', callback: () => backUpWritingHistory(app, tracker()) });
	plugin.addCommand({ id: 'export-writing-history-csv', name: 'Export writing history as CSV', callback: () => exportWritingHistoryCsv(app, host) });
	plugin.addCommand({ id: 'import-writing-history-csv', name: 'Import writing history from CSV', callback: () => importWritingHistoryCsv(app, host) });
	plugin.addCommand({ id: 'restore-writing-history', name: 'Restore writing history from backup', callback: () => {
		new RestoreWritingHistoryModal(app, file => new ConfirmRestoreModal(app, file, async () => {
			try {
				tracker().flushAll();
				const safety = await tracker().store.restore(await app.vault.read(file));
				new Notice(`Writing history restored. The previous history was saved to ${safety}.`);
			} catch (error) { new Notice(error instanceof Error ? error.message : 'Could not restore writing history.'); }
		}).open()).open();
	} });
}
