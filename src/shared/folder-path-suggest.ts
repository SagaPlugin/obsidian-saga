import { AbstractInputSuggest, Notice, prepareFuzzySearch, TFolder, type App, type Setting, type TAbstractFile } from 'obsidian';

/** Saga's shared searchable vault-folder picker (Settings, its folder dialogs and the Binder HTML export). */

export function displayFolderPath(path: string): string {
	return path === '/' ? 'Vault Root (/)' : path;
}

export function loadedFolders(app: App, loaded: readonly TAbstractFile[] = app.vault.getAllLoadedFiles()): TFolder[] {
	return [
		app.vault.getRoot(),
		...loaded
			.filter((file): file is TFolder => file instanceof TFolder && !!file.path)
			.sort((left, right) => left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' })),
	];
}

export function addFolderPathInput(
	setting: Setting,
	app: App,
	value: string,
	onPick: (path: string) => Promise<void>,
	folders?: readonly TFolder[],
): void {
	setting.addText(text => {
		text.setValue(value).setPlaceholder('Search folders…');
		text.inputEl.addClass('saga-folder-path-input');
		new FolderPathSuggest(app, text.inputEl, value, onPick, folders);
	});
}

class FolderPathSuggest extends AbstractInputSuggest<TFolder> {
	private folders: readonly TFolder[];
	private committedValue: string;

	constructor(app: App, input: HTMLInputElement, value: string, private onPick: (path: string) => Promise<void>, folders?: readonly TFolder[]) {
		super(app, input);
		this.committedValue = value;
		this.folders = folders ?? loadedFolders(app);
		input.addEventListener('blur', () => {
			input.ownerDocument.defaultView?.setTimeout(() => {
				if (input.isConnected) this.setValue(this.committedValue);
			}, 0);
		});
	}

	protected getSuggestions(query: string): TFolder[] {
		const normalized = query.trim();
		if (!normalized) return [...this.folders];
		const search = prepareFuzzySearch(normalized);
		return this.folders.filter(folder => search(displayFolderPath(folder.path || '/')));
	}

	renderSuggestion(folder: TFolder, el: HTMLElement): void {
		el.setText(displayFolderPath(folder.path || '/'));
	}

	selectSuggestion(folder: TFolder): void {
		const path = folder.path || '/';
		this.committedValue = path;
		this.setValue(path);
		this.close();
		void this.onPick(path).catch(error => {
			new Notice(error instanceof Error ? error.message : 'Could not select folder.');
		});
	}
}
