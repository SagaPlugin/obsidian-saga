import { ButtonComponent, FuzzySuggestModal, Modal, Notice, prepareFuzzySearch, Setting, sortSearchResults, TFile, TFolder } from 'obsidian';
import type { App, FuzzyMatch, TAbstractFile } from 'obsidian';
import { buildSnapshotMetadata, snapshotDiscoveryResults } from './snapshot-discovery';
import type { SnapshotMetadata } from './snapshot-discovery';
import type { Snapshots } from './snapshots';
import { snapshotDate, snapshotLabel } from './snapshot-paths';
import type { SnapshotScope } from '../core/projects';
import { confirmActionWithOption } from '../shared/confirm-action';
import { SNAPSHOT_STORE_ROOT, type SnapshotPackage } from './snapshot-store';

/** A protected package in the restore picker. Unavailable packages are listed with their path, never restorable. */
export interface SnapshotPackageChoice { package: SnapshotPackage; name: string; path: string; text: string }
type RestoreChoice = SnapshotMetadata<TAbstractFile> | SnapshotPackageChoice;
const isPackageChoice = (entry: RestoreChoice): entry is SnapshotPackageChoice => 'package' in entry;

const SCOPE_NAMES = { scene: 'scene', file: 'file', folder: 'folder', manuscript: 'whole manuscript' } as const;
const lastSegment = (path: string) => path.replace(/\/+$/u, '').split('/').pop() ?? '';
/**
 * The manifest, not the payload name, names a package: its captured item, label, scope and local capture time. A
 * later label edit changes only the manifest, so the picker follows it; the payload name is the secondary line.
 */
export function packageChoice(pkg: SnapshotPackage): SnapshotPackageChoice {
	const manifest = pkg.manifest;
	if (pkg.status === 'unavailable' || !manifest) {
		return { package: pkg, name: manifest?.payload.name ?? pkg.captureId, path: pkg.path, text: `Unavailable snapshot · ${pkg.path}` };
	}
	const time = new Date(manifest.capturedAt);
	const two = (value: number) => String(value).padStart(2, '0');
	const stamp = `${time.getFullYear()}-${two(time.getMonth() + 1)}-${two(time.getDate())} ${two(time.getHours())}:${two(time.getMinutes())}`;
	const item = manifest.scope === 'manuscript' ? lastSegment(manifest.manuscriptRoot) || 'Vault' : lastSegment(manifest.origin).replace(/\.md$/iu, '');
	const label = manifest.label ? ` — ${manifest.label}` : '';
	return { package: pkg, name: manifest.payload.name, path: pkg.path, text: `${item}${label} · ${SCOPE_NAMES[manifest.scope]} · ${stamp}` };
}

const normalizedRoot = (path: string) => path.replace(/^\/+|\/+$/gu, '');

export class CreateSnapshotModal extends Modal {
	private label = '';
	private targets: TAbstractFile[];
	/** Several targets (a Binder multi-selection) each get their own snapshot with the same label. */
	constructor(app: App, private snapshots: Snapshots, target: TAbstractFile | TAbstractFile[], private snapshotScope: SnapshotScope) {
		super(app);
		this.targets = Array.isArray(target) ? target : [target];
	}

