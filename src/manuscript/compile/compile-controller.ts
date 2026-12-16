/**
 * Export (advanced) lifecycle. Owns the open export dialogs: a project switch, a manuscript-root change or plugin
 * unload cancels any run and closes them, releasing their resources. Also offers the shared export reader to quick
 * HTML export.
 */
import { FileSystemAdapter, Notice, type TFile } from 'obsidian';
import { get } from 'svelte/store';
import type SagaPlugin from '../../main';
import { targetFolderPath } from '../../core/store';
import { topLevelBinderPaths } from '../../binder/binder-selection';
import { operationalFolderPaths } from '../../snapshots/snapshot-paths';
import { CompileDialog, type CompileDialogHost } from './compile-dialog';
import { captureTexts, type CapturedText, type CaptureOptions } from './compile-reader';
import { normalizeCompileSettings, type BookDetails, type CompileSettings } from './compile-options';
import { pdfAvailable } from './compile-pdf';

const key = (path: string) => path.replace(/\\/gu, '/').replace(/^\/+|\/+$/gu, '').toLocaleLowerCase();

export class ManuscriptCompile {
	private dialogs = new Set<CompileDialog>();

	constructor(private readonly plugin: SagaPlugin) {}

	start(): void {
		const closeAll = () => this.closeAll();
		window.addEventListener('saga-active-project-changing', closeAll);
		this.plugin.register(() => window.removeEventListener('saga-active-project-changing', closeAll));
		this.plugin.register(targetFolderPath.subscribe(root => {
			for (const dialog of [...this.dialogs]) if (key(root) !== key(dialog.exportScope.root)) dialog.cancelAndClose();
		}));
		this.plugin.register(closeAll);
	}

	closeAll(): void {
		for (const dialog of [...this.dialogs]) dialog.cancelAndClose();
	}

	/** Open the dialog for Binder rows of the active project (the project card's path exports the whole book). */
	open(rows: readonly string[]): void {
		const project = this.plugin.getActiveProject();
		const root = get(targetFolderPath);
		if (!project || !root || this.plugin.getActiveManuscriptRoot() === null) { new Notice('Choose a project with a manuscript folder first.'); return; }
		const scope = { projectId: project.id, root, rows: topLevelBinderPaths(rows.map(row => row === '/' ? root : row)) };
		const dialog = new CompileDialog(this.plugin.app, this.host(), scope, closed => this.dialogs.delete(closed));
		this.dialogs.add(dialog);
		dialog.open();
	}

	/** The shared export reader: current text, refusing an unreadable scene or disagreeing open copies. */
	readTexts(files: readonly TFile[], options?: CaptureOptions): Promise<CapturedText[]> {
		return captureTexts(this.plugin.app, this.plugin.documents, files, options);
	}

	private host(): CompileDialogHost {
		const plugin = this.plugin, app = plugin.app;
		return {
			app,
			documents: plugin.documents,
			current: () => ({ projectId: plugin.getActiveProject()?.id ?? null, root: plugin.getActiveManuscriptRoot() === null ? null : get(targetFolderPath) }),
			projectName: id => plugin.settings.projects.find(project => project.id === id)?.name ?? null,
			coverFile: id => plugin.getProjectCoverFile(id),
			isCut: path => plugin.isManuscriptCut(path),
			compileSettings: () => plugin.settings.compile,
			saveCompileSettings: async update => {
				const next: CompileSettings = normalizeCompileSettings(JSON.parse(JSON.stringify(plugin.settings.compile)));
				update(next);
				plugin.settings.compile = normalizeCompileSettings(next);
				await plugin.saveData(plugin.settings);
			},
			bookDetails: id => plugin.settings.projects.find(project => project.id === id)?.bookDetails,
			saveBookDetails: (id, details: BookDetails | undefined) => plugin.saveProjectBookDetails(id, details),
			vaultGuard: () => {
				const adapter = app.vault.adapter;
				if (!(adapter instanceof FileSystemAdapter)) throw new Error('Export needs the desktop vault.');
				const roots = [
					...plugin.settings.projects.flatMap(project => [project.manuscriptRoot, project.standaloneLoreRoot, project.standalonePlanningRoot,
						...(project.manuscriptRoot ? operationalFolderPaths(project.manuscriptRoot) : [])]),
					...plugin.settings.series.flatMap(series => [series.loreRoot, series.planningRoot]),
				].filter((root): root is string => typeof root === 'string' && root.length > 0);
				return { base: adapter.getBasePath(), configDir: app.vault.configDir, protectedRoots: roots };
			},
			available: format => format !== 'pdf' || pdfAvailable(),
		};
	}
}
