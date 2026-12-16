import { FileSystemAdapter, TFile, TFolder, type Vault } from 'obsidian';
import type SagaPlugin from '../main';
import { effectivePlanningRootOf, resolveEffectivePlanningScope, validateProjectRoots, type VaultPathKind } from '../core/projects';
import { ownerOf } from '../writing-history/writing-history-commands';
import { localDateKey } from '../writing-history/writing-history';
import { proposeScrivenerImport, type ScrivenerProposal } from './scrivener-proposal';
import type { ScrivenerHistoryProposal } from './scrivener-history';
import { beginReceipt, inspectDestination, publishManuscript, type ImportReceipt } from './scrivener-destination';

export function localImportStorage(plugin: SagaPlugin) {
	const adapter = plugin.app.vault.adapter;
	if (!(adapter instanceof FileSystemAdapter)) throw new Error('Scrivener import requires a local desktop vault.');
	return { base: adapter.getBasePath(), dir: plugin.manifest.dir ?? plugin.app.vault.configDir + '/plugins/saga' };
}
function pathKind(plugin: SagaPlugin, path: string): VaultPathKind {
	const entry = plugin.app.vault.getAbstractFileByPath(path);
	return entry instanceof TFolder ? 'folder' : entry instanceof TFile ? 'file' : 'missing';
}
function book(plugin: SagaPlugin, projectId: string) {
	const settings = plugin.settings, project = settings.projects.find(p => p.id === projectId);
	const owner = ownerOf(settings, projectId);
	if (!project?.manuscriptRoot || !owner) throw new Error('Configure the book’s Manuscript root before importing.');
	const series = settings.series.find(s => s.id === project.seriesId);
	return { owner, root: project.manuscriptRoot, identity: JSON.stringify([owner, project.manuscriptRoot, project.standaloneLoreRoot,
		series?.loreRoot, effectivePlanningRootOf(settings, projectId), project.planningCanvas]) };
}
function validateBook(plugin: SagaPlugin, projectId: string) {
	const project = plugin.settings.projects.find(p => p.id === projectId);
	const issue = validateProjectRoots(plugin.settings.projects, path => pathKind(plugin, path), plugin.settings.series)
		.find(issue => (issue.projectId === projectId || (!!project?.seriesId && issue.seriesId === project.seriesId))
		&& issue.kind !== 'planningCanvas');
	if (issue) throw new Error(issue.message);
}
/** Planning is optional for a book. Null when its registered Canvas is usable; otherwise why cards cannot follow yet. */
export function planningNote(plugin: SagaPlugin, projectId: string): string | null {
	const scope = resolveEffectivePlanningScope(plugin.settings, projectId, path => pathKind(plugin, path));
	if (scope.status === 'ready') return null;
	if (scope.status === 'missing' || scope.status === 'invalid') return 'Planning needs attention: ' + (scope.message ?? 'its configuration is unusable.')
		+ ' Scene cards and Chapter groups follow once it is resolved.';
	return 'No Planning Canvas is registered for this book. Scene cards and Chapter groups follow when one is registered.';
}
export async function prepareImport(plugin: SagaPlugin, projectId: string, selection: string, signal: AbortSignal) {
	signal.throwIfAborted();
	const selected = book(plugin, projectId), active = plugin.settings.activeProjectId;
	validateBook(plugin, projectId);
	const store = plugin.writingHistory.store;
	const dates = JSON.stringify([...store.importedDates(projectId)].sort());
	const today = localDateKey(new Date());
	const plan = await proposeScrivenerImport(selection, { owner: selected.owner, manuscriptRoot: selected.root, today, history: store });
	const { base, dir } = localImportStorage(plugin);
	const destination = await inspectDestination(base, dir, selected.root, plan.source);
	if (active !== plugin.settings.activeProjectId || selected.identity !== book(plugin, projectId).identity) throw new Error('Book configuration changed. Review again.');
	signal.throwIfAborted();
	// Comments of deleted notes inside the empty root would re-attach to the imported scenes at the same paths.
	const staleComments = plugin.comments.commentsUnder(selected.root, projectId).map(comment => comment.id).sort();
	return { plan, destination, active, identity: selected.identity, dates, today, planning: planningNote(plugin, projectId), staleComments };
}
export type ImportReview = Awaited<ReturnType<typeof prepareImport>>;
export interface ImportResult {
	folders: number; scenes: number; manuscript: string; history: string; planning: string;
	/** Work that did not complete. The recovery record is kept until the author archives it. */
	issues: string[];
	/** Omissions disclosed in the review, such as untransferred folder synopses. */
	notes: string[];
	transferredSummaries: number; receipt?: string;
	/** Imported comments, and each Binder status name with its item count and whether the import added it to Saga. */
	comments: number; statuses: { name: string; items: number; added: boolean }[];
	/** Comments of deleted notes inside the destination root, removed as reviewed. */
	removedComments: number;
	/** Where a clean import that removed comments keeps them. */
	removedCommentsRecord?: string;
}
const message = (error: unknown) => error instanceof Error ? error.message : String(error);
const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? '' : 's'}`;

/** The items' Scrivener statuses, by name, in the reviewed plan. */
export function plannedStatuses(plan: ScrivenerProposal): Map<string, string> {
	const wanted = new Map<string, string>();
	for (const item of [...plan.folders, ...plan.scenes]) if (item.status) wanted.set(item.path, item.status);
	return wanted;
}
/**
 * Each item gets the Binder status with its Scrivener status's name, compared without case. A name Saga lacks is added
 * to the status list once, with the default icon and colour, as **Add status** would. Existing assignments are kept.
 */
async function importStatuses(plugin: SagaPlugin, plan: ScrivenerProposal): Promise<ImportResult['statuses']> {
	const wanted = plannedStatuses(plan);
	if (!wanted.size) return [];
	const settings = plugin.settings, key = (name: string) => name.trim().toLocaleLowerCase();
	const ids = new Map(settings.statusDefinitions.map(status => [key(status.name), status.id]));
	const summary = new Map<string, { name: string; items: number; added: boolean }>();
	for (const name of wanted.values()) {
		const entry = summary.get(key(name)) ?? { name, items: 0, added: false };
		entry.items++;
		if (!ids.has(key(name))) {
			const id = `status-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
			settings.statusDefinitions.push({ id, name, icon: 'tag', color: '#94a3b8' });
			ids.set(key(name), id); entry.added = true;
		}
		summary.set(key(name), entry);
	}
	for (const [path, name] of wanted) {
		const id = ids.get(key(name))!, current = settings.itemStatuses[path] ?? [];
		if (!current.includes(id)) settings.itemStatuses[path] = [...current, id];
	}
	await plugin.saveStatusData();
	plugin.notifyStatusesChanged([...wanted.keys()]);
	return [...summary.values()];
}

