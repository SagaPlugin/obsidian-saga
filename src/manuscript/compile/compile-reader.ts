/**
 * The export reader. It uses the same text sources as the document snapshot boundary (`LoreLinkDocuments.snapshot`)
 * but not its write refusals: the `SceneDocuments` session text for stacked scenes, native view data for open notes,
 * and the vault for closed notes. Export only reads, so a note open both natively and in the stack, or shown in
 * snapshot review, is accepted while its copies agree. Only disagreeing unsaved copies or an unreadable file refuse,
 * naming the scene. Each scene is captured once with bounded concurrency; nothing is saved, flushed, mounted or
 * resolved. Text edited after capture belongs to the next export.
 */
import { MarkdownView, TFile, type App } from 'obsidian';
import type { SceneDocuments } from '../scene-documents';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { binderCoreTitle } from '../../binder/binder-items';

export const EXPORT_READ_CONCURRENCY = 8;
/** How long export waits for a scene that is still opening in the stack. */
const LOADING_WAIT_MS = 2000;

export class ExportReadError extends Error {
	constructor(readonly path: string, message: string) { super(message); this.name = 'ExportReadError'; }
}

export class ExportCancelledError extends Error {
	constructor() { super('The export was cancelled.'); this.name = 'AbortError'; }
}

export interface CapturedText { readonly file: TFile; readonly path: string; readonly title: string; readonly content: string }

export interface CaptureOptions {
	readonly signal?: AbortSignal;
	readonly progress?: (done: number, total: number) => void;
}

const sceneName = (file: TFile) => binderCoreTitle(file.name, false, file.extension) || file.basename;
const body = (text: string) => splitFrontmatter(text).body.replace(/\r\n?/gu, '\n');

/** Open native Markdown views by file, looked up once per capture rather than per scene. */
function nativeViews(app: App): Map<TFile, MarkdownView[]> {
	const views = new Map<TFile, MarkdownView[]>();
	for (const leaf of app.workspace.getLeavesOfType('markdown')) {
		const view = leaf.view;
		if (!(view instanceof MarkdownView) || !view.file) continue;
		const list = views.get(view.file) ?? [];
		list.push(view);
		views.set(view.file, list);
	}
	return views;
}

async function settle(documents: SceneDocuments, file: TFile, signal?: AbortSignal): Promise<void> {
	if (!documents.isLoading(file)) return;
	let timer = 0;
	await Promise.race([documents.whenLoaded(file), new Promise<void>(resolve => { timer = window.setTimeout(resolve, LOADING_WAIT_MS); })]);
	window.clearTimeout(timer);
	if (signal?.aborted) throw new ExportCancelledError();
}

/** The current text of one note, from the source an author is looking at. */
export async function captureText(app: App, documents: SceneDocuments, file: TFile, views: Map<TFile, MarkdownView[]>, signal?: AbortSignal): Promise<CapturedText> {
	const path = file.path, name = sceneName(file);
	await settle(documents, file, signal);
	let stored: string;
	try { stored = await app.vault.read(file); }
	catch (error) {
		throw new ExportReadError(path, `Could not read "${name}"${error instanceof Error && error.message ? ` (${error.message})` : ''}. Nothing was exported.`);
	}
	if (signal?.aborted) throw new ExportCancelledError();
	if (file.path !== path || app.vault.getAbstractFileByPath(path) !== file) throw new ExportReadError(path, `"${name}" moved while it was being read. Export again.`);
	const scene = documents.get(file);
	let content: string;
	if (scene) {
		try { content = scene.fullContent(stored); }
		catch { throw new ExportReadError(path, `"${name}" changed on disk while it is open in the manuscript. Wait for it to synchronize, then export again.`); }
	} else content = views.get(file)?.[0]?.getViewData() ?? stored;
	const expected = body(content);
	if ((views.get(file) ?? []).some(view => body(view.getViewData()) !== expected))
		throw new ExportReadError(path, `"${name}" is open in more than one editor with different unsaved text. Save or close one copy, then export again.`);
	return { file, path, title: name, content };
}

/** Capture every file once, in order, with bounded concurrency. The first failure stops the capture. */
export async function captureTexts(app: App, documents: SceneDocuments, files: readonly TFile[], options: CaptureOptions = {}): Promise<CapturedText[]> {
	const views = nativeViews(app);
	const results: (CapturedText | null)[] = files.map(() => null);
	let next = 0, done = 0;
	const state: { failure: Error | null } = { failure: null };
	const worker = async () => {
		while (state.failure === null && next < files.length) {
			if (options.signal?.aborted) { state.failure = new ExportCancelledError(); return; }
			const index = next++;
			try {
				results[index] = await captureText(app, documents, files[index]!, views, options.signal);
				options.progress?.(++done, files.length);
			} catch (error) { if (state.failure === null) state.failure = error instanceof Error ? error : new Error('A scene could not be read. Nothing was exported.'); }
		}
	};
	await Promise.all(Array.from({ length: Math.min(EXPORT_READ_CONCURRENCY, files.length) }, worker));
	if (state.failure !== null) throw state.failure;
	return results.filter((result): result is CapturedText => result !== null);
}
