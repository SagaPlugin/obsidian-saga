import { TFile, TFolder, type App, type TAbstractFile } from 'obsidian';
import { configuredPathContains } from '../../core/projects';
import type { LoreApplicabilityPreparation } from '../lore-preparation';

/** Public Obsidian API does not expose core Templates configuration or enabled state. */
export class LoreTemplateAccess {
	constructor(private app: App, private configuredFolder: () => string | null, private preparation?: LoreApplicabilityPreparation) {}

	availability(): { folder: TFolder | null; message: string | null } {
		const path = this.configuredFolder();
		if (!path) return { folder: null, message: 'No Templates folder is configured in Saga. This note will be created without a template.' };
		const item = path === '/' ? this.app.vault.getRoot() : this.app.vault.getAbstractFileByPath(path);
		if (!(item instanceof TFolder)) return { folder: null, message: 'The configured Templates folder is unavailable. This note will be created without a template.' };
		return { folder: item, message: null };
	}

	list(loadedFiles?: readonly TAbstractFile[]): TFile[] {
		const folder = this.availability().folder;
		if (!folder) return [];
		if (loadedFiles) {
			return loadedFiles
				.filter((item): item is TFile => item instanceof TFile
					&& item.extension === 'md'
					&& configuredPathContains(folder.path || '/', item.path))
				.sort((a, b) => a.path.localeCompare(b.path));
		}
		const files: TFile[] = [];
		const visit = (item: TFolder) => {
			for (const child of item.children) {
				if (child instanceof TFolder) visit(child);
				else if (child instanceof TFile && child.extension === 'md') files.push(child);
			}
		};
		visit(folder);
		return files.sort((a, b) => a.path.localeCompare(b.path));
	}

	valid(path: string): TFile | null {
		const folder = this.availability().folder;
		const file = this.app.vault.getAbstractFileByPath(path);
		return folder && file instanceof TFile && file.extension === 'md' && configuredPathContains(folder.path || '/', path) ? file : null;
	}

	async read(path: string): Promise<string> {
		const file = this.valid(path);
		if (!file) throw new Error('The selected template is no longer available.');
		return this.preparation ? this.preparation.readAuthoritative(file) : this.app.vault.read(file);
	}
	async capture(path: string, current: () => boolean) {
		const file = this.valid(path);
		if (!file || !this.preparation) throw new Error('Authoritative template capture is unavailable.');
		const folder = this.configuredFolder();
		// Creation publishes another file by rename. Keep exact template/path/buffer
		// guards, without invalidating this capture for that unrelated structure edit.
		const capture = await this.preparation.captureForHistory(file, () => current() && this.configuredFolder() === folder && this.valid(path) === file, false);
		return { ...capture, file };
	}
}
