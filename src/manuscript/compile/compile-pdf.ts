/**
 * PDF: the shared HTML document with print styles, printed by Chromium in a hidden, sandboxed window (Node off,
 * context isolation, JavaScript off, an in-memory session, no navigation or new windows) created through Obsidian's
 * `remote` bridge. The document is generated, written to an owned temporary folder and loaded as a file; it holds
 * no remote reference (images are data URIs, and its CSP blocks the rest). Page size and margins, the running header
 * and page numbers are CSS paged media (`@page` margin boxes), so the title page can stay bare. The window and the
 * temporary folder are released on success, failure and cancel.
 */
import type { CompiledBook } from './compile-model';
import { dataUri, htmlDocument } from './compile-html';
import { runningHeaderText, type CompileOptions } from './compile-options';
import { ExportCancelledError } from './compile-reader';

interface PrintContents {
	loadFile(path: string): Promise<void>;
	printToPDF(options: Record<string, unknown>): Promise<Uint8Array>;
	setWindowOpenHandler(handler: () => { action: 'deny' }): void;
}
interface PrintWindow { webContents: PrintContents; destroy(): void; isDestroyed(): boolean }
type PrintWindowConstructor = new (options: Record<string, unknown>) => PrintWindow;

type Fs = typeof import('node:fs/promises'); type Os = typeof import('node:os'); type Path = typeof import('node:path');
// Lazy access through Obsidian's desktop CommonJS host, as the Atlas does; nothing loads until a PDF is printed.
const nodeModule = (id: string): unknown => require(id);
const fsModule = () => nodeModule('node:fs/promises') as Fs, osModule = () => nodeModule('node:os') as Os, pathModule = () => nodeModule('node:path') as Path;

function printWindow(): PrintWindowConstructor | null {
	return (window as unknown as { electron?: { remote?: { BrowserWindow?: PrintWindowConstructor } } }).electron?.remote?.BrowserWindow ?? null;
}

/** Whether this Obsidian can print a PDF (desktop, with the remote bridge Saga already uses). */
export function pdfAvailable(): boolean {
	try { return printWindow() !== null; } catch { return false; }
}

const cssString = (value: string) => `"${value.replace(/\\/gu, '\\\\').replace(/"/gu, '\\"').replace(/[\r\n]+/gu, ' ')}"`;
const PAGE_HEIGHT = { letter: '11in', a4: '297mm' } as const;

/** Print styles over the shared reading styles: the chosen page, type and paragraph layout. */
export function printCss(book: CompiledBook, options: CompileOptions): string {
	const layout = options.layout, margin = `${layout.margin}in`, font = cssString(layout.font);
	const box = `font-family: ${font}, serif; font-size: ${Math.min(layout.fontSize, 12)}pt; color: #000;`;
	const header = layout.runningHeader ? `@top-right { content: ${cssString(runningHeaderText(book))} counter(page); ${box} }` : '';
	const footer = !layout.runningHeader && layout.pageNumbers ? `@bottom-center { content: counter(page); ${box} }` : '';
	// A cover or title page opens the document without header or number; numbering still counts it.
	const first = (book.cover || book.titlePage) && (header || footer) ? '@page :first { @top-right { content: none; } @bottom-center { content: none; } }' : '';
	return `
@page { size: ${layout.size === 'a4' ? 'A4' : 'letter'}; margin: ${margin}; ${header} ${footer} }
${first}
html, body { background: #fff; color: #000; }
body { margin: 0; font-family: ${font}, serif; font-size: ${layout.fontSize}pt; line-height: ${layout.lineSpacing}; }
main { margin: 0; padding: 0; }
p { text-indent: ${layout.indent}in; margin: 0 0 ${layout.paragraphSpacing}pt; text-align: ${layout.align}; orphans: 2; widows: 2; }
a { color: inherit; text-decoration: none; }
h1, h2, h3, h4, h5, h6 { break-after: avoid; break-inside: avoid; }
.chapter, .part { margin-top: 0; padding-top: 1.5in; }
main > :not(:last-child) { break-after: page; }
${layout.chapterBreaks ? '.chapter.page-break, .chapter-anchor.page-break, .book-body > .part:not(:first-child) { break-before: page; }' : '.chapter, .part { padding-top: 0.5in; }'}
.cover { display: flex; align-items: center; justify-content: center; height: calc(${PAGE_HEIGHT[layout.size]} - 2 * ${margin}); }
.cover img { max-height: 100%; max-width: 100%; }
.title-page { position: relative; height: calc(${PAGE_HEIGHT[layout.size]} - 2 * ${margin}); margin: 0; text-align: center; }
.title-page p { text-align: center; text-indent: 0; }
.title-page .book-title { padding-top: 35%; margin: 0 0 0.5em; font-size: 1.6em; }
.title-page .book-contact { position: absolute; top: 0; left: 0; margin: 0; text-align: left; font-size: 1em; line-height: 1.2; }
.title-page .book-words { position: absolute; top: 0; right: 0; margin: 0; font-size: 1em; line-height: 1.2; }
img { max-width: 100%; height: auto; break-inside: avoid; }
${options.highlights ? 'mark { background: #fff3a3; }' : ''}
`;
}

export async function pdfDocument(book: CompiledBook, options: CompileOptions, signal: AbortSignal): Promise<Uint8Array> {
	const BrowserWindow = printWindow();
	if (!BrowserWindow) throw new Error('PDF export needs the desktop app\'s print support, which is unavailable here.');
	if (signal.aborted) throw new ExportCancelledError();
	const html = htmlDocument(book, { context: { imageSrc: dataUri, separatorText: book.separatorText, separatorSpace: book.separatorSpace },
		contents: false, screen: false, highlights: options.highlights, css: printCss(book, options) });
	const fs = fsModule(), path = pathModule();
	const folder = await fs.mkdtemp(path.join(osModule().tmpdir(), 'saga-export-'));
	let print: PrintWindow | null = null;
	const release = () => { if (print && !print.isDestroyed()) print.destroy(); };
	signal.addEventListener('abort', release, { once: true });
	try {
		const file = path.join(folder, 'book.html');
		await fs.writeFile(file, html, { flag: 'wx' });
		if (signal.aborted) throw new ExportCancelledError();
		print = new BrowserWindow({ show: false, width: 816, height: 1056, webPreferences: {
			sandbox: true, contextIsolation: true, nodeIntegration: false, nodeIntegrationInSubFrames: false, webviewTag: false,
			javascript: false, webSecurity: true, spellcheck: false, backgroundThrottling: false, partition: 'saga-export-print' } });
		print.webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
		await print.webContents.loadFile(file);
		if (signal.aborted) throw new ExportCancelledError();
		const data = await print.webContents.printToPDF({ preferCSSPageSize: true, printBackground: options.highlights, displayHeaderFooter: false,
			generateTaggedPDF: true, generateDocumentOutline: true });
		if (signal.aborted) throw new ExportCancelledError();
		return new Uint8Array(data);
	} catch (error) {
		if (signal.aborted) throw new ExportCancelledError();
		throw error;
	} finally {
		signal.removeEventListener('abort', release);
		release();
		await fs.rm(folder, { recursive: true, force: true });
	}
}
