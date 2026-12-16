/**
 * One export run: resolve the scope, capture every scene and matter note once, parse, build the shared structure,
 * render one format and publish it. Export never saves, flushes, mounts an editor or changes a source note; a scene
 * that cannot be read stops the run with the scene named, and nothing partial is ever published.
 */
import { TFile, type App } from 'obsidian';
import type { SceneDocuments } from '../scene-documents';
import { visibleWords } from '../../shared/markdown-visible-text';
import { binderCoreTitle } from '../../binder/binder-items';
import { containsPath } from '../../snapshots/snapshot-paths';
import { captureTexts, ExportCancelledError, type CapturedText } from './compile-reader';
import { resolveScope, type ExportScope } from './compile-scope';
import { buildBook, parseSources, type CompileSource, type ParsedSource } from './compile-structure';
import { CompileImages } from './compile-images';
import { approximateWords, isRich, type BookDetails, type CompileOptions } from './compile-options';
import { inlineText, type Block, type CompiledBook, type ImageAsset } from './compile-model';
import { dataUri, htmlDocument } from './compile-html';
import { markdownDocument, textDocument } from './compile-text-writers';
import { docxPackage } from './compile-docx';
import { epubPackage } from './compile-epub';
import { pdfDocument } from './compile-pdf';
import { publishFile, type SaveTarget } from './compile-publish';

export type CompileStage = 'reading' | 'rendering' | 'saving';

export interface CompileHost {
	readonly app: App;
	readonly documents: SceneDocuments;
	/** The active project and manuscript root now. */
	current(): { projectId: string | null; root: string | null };
	projectName(projectId: string): string | null;
	coverFile(projectId: string): TFile | null;
	/** Whether a Binder item is cut from the manuscript (manuscript content exclusion); absent means nothing is cut. */
	isCut?(path: string): boolean;
}

/** The host's cut predicate for one resolution. */
export function hostCutPredicate(host: CompileHost): (path: string) => boolean {
	return host.isCut ? path => host.isCut!(path) : () => false;
}

export interface CompileRequest {
	readonly scope: ExportScope;
	readonly wholeBook: boolean;
	readonly options: CompileOptions;
	readonly details: BookDetails;
}

export interface CompileResult { readonly book: CompiledBook; readonly bytes: Uint8Array }

/** Text outputs never load images: a stand-in asset makes the parser emit the textual alternative without a read. */
const TEXT_ONLY_ASSET: ImageAsset = { id: 'text', type: 'png', data: new Uint8Array(0), width: 0, height: 0 };

export interface MatterNotes { readonly front: TFile[]; readonly back: TFile[]; readonly missing: string[]; readonly inside: string[] }

/** The project's matter notes as files; missing paths and notes inside the manuscript are reported, never guessed. */
export function matterNotes(app: App, details: BookDetails, root: string): MatterNotes {
	const missing: string[] = [], inside: string[] = [];
	const files = (paths: readonly string[] | undefined) => (paths ?? []).flatMap(path => {
		const file = app.vault.getAbstractFileByPath(path);
		if (!(file instanceof TFile) || file.extension !== 'md') { missing.push(path); return []; }
		if (containsPath(root, file.path)) { inside.push(path); return []; }
		return [file];
	});
	return { front: files(details.front), back: files(details.back), missing, inside };
}

function blockWords(blocks: readonly Block[]): number {
	let words = 0;
	for (const block of blocks) {
		if (block.t === 'p' || block.t === 'h') words += visibleWords(inlineText(block.inlines)).length;
		else if (block.t === 'quote') words += blockWords(block.blocks);
		else if (block.t === 'list') for (const item of block.items) words += blockWords(item.blocks);
		else if (block.t === 'code') words += visibleWords(block.text).length;
	}
	return words;
}

const sourceOf = (captured: CapturedText): CompileSource => ({ path: captured.path, title: captured.title, content: captured.content });