	onOpen(): void {
		const multiple = this.targets.length > 1;
		this.titleEl.setText(multiple ? `Create ${this.targets.length} snapshots` : 'Create snapshot');
		const whole = !multiple && this.targets[0] instanceof TFolder
			&& normalizedRoot(this.targets[0].path) === normalizedRoot(this.snapshotScope.manuscriptRoot);
		this.contentEl.createEl('p', { text: whole
			? 'Save a copy of the whole manuscript: every scene and folder, including any hidden by a Narrative lens or outside the current selection.'
			: `Save ${multiple ? 'a separate copy of each selected item' : 'a copy'}.` });
		this.contentEl.createEl('p', { cls: 'setting-item-description', text: 'Snapshots are kept in a hidden folder of this vault, where renames and link updates cannot change them.' });
		const preview = this.contentEl.createEl('p', { cls: 'saga-snapshot-preview' });
		const updatePreview = () => {
			const first = this.targets[0];
			if (!first) return;
			const name = first instanceof TFile ? first.basename : first.name || this.app.vault.getName();
			const extension = first instanceof TFile && first.extension ? '.' + first.extension : '';
			const label = snapshotLabel(this.label);
			const others = this.targets.length - 1;
			preview.setText(`${name}_${snapshotDate()}${label ? '_' + label : ''}${extension}${others ? ` and ${others} more` : ''}`);
		};
		updatePreview();
		let submitting = false;
		const submit = async () => {
			if (submitting) return;
			submitting = true;
			create.setDisabled(true);
			const progress = new Notice(multiple ? 'Creating snapshots…' : 'Creating snapshot…', 0);
			const failures: string[] = [];
			let lastPath = '';
			try {
				for (const target of this.targets) {
					try {
						const created = await this.snapshots.create(target, this.snapshotScope, this.label);
						lastPath = created.manifest?.payload.name ?? created.path;
					} catch (error) {
						if (!multiple) throw error;
						console.error(`[Saga] Could not snapshot ${target.path}.`, error);
						failures.push(target.name);
					}
				}
				if (!multiple) new Notice(`Snapshot created: ${lastPath}`);
				else if (failures.length) new Notice(`Created ${this.targets.length - failures.length} of ${this.targets.length} snapshots. Failed: ${failures.join(', ')}`);
				else new Notice(`Created ${this.targets.length} snapshots.`);
				this.close();
			} catch (error) {
				new Notice(error instanceof Error ? error.message : 'Could not create snapshot.');
			} finally {
				progress.hide();
				submitting = false;
				create.setDisabled(false);
			}
		};
		new Setting(this.contentEl).setName('Additional text').setDesc('Optional text after the date. The preview shows the resulting name.').addText(input => {
			input.setPlaceholder('Optional description').onChange(value => { this.label = value; updatePreview(); });
			input.inputEl.addEventListener('keydown', event => {
				if (event.key === 'Enter') { event.preventDefault(); void submit(); }
			});
		});
		const buttons = this.contentEl.createDiv({ cls: 'modal-button-container' });
		new ButtonComponent(buttons).setButtonText('Cancel').onClick(() => this.close());
		const create = new ButtonComponent(buttons).setButtonText(multiple ? 'Create snapshots' : 'Create snapshot').setCta().onClick(() => { void submit(); });
	}
	onClose(): void { this.contentEl.empty(); }
}

/**
 * Protected packages first (newest first, every one listed), then legacy in-vault snapshots with their existing
 * suggestions and fuzzy search. The snapshot scope is a project scope; a path string is the legacy-only form.
 */
export class RestoreSnapshotModal extends FuzzySuggestModal<RestoreChoice> {
	private constructor(
		app: App,
		private snapshots: Snapshots,
		private target: TAbstractFile,
		private snapshotScope: SnapshotScope,
		private onRestored: () => Promise<void>,
		private snapshotsList: SnapshotMetadata<TAbstractFile>[],
		private packages: SnapshotPackageChoice[] = [],
	) {
		super(app);
		const total = this.snapshotsList.length + this.packages.length;
		this.setPlaceholder(total
			? `Search all ${total} eligible snapshots…`
			: 'No eligible snapshots for this item');
		this.emptyStateText = total
			? 'No snapshots found. Type to search the complete eligible archive.'
			: 'No eligible snapshots found.';
		this.setInstructions([{ command: '↑↓', purpose: 'Choose snapshot' }, { command: '↵', purpose: 'Review the restore' }, { command: 'esc', purpose: 'Cancel' }]);
	}

	static async openFor(
		app: App,
		snapshots: Snapshots,
		target: TAbstractFile,
		scope: SnapshotScope,
		onRestored: () => Promise<void>,
	): Promise<void> {
		const eligible = snapshots.list(scope, target);
		const candidates = await Promise.all(eligible.map(async item => {
			let createdTime = item instanceof TFile ? item.stat.ctime : 0;
			if (!(item instanceof TFile)) {
				try { createdTime = (await app.vault.adapter.stat(item.path))?.ctime ?? 0; }
				catch { /* Filename date and collision suffix remain deterministic fallbacks. */ }
			}
			return { item, path: item.path, name: item.name, createdTime };
		}));
		const extension = target instanceof TFile ? target.extension : '';
		const sourceName = target.name || app.vault.getName();
		const metadata = buildSnapshotMetadata(candidates, sourceName, extension);
		let packages: SnapshotPackageChoice[] = [];
		try { packages = (await snapshots.listPackages(scope, target)).map(packageChoice); }
		catch (error) {
			console.error('[Saga] The protected snapshot store could not be listed.', error);
			new Notice(`Snapshots in ${SNAPSHOT_STORE_ROOT} could not be listed. Older snapshots are still shown.`);
		}
		new RestoreSnapshotModal(app, snapshots, target, scope, onRestored, metadata, packages).open();
	}

