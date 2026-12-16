import { Modal, Notice, Platform, Setting } from 'obsidian';
import type SagaPlugin from '../main';
import { archiveRecovery, readRecovery } from './scrivener-destination';
import { commitImport, localImportStorage, plannedStatuses, prepareImport, type ImportResult, type ImportReview } from './scrivener-import';

const reason = (error: unknown) => error instanceof Error ? error.message : String(error);
const plural = (count: number, word: string) => `${count.toLocaleString()} ${word}${count === 1 ? '' : 's'}`;
interface FolderPicker { showOpenDialog(options: { title: string; properties: string[] }): Promise<{ canceled: boolean; filePaths: string[] }> }

/** The native desktop folder picker. A .scriv package is an ordinary folder on Windows. Null when cancelled. */
async function pickProjectFolder(): Promise<string | null> {
	const dialog = (window as Window & { electron?: { remote?: { dialog?: FolderPicker } } }).electron?.remote?.dialog;
	if (!Platform.isDesktopApp || typeof dialog?.showOpenDialog !== 'function') throw new Error('The native folder picker is unavailable.');
	const result = await dialog.showOpenDialog({ title: 'Choose a Scrivener project (.scriv)', properties: ['openDirectory'] });
	return result.canceled ? null : result.filePaths[0] ?? null;
}
/** Titled short list. Long lists collapse and build their rows only when opened. */
function section(el: HTMLElement, title: string, lines: () => string[], options: { warning?: boolean; collapsed?: boolean } = {}) {
	const list = (host: HTMLElement) => { const items = host.createEl('ul'); for (const line of lines()) items.createEl('li', { text: line }); };
	if (!options.collapsed) {
		const block = el.createDiv({ cls: 'saga-scrivener-import-section' });
		block.createEl('strong', { cls: options.warning ? 'mod-warning' : '', text: title });
		list(block);
		return;
	}
	const details = el.createEl('details', { cls: 'saga-scrivener-import-section' });
	details.createEl('summary', { text: title });
	details.addEventListener('toggle', () => { if (details.open && details.childElementCount === 1) list(details); });
}