export function historyOutcome(history: ScrivenerHistoryProposal): string {
	if (history.status === 'missing') return 'The project has no Writing History.';
	if (history.status === 'unusable') return 'Not transferred: ' + (history.issue ?? 'no usable entries.');
	if (!history.days.length) return 'The project’s Writing History has no days with changes.';
	const already = history.alreadyImported.length;
	return already === 1 ? 'Its one day was already imported.' : `All ${already} days were already imported.`;
}

/** Wait for Obsidian's ordinary external-file events. The deadline restarts with each indexed item; no polling or scans. */
async function waitForVault(vault: Vault, plan: ScrivenerProposal, signal: AbortSignal) {
	const pending = new Set([plan.manuscriptRoot, ...plan.folders.map(item => item.path), ...plan.scenes.map(item => item.path)]);
	await new Promise<void>((resolve, reject) => {
		let timer = 0;
		const finish = (error?: Error) => {
			window.clearTimeout(timer); vault.offref(created); signal.removeEventListener('abort', cancel);
			if (error) reject(error); else resolve();
		};
		const arm = () => {
			window.clearTimeout(timer);
			timer = window.setTimeout(() => finish(new Error('Obsidian has not indexed every imported file. The files are complete; reopen the vault.')), 15000);
		};
		const cancel = () => finish(new Error('Import interrupted.'));
		const created = vault.on('create', file => { if (pending.delete(file.path)) { if (pending.size) arm(); else finish(); } });
		signal.addEventListener('abort', cancel, { once: true });
		for (const path of pending) if (vault.getAbstractFileByPath(path)) pending.delete(path);
		if (signal.aborted) cancel(); else if (!pending.size) finish(); else arm();
	});
}