/** Capture and build the book; `bytes` come from the requested writer. */
export async function compileBook(host: CompileHost, request: CompileRequest, signal: AbortSignal,
	stage: (stage: CompileStage, detail: string) => void): Promise<CompileResult> {
	const { app } = host, { options, scope } = request;
	const check = () => { if (signal.aborted) throw new ExportCancelledError(); };
	const { files, all, active } = resolveScope(app, scope, request.wholeBook, host.current(), hostCutPredicate(host));
	const useMatter = options.bookMatter;
	const matter = useMatter ? matterNotes(app, request.details, scope.root) : { front: [], back: [], missing: [], inside: [] };
	if (matter.missing.length) throw new Error(`The matter note "${matter.missing[0]}" is missing. Remove it from Book details or restore it.`);
	if (matter.inside.length) throw new Error(`"${matter.inside[0]}" is inside the manuscript, so it cannot also be front or back matter.`);

	stage('reading', `Reading 0 of ${files.length} scenes`);
	const captured = await captureTexts(app, host.documents, [...files, ...matter.front, ...matter.back], {
		signal, progress: (done, total) => stage('reading', `Reading ${Math.min(done, files.length)} of ${files.length} scenes${done > files.length ? ` and ${done - files.length} of ${total - files.length} matter notes` : ''}`),
	});
	check();
	// The scope must still belong to the same project after capture.
	resolveScope(app, scope, request.wholeBook, host.current(), hostCutPredicate(host));

	stage('rendering', 'Preparing the book');
	const rich = isRich(options.format);
	const images = new CompileImages(app);
	try {
		const lookup = (source: string, target: string) => rich ? images.lookup(source, target) : TEXT_ONLY_ASSET;
		const sources = captured.map(sourceOf);
		let { parsed, missing } = await parseSources(sources, lookup, signal);
		if (missing.length) {
			for (const request of missing) { check(); await images.load(request.source, request.target); }
			const again = new Set(missing.map(request => request.source));
			const reparsed = (await parseSources(sources.filter(source => again.has(source.path)), lookup, signal)).parsed;
			parsed = parsed.map(entry => again.has(entry.path) ? reparsed.find(next => next.path === entry.path)! : entry);
		}
		check();
		const scenes = parsed.slice(0, files.length);
		const front: ParsedSource[] = parsed.slice(files.length, files.length + matter.front.length);
		const back: ParsedSource[] = parsed.slice(files.length + matter.front.length);
		const projectName = host.projectName(scope.projectId) ?? binderCoreTitle(scope.root.slice(scope.root.lastIndexOf('/') + 1), true);
		let cover: ImageAsset | null = null;
		const coverWarnings: string[] = [];
		if (rich && request.details.useCover) {
			const file = host.coverFile(scope.projectId);
			cover = file ? await images.file(file) : null;
			if (!cover) coverWarnings.push(file ? 'The project cover could not be converted and was left out.' : 'The project has no usable cover image.');
		}
		// Counted from the exported prose with the metrics word rule, so the parse is not repeated for a long book.
		const wordCount = options.titlePage && options.wordCount ? approximateWords(scenes.reduce((sum, scene) => sum + blockWords(scene.blocks), 0)) : null;
		const book = buildBook({
			root: scope.root, all, active, scenes, front, back, options,
			title: request.details.title?.trim() || projectName,
			author: request.details.author?.trim() ?? '',
			contact: request.details.contact ?? [],
			language: request.details.language?.trim() || 'en',
			wordCount, cover,
		});
		const withCover = coverWarnings.length ? { ...book, warnings: [...book.warnings, ...coverWarnings.map(message => ({ source: 'Cover', message }))] } : book;
		check();
		const bytes = await renderFormat(withCover, options, signal);
		check();
		return { book: withCover, bytes };
	} finally {
		images.dispose();
	}
}

async function renderFormat(book: CompiledBook, options: CompileOptions, signal: AbortSignal): Promise<Uint8Array> {
	const encode = (text: string) => new TextEncoder().encode(text);
	switch (options.format) {
		case 'md': return encode(markdownDocument(book));
		case 'txt': return encode(textDocument(book));
		case 'html': return encode(htmlDocument(book, { context: { imageSrc: dataUri, separatorText: book.separatorText, separatorSpace: book.separatorSpace },
			contents: options.contents, screen: true, highlights: options.highlights }));
		case 'docx': return docxPackage(book, options);
		case 'epub': return epubPackage(book, options);
		case 'pdf': return pdfDocument(book, options, signal);
	}
}

/** Compile, then publish to the confirmed target. */
export async function exportBook(host: CompileHost, request: CompileRequest, target: SaveTarget, signal: AbortSignal,
	stage: (stage: CompileStage, detail: string) => void): Promise<CompiledBook> {
	const { book, bytes } = await compileBook(host, request, signal, stage);
	stage('saving', 'Saving the file');
	await publishFile(target, bytes, signal);
	return book;
}