export function openScrivenerImport(plugin: SagaPlugin, projectId: string) {
	const modal = new ScrivenerImportModal(plugin, projectId);
	modal.start();
}
/** Choose, review once, import. Closing before Import changes nothing; closing during publication lets it finish and report by notice. */
class ScrivenerImportModal extends Modal {
	private controller!: AbortController;
	private committing = false;
	private closed = false;
	constructor(private plugin: SagaPlugin, private projectId: string) { super(plugin.app); }
	start() {
		this.controller = this.plugin.scrivenerImport.open(() => this.close());
		this.modalEl.addClass('saga-scrivener-import');
		this.open();
	}
	onOpen() { this.setTitle('Import Scrivener project'); void this.choose().catch(error => this.refused(error)); }
	private refused(error: unknown) {
		if (this.controller.signal.aborted || this.closed) return;
		const el = this.contentEl; el.empty();
		el.createEl('p', { cls: 'mod-warning', text: reason(error), attr: { role: 'alert' } });
		el.createEl('p', { cls: 'setting-item-description', text: 'Nothing was imported.' });
		new Setting(el).addButton(button => button.setButtonText('Close').onClick(() => this.close()));
	}
	private async choose() {
		const { base, dir } = localImportStorage(this.plugin);
		const receipt = await readRecovery(base, dir);
		if (this.controller.signal.aborted) return;
		if (receipt !== null) { this.recovery(base, dir, receipt); return; }
		let path: string | null;
		try { path = await pickProjectFolder(); }
		catch {
			if (this.controller.signal.aborted) return;
			let value = '';
			new Setting(this.contentEl).setName('Scrivener project folder').setDesc('Enter the path to the .scriv folder.')
				.addText(text => text.setPlaceholder('C:\\Writing\\Novel.scriv').onChange(next => { value = next.trim(); }));
			new Setting(this.contentEl).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
				.addButton(button => button.setButtonText('Review').setCta().onClick(() => { if (value) void this.prepare(value).catch(error => this.refused(error)); }));
			return;
		}
		if (!path) { this.close(); return; }
		await this.prepare(path);
	}
	private recovery(base: string, dir: string, receipt: string) {
		const el = this.contentEl;
		this.setTitle('Review previous Scrivener import');
		el.createEl('p', { text: 'A previous import did not finish cleanly. Its record lists the manuscript paths and scene IDs it intended, the history days and what completed. Files you have since edited are yours: nothing is removed automatically.' });
		section(el, 'Recovery', () => [
			'Missing Writing History days: Import writing history from CSV. Already imported days are never counted twice.',
			'Missing scene cards or Chapter groups: Reconcile planning chapters with manuscript folders.',
			'Another manuscript import needs an eligible empty manuscript root.',
		]);
		section(el, 'Import record', () => receipt.split('\n').filter(Boolean).map(line => {
			try { return JSON.stringify(JSON.parse(line)); } catch { return line; }
		}), { collapsed: true });
		new Setting(el).addButton(button => button.setButtonText('Close').onClick(() => this.close()))
			.addButton(button => button.setButtonText('Archive record').setCta().onClick(async () => {
				try { const path = await archiveRecovery(base, dir, receipt); new Notice('Import record archived at ' + path); this.close(); }
				catch (error) { this.refused(error); }
			}));
	}
	private async prepare(path: string) {
		const signal = this.controller.signal;
		signal.throwIfAborted();
		const el = this.contentEl; el.empty();
		el.createEl('p', { text: 'Reading the manuscript and Writing History…', attr: { role: 'status' } });
		new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()));
		const review = await prepareImport(this.plugin, this.projectId, path, signal);
		if (!signal.aborted && !this.closed) this.renderReview(review);
	}
	private renderReview(review: ImportReview) {
		const { plan } = review, history = plan.history, el = this.contentEl;
		el.empty();
		el.createEl('p', { text: `${plural(plan.scenes.length, 'scene')} in ${plural(plan.folders.length, 'folder')} become ${history.owner.projectName}’s manuscript in ${plan.manuscriptRoot}.` });
		el.createEl('p', { cls: 'setting-item-description', text: plan.source });
		const facts: string[] = [];
		if (review.active !== this.projectId) facts.push('Import makes this book the active project.');
		if (review.destination.rootIdentity === null) facts.push(`Import creates the empty folder ${plan.manuscriptRoot}.`);
		facts.push('Writing History: ' + (history.status === 'missing' ? 'none in this project.' : history.status === 'unusable'
			? 'not usable. ' + (history.issue ?? '') : `${plural(history.days.length, 'valid day')}: ${history.eligible.length} new, ${history.alreadyImported.length} already imported${history.skipped.length ? `, ${plural(history.skipped.length, 'entry')} skipped` : ''}.`));
		const comments = plan.scenes.reduce((count, scene) => count + scene.comments.length, 0);
		if (comments) facts.push(`Comments: ${plural(comments, 'comment')}, each anchored to the same text.`);
		const highlights = plan.scenes.reduce((count, scene) => count + scene.highlights, 0);
		if (highlights) facts.push(`Highlights: ${plural(highlights, 'passage')}, in Saga’s highlight colour.`);
		const stale = review.staleComments.length;
		if (stale) facts.push(`${plural(stale, 'earlier comment')} on deleted notes in ${plan.manuscriptRoot} ${stale === 1 ? 'is' : 'are'} removed, so ${stale === 1 ? 'it cannot' : 'they cannot'} attach to the imported scenes. A copy is kept in Saga’s scrivener-imports folder.`);
		const statuses = statusCounts(plannedStatuses(plan));
		if (statuses.length) {
			const known = new Set(this.plugin.settings.statusDefinitions.map(status => status.name.trim().toLocaleLowerCase()));
			facts.push('Binder statuses: ' + statuses.map(([name, count]) => `${name} on ${plural(count, 'item')}`
				+ (known.has(name.trim().toLocaleLowerCase()) ? '' : ' (added to Saga’s statuses)')).join(', ') + '.');
		}
		const synopses = plan.folders.filter(folder => folder.synopsis).length;
		if (synopses && !review.planning) facts.push(`Folder synopses: ${synopses}, into the empty summaries of their connected Chapter groups.`);
		facts.push('Planning: ' + (review.planning ?? 'one scene card per scene; folders that directly hold scenes get connected Chapter groups.'));
		section(el, 'Import', () => facts);
		if (plan.blockers.length) section(el, `${plural(plan.blockers.length, 'blocker')}: required text is unavailable`,
			() => plan.blockers.map(item => (item.title || item.uuid) + ' — ' + item.message), { warning: true });
		notImported(el, review, []);
		if (history.days.length || history.skipped.length || history.netZeroDates.length) section(el, 'Daily Writing History totals', () => [
			...history.days.map(day => `${day.date}: ${day.counts.wordsAdded - day.counts.wordsRemoved} words, ${day.counts.charactersAdded - day.counts.charactersRemoved} characters${history.alreadyImported.includes(day.date) ? ' (already imported)' : ''}`),
			...history.netZeroDates.map(date => `${date}: changes cancel out; not imported`),
			...history.skipped.map(entry => `Entry ${entry.entry}: ${entry.reason}`)], { collapsed: true });
		section(el, 'Proposed paths and text', () => [...plan.folders.map(folder => folder.path + '/'),
			...plan.scenes.map(scene => scene.path + ' — ' + (scene.markdown?.split('\n---\n', 2)[1]?.slice(0, 160) || '(empty)'))], { collapsed: true });
		el.createEl('p', { cls: 'setting-item-description', text: 'The Scrivener project is only read. Existing files and imported history days are never replaced.' });
		new Setting(el).addButton(button => button.setButtonText('Cancel').onClick(() => this.close()))
			.addButton(button => button.setButtonText('Import').setCta().setDisabled(!!plan.blockers.length).onClick(() => { void this.publish(review); }));
	}
	private async publish(review: ImportReview) {
		if (this.committing) return;
		this.committing = true;
		const el = this.contentEl; el.empty();
		const status = el.createEl('p', { text: 'Importing…', attr: { role: 'status', 'aria-live': 'polite' } });
		el.createEl('p', { cls: 'setting-item-description', text: 'Closing this dialog does not stop the import; a notice reports the outcome.' });
		try {
			const result = await commitImport(this.plugin, review, this.controller.signal, text => status.setText(text));
			if (this.closed) new Notice(summaryNotice(result), result.issues.length ? 0 : 8000);
			else this.renderResult(review, result);
		} catch (error) {
			if (this.closed) new Notice('Scrivener import did not start: ' + reason(error) + ' Nothing was imported.', 0);
			else this.refused(error);
		} finally {
			this.committing = false;
			if (this.closed) this.plugin.scrivenerImport.release(this.controller);
		}
	}
	private renderResult(review: ImportReview, result: ImportResult) {
		const el = this.contentEl; el.empty();
		this.setTitle(result.issues.length ? 'Scrivener import needs review' : result.notes.length ? 'Scrivener import complete with omissions' : 'Scrivener import complete');
		const folders = review.plan.folders.filter(folder => folder.synopsis).length;
		const highlights = review.plan.scenes.reduce((count, scene) => count + scene.highlights, 0);
		section(el, 'Outcome', () => [
			`Manuscript: ${result.manuscript === 'Verified' ? `${plural(result.scenes, 'scene')} and ${plural(result.folders, 'folder')} created and verified.` : result.manuscript}`,
			...result.comments || result.removedComments ? [`Comments: ${plural(result.comments, 'comment')} imported.`
				+ (result.removedComments ? ` ${plural(result.removedComments, 'earlier comment')} on deleted notes removed`
					+ (result.removedCommentsRecord ? `; kept in ${result.removedCommentsRecord}.` : '.') : '')] : [],
			...highlights && result.manuscript === 'Verified' ? [`Highlights: ${plural(highlights, 'passage')} imported.`] : [],
			...result.statuses.length ? ['Binder statuses: ' + result.statuses.map(status => `${status.name} on ${plural(status.items, 'item')}`
				+ (status.added ? ' (added to Saga’s statuses)' : '')).join(', ') + '.'] : [],
			'Writing History: ' + result.history,
			'Planning: ' + result.planning + (folders && result.planning.startsWith('Scene cards') ? ` Folder synopses transferred: ${result.transferredSummaries} of ${folders}.` : ''),
		]);
		if (result.issues.length) section(el, 'Needs attention', () => result.issues, { warning: true });
		notImported(el, review, result.notes);
		if (result.receipt) el.createEl('p', { cls: 'setting-item-description', text: 'Recovery record: ' + result.receipt + '. Import Scrivener project in Book projects reopens it.' });
		new Setting(el).addButton(button => button.setButtonText('Close').setCta().onClick(() => this.close()));
	}
	onClose() {
		this.closed = true; this.contentEl.empty();
		// Publication is never abandoned halfway by Escape; only plugin unload aborts it.
		if (!this.committing) { this.controller.abort(); this.plugin.scrivenerImport.release(this.controller); }
	}
}