/**
 * Read once more before writing and compare only what would be imported. From here the reviewed snapshot is written
 * and the Scrivener project is not read again, so later activity in it cannot affect the import.
 */
async function recheck(plugin: SagaPlugin, review: ImportReview, signal: AbortSignal) {
	const { plan } = review;
	const fresh = await prepareImport(plugin, plan.history.owner.projectId, plan.source, signal);
	const blocker = fresh.plan.blockers[0];
	if (blocker) throw new Error(`Saga could not re-read “${blocker.title || 'Untitled'}”: ${blocker.message} Try the import again.`);
	const importedDays = (history: ScrivenerHistoryProposal) => JSON.stringify([history.owner, history.eligible]);
	if (fresh.dates !== review.dates) throw new Error('This book’s imported Writing History changed after the review. Open a new review.');
	if (fresh.plan.fingerprint !== plan.fingerprint || importedDays(fresh.plan.history) !== importedDays(plan.history))
		throw new Error('The text, details or Writing History to import changed after the review. Open a new review.');
	if (JSON.stringify(fresh.staleComments) !== JSON.stringify(review.staleComments) || JSON.stringify(fresh.destination) !== JSON.stringify(review.destination))
		throw new Error('The manuscript folder or its comments changed after the review. Open a new review.');
	return fresh;
}