	getItems(): RestoreChoice[] { return [...this.packages, ...this.snapshotsList]; }
	renderSuggestion(match: FuzzyMatch<RestoreChoice>, el: HTMLElement): void {
		super.renderSuggestion(match, el);
		const item = match.item;
		if (isPackageChoice(item) && item.package.manifest && item.package.status !== 'unavailable') el.createDiv({ cls: 'suggestion-note', text: item.name });
	}
	getItemText(entry: RestoreChoice): string { return isPackageChoice(entry) ? entry.text : entry.name; }
	getSuggestions(query: string): FuzzyMatch<RestoreChoice>[] {
		const normalizedQuery = query.trim();
		const search = normalizedQuery ? prepareFuzzySearch(normalizedQuery) : null;
		const matches = new Map<RestoreChoice, FuzzyMatch<RestoreChoice>['match']>();
		const matching = (item: RestoreChoice) => {
			const match = search?.(this.getItemText(item)) ?? null;
			if (match) matches.set(item, match);
			return match !== null;
		};
		const items: RestoreChoice[] = snapshotDiscoveryResults(this.snapshotsList, query, matching);
		if (!normalizedQuery) return [...this.packages, ...items].map(item => ({ item, match: { score: 0, matches: [] } }));
		const results = [...this.packages.filter(matching), ...items].map(item => ({ item, match: matches.get(item)! }));
		sortSearchResults(results);
		return results;
	}
	onChooseItem(entry: RestoreChoice): void {
		if (isPackageChoice(entry) && (entry.package.status === 'unavailable' || !entry.package.manifest)) {
			new Notice(`This snapshot is unavailable${entry.package.issue ? `: ${entry.package.issue}` : '.'} It remains at ${entry.path}.`, 10000);
			return;
		}
		void this.confirmRestore(entry);
	}
	/**
	 * Choosing a result only opens this review (D-08); cancelling it writes nothing and takes no backup. Saving the
	 * current text as a snapshot is the user's choice, unchecked by default (owner decision, 2026-11-30).
	 */
	private async confirmRestore(entry: RestoreChoice): Promise<void> {
		const target = this.target.path && this.target.path !== '/' ? this.target.path : this.app.vault.getName();
		const choice = await confirmActionWithOption(this.app, 'Restore snapshot',
			`Replace the current text of “${target}” with the snapshot “${entry.name}”?`, 'Restore snapshot',
			{ label: 'Save the current text as a snapshot first' });
		if (choice.accepted) await this.restore(isPackageChoice(entry) ? entry.package : entry.item, choice.option);
	}
	private async restore(item: TAbstractFile | SnapshotPackage, keepBackup: boolean): Promise<void> {
		const progress = new Notice('Restoring snapshot…', 0);
		try {
			const backup = await this.snapshots.restore(this.target, item, this.snapshotScope, keepBackup);
			new Notice(!backup ? 'Snapshot restored.' : !backup.startsWith(SNAPSHOT_STORE_ROOT + '/')
				? `Snapshot restored. Previous content saved at ${backup}`
				: keepBackup ? 'Snapshot restored. The previous text was kept as a “before restore” snapshot.'
					: 'Snapshot restored. Its temporary copy could not be deleted, so it was kept as a snapshot.');
			try { await this.onRestored(); }
			catch (error) { console.error('Saga: could not refresh restored manuscript', error); new Notice('Snapshot restored. Reopen the manuscript folder to refresh its view.'); }
		} catch (error) {
			new Notice(error instanceof Error ? error.message : 'Could not restore snapshot.');
		} finally { progress.hide(); }
	}
}