function statusCounts(statuses: Map<string, string>): [string, number][] {
	const counts = new Map<string, number>();
	for (const name of statuses.values()) counts.set(name, (counts.get(name) ?? 0) + 1);
	return [...counts];
}
/** Only what really stays behind, one line per kind of omission with the documents it concerns. Nothing when complete. */
function notImported(el: HTMLElement, review: ImportReview, notes: readonly string[]) {
	const grouped = new Map<string, string[]>();
	for (const item of [...review.plan.skipped, ...review.plan.warnings]) {
		const titles = grouped.get(item.message) ?? [];
		titles.push(item.title || 'Untitled');
		grouped.set(item.message, titles);
	}
	const lines = [...notes, ...[...grouped].map(([text, titles]) => `${text} (${titles.length === 1 ? titles[0]
		: `${titles.length} documents: ${titles.slice(0, 5).join(', ')}${titles.length > 5 ? ', …' : ''}`})`)];
	if (lines.length) section(el, `Not imported (${lines.length})`, () => lines, { collapsed: lines.length > 3 });
}

function summaryNotice(result: ImportResult): string {
	const head = result.issues.length ? 'Scrivener import needs review.' : 'Scrivener import complete.';
	return [head, `Manuscript: ${result.manuscript === 'Verified' ? plural(result.scenes, 'scene') + ' verified.' : result.manuscript}`,
		'Writing History: ' + result.history, ...result.issues.slice(0, 3)].join(' ')
		+ (result.receipt ? ' Open Import Scrivener project in Book projects to review the record.' : '');
}