export async function commitImport(plugin: SagaPlugin, review: ImportReview, signal: AbortSignal, progress: (message: string) => void): Promise<ImportResult> {
	const { plan } = review, projectId = plan.history.owner.projectId, store = plugin.writingHistory.store;
	if (plan.blockers.length) throw new Error('Required manuscript content is unavailable. Resolve the review blockers first.');
	let active = review.active, historyDone = false;
	const initialList = store.importList;
	const check = () => {
		if (signal.aborted) throw new Error('Import interrupted because Saga was unloaded.');
		if (plugin.settings.activeProjectId !== active || book(plugin, projectId).identity !== review.identity || plugin.snapshots.busy) {
			throw new Error('The active book, roots or manuscript operation changed. Review the import again.');
		}
		if (!historyDone && store.importList !== initialList && JSON.stringify([...store.importedDates(projectId)].sort()) !== review.dates)
			throw new Error('Previously imported history days changed. Review again.');
	};
	const synopses = plan.folders.filter(folder => folder.synopsis).length;
	const result: ImportResult = { folders: 0, scenes: 0, manuscript: 'Not published', history: 'Not imported.', planning: 'Not reconciled.',
		issues: [], notes: [], transferredSummaries: 0, comments: 0, statuses: [], removedComments: 0 };
	let receipt: ImportReceipt | undefined, finishBatch: (() => Promise<void>) | undefined, held = false;
	try {
		check(); progress('Rechecking the source, manuscript folder and Writing History…');
		const fresh = await recheck(plugin, review, signal);
		check();
		if (active !== projectId) { await plugin.activateProject(projectId); active = projectId; check(); }
		receipt = await beginReceipt(fresh.destination, plan);
		result.receipt = receipt.path;
		if (review.staleComments.length) {
			// Kept in full in the recovery record, so a mistaken removal can be restored by hand.
			const removed = await plugin.comments.removeComments(new Set(review.staleComments));
			await receipt.append({ phase: 'earlier comments removed', comments: removed });
			result.removedComments = removed.length;
		}
		const paths = new Set(plan.scenes.map(s => s.path));
		plugin.scrivenerImport.setPublishing(true, paths); held = true;
		finishBatch = plugin.planning.beginManuscriptImport(projectId, paths);
		progress('Creating manuscript folders…');
		await publishManuscript(fresh.destination, plan, receipt, check, progress, result);
		result.manuscript = 'Verified';
		try { check(); result.statuses = await importStatuses(plugin, plan); }
		catch (error) { result.issues.push('Binder statuses: ' + message(error) + ' Set them from the Binder’s status menu.'); }
		try {
			check();
			const comments = plan.scenes.flatMap(scene => scene.comments.map(comment => ({ ...comment, path: scene.path })));
			if (comments.length) result.comments = await plugin.comments.addImported(projectId, comments);
		} catch (error) { result.issues.push('Comments: ' + message(error) + ' The scenes are complete; the record lists the intended comments.'); }
		await receipt.append({ phase: 'statuses and comments', statuses: result.statuses, comments: result.comments });
		try {
			check();
			const history = plan.history;
			if (history.eligible.length) {
				progress('Adding reviewed Writing History days…');
				const imported = await store.importDays(history.owner, history.eligible, 'Scrivener project: ' + plan.source.split(/[\\/]/u).pop(), check);
				historyDone = true;
				const already = imported.skipped + history.alreadyImported.length;
				result.history = `${plural(imported.imported, 'new day')} imported` + (already ? `, ${already} already imported.` : '.');
				if (imported.backup) result.history += ' Pre-import backup: ' + imported.backup;
				if (imported.skipped) throw new Error(`${plural(imported.skipped, 'reviewed day')} arrived from another import during publication and were not counted twice.`);
			} else result.history = historyOutcome(history);
			if (history.status === 'unusable') result.notes.push('Writing History was not transferred. Use Import writing history from CSV for missing days.');
		} catch (error) { result.issues.push('Writing History: ' + message(error) + ' Check the book’s imported days, then import any missing days from CSV.'); }
		await receipt.append({ phase: 'history outcome', history: result.history, issues: [...result.issues] });
		progress('Waiting for the Binder and reconciling Planning…');
		await waitForVault(plugin.app.vault, plan, signal);
		// A created root becomes the active manuscript through the ordinary readiness transition.
		await plugin.settleProjectReadiness(); check(); plugin.planning.refresh();
		const settle = finishBatch; finishBatch = undefined;
		const unavailable = planningNote(plugin, projectId);
		if (unavailable) {
			await settle().catch(() => {});
			result.planning = unavailable;
			if (synopses) result.notes.push(`${synopses} folder ${synopses === 1 ? 'synopsis remains' : 'synopses remain'} only in Scrivener: no connected Chapter group.`);
		} else {
			await settle(); check();
			const omissions = await plugin.planning.finishImportedChapters(plan, check);
			result.planning = 'Scene cards and Chapter connections verified.';
			result.transferredSummaries = synopses - omissions.length;
			result.notes.push(...omissions);
		}
	} catch (error) {
		if (!receipt) throw error;
		result.issues.push(message(error));
		if (result.manuscript !== 'Verified') result.manuscript = 'Incomplete. Inspect the recorded paths before importing again into an empty folder.';
		else if (result.planning === 'Not reconciled.') result.issues.push('After resolving the issue, use Reconcile planning chapters with manuscript folders.');
	} finally {
		try {
			// Always end the batch. Its failure is a separate issue only while Planning is registered and Saga is still loaded.
			if (finishBatch) try { await finishBatch(); }
			catch (error) { if (!signal.aborted && !planningNote(plugin, projectId)) result.issues.push('Planning: ' + message(error)); }
			if (receipt) {
				// The import is over by now. A record that cannot be written or removed must not report it as never started.
				try {
					try { await receipt.append({ phase: 'outcome', ...result }); } finally { await receipt.close(); }
					if (!result.issues.length) {
						const kept = await receipt.finish(result.removedComments > 0);
						if (kept) result.removedCommentsRecord = kept;
						delete result.receipt;
					}
				} catch (error) { result.issues.push('The recovery record could not be closed: ' + message(error)); }
			}
		} finally { if (held) plugin.scrivenerImport.setPublishing(false); }
	}
	return result;
}
