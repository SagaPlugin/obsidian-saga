/**
 * Export options, the immutable built-in presets, vault-wide custom presets and the per-project book details.
 * A preset stores reusable choices only: never book or scene identity, cover paths, book text or destinations.
 */

export type CompileFormat = 'docx' | 'pdf' | 'epub' | 'html' | 'md' | 'txt';
export type ChapterHeadingMode = 'both' | 'number' | 'title' | 'none';
export type SeparatorStyle = 'space' | 'asterisks' | 'hash' | 'custom' | 'none';
export type PageSize = 'letter' | 'a4';

export interface PageLayout {
	size: PageSize;
	/** Every margin, in inches. */
	margin: number;
	font: string;
	/** Points. */
	fontSize: number;
	lineSpacing: number;
	/** Space after each paragraph, in points. */
	paragraphSpacing: number;
	/** First-line indent, in inches. */
	indent: number;
	align: 'left' | 'justify';
	chapterBreaks: boolean;
	pageNumbers: boolean;
	/** `Surname / TITLE / 12` at the top of each page after the title page. */
	runningHeader: boolean;
}

export interface CompileOptions {
	format: CompileFormat;
	chapterHeadings: ChapterHeadingMode;
	chapterLabel: string;
	partHeadings: boolean;
	sceneTitles: boolean;
	separator: SeparatorStyle;
	customSeparator: string;
	titlePage: boolean;
	/** Approximate word count on the title page. */
	wordCount: boolean;
	/** The project's front and back matter notes. */
	bookMatter: boolean;
	/** HTML linked contents list; EPUB visible contents page. */
	contents: boolean;
	/** Highlight colour in rich formats; off keeps the words without the colour. */
	highlights: boolean;
	layout: PageLayout;
}

export interface CompilePreset { readonly id: string; readonly name: string; readonly builtIn: boolean; readonly options: CompileOptions }

/** Vault-wide export memory in plugin settings. Custom presets are user data; the rest is convenience. */
export interface CompileSettings {
	presets: CompilePreset[];
	lastPreset: string;
	/** The last folder chosen in the Save dialog, an OS path; never stored in a preset. */
	lastDirectory: string;
	/** Prefills the author of a project without book details. */
	lastAuthor: string;
}

/** Optional per-project book details (§3.3). Matter notes are vault paths that follow renames. */
export interface BookDetails {
	title?: string;
	author?: string;
	contact?: string[];
	language?: string;
	useCover?: boolean;
	front?: string[];
	back?: string[];
}

export const FORMAT_LABELS: Readonly<Record<CompileFormat, string>> = {
	docx: 'Word document (DOCX)', pdf: 'PDF', epub: 'Ebook (EPUB)', html: 'Web page (HTML)', md: 'Markdown', txt: 'Plain text',
};
export const FORMAT_EXTENSIONS: Readonly<Record<CompileFormat, string>> = { docx: 'docx', pdf: 'pdf', epub: 'epub', html: 'html', md: 'md', txt: 'txt' };

export const isPaged = (format: CompileFormat): boolean => format === 'docx' || format === 'pdf';
export const isRich = (format: CompileFormat): boolean => format === 'docx' || format === 'pdf' || format === 'epub' || format === 'html';

const STANDARD_LAYOUT: PageLayout = {
	size: 'letter', margin: 1, font: 'Times New Roman', fontSize: 12, lineSpacing: 2, paragraphSpacing: 0, indent: 0.5,
	align: 'left', chapterBreaks: true, pageNumbers: true, runningHeader: true,
};

const BASE: CompileOptions = {
	format: 'docx', chapterHeadings: 'both', chapterLabel: 'Chapter', partHeadings: true, sceneTitles: false,
	separator: 'asterisks', customSeparator: '', titlePage: true, wordCount: false, bookMatter: true, contents: true,
	highlights: false, layout: STANDARD_LAYOUT,
};

export const BUILT_IN_PRESETS: readonly CompilePreset[] = [
	{ id: 'standard-manuscript', name: 'Standard manuscript', builtIn: true, options: { ...BASE, format: 'docx', separator: 'hash', wordCount: true, contents: false } },
	{ id: 'reading-copy', name: 'Reading copy', builtIn: true, options: { ...BASE, format: 'pdf', layout: {
		...STANDARD_LAYOUT, font: 'Georgia', fontSize: 11, lineSpacing: 1.4, indent: 0.3, align: 'justify', runningHeader: false } } },
	{ id: 'ebook', name: 'Ebook', builtIn: true, options: { ...BASE, format: 'epub' } },
	{ id: 'clean-manuscript', name: 'Clean manuscript', builtIn: true, options: { ...BASE, format: 'md', titlePage: false, bookMatter: false, contents: false } },
];

export const DEFAULT_COMPILE_SETTINGS: CompileSettings = { presets: [], lastPreset: BUILT_IN_PRESETS[0]!.id, lastDirectory: '', lastAuthor: '' };

const FORMATS: readonly CompileFormat[] = ['docx', 'pdf', 'epub', 'html', 'md', 'txt'];
const HEADINGS: readonly ChapterHeadingMode[] = ['both', 'number', 'title', 'none'];
const SEPARATORS: readonly SeparatorStyle[] = ['space', 'asterisks', 'hash', 'custom', 'none'];

function oneOf<T extends string>(value: unknown, allowed: readonly T[], fallback: T): T {
	return typeof value === 'string' && (allowed as readonly string[]).includes(value) ? value as T : fallback;
}
function bounded(value: unknown, min: number, max: number, fallback: number): number {
	return typeof value === 'number' && Number.isFinite(value) ? Math.min(max, Math.max(min, value)) : fallback;
}
const flag = (value: unknown, fallback: boolean): boolean => typeof value === 'boolean' ? value : fallback;
const text = (value: unknown, fallback: string, max = 200): string => typeof value === 'string' ? value.slice(0, max) : fallback;

/** A stored option set, completed from the defaults and clamped to supported values. */
export function normalizeCompileOptions(value: unknown, fallback: CompileOptions = BASE): CompileOptions {
	const source = value && typeof value === 'object' ? value as Partial<CompileOptions> : {};
	const layout = source.layout && typeof source.layout === 'object' ? source.layout as Partial<PageLayout> : {};
	const base = fallback.layout;
	return {
		format: oneOf(source.format, FORMATS, fallback.format),
		chapterHeadings: oneOf(source.chapterHeadings, HEADINGS, fallback.chapterHeadings),
		chapterLabel: text(source.chapterLabel, fallback.chapterLabel, 40).trim() || fallback.chapterLabel,
		partHeadings: flag(source.partHeadings, fallback.partHeadings),
		sceneTitles: flag(source.sceneTitles, fallback.sceneTitles),
		separator: oneOf(source.separator, SEPARATORS, fallback.separator),
		customSeparator: text(source.customSeparator, fallback.customSeparator, 40).replace(/[\r\n]+/gu, ' '),
		titlePage: flag(source.titlePage, fallback.titlePage),
		wordCount: flag(source.wordCount, fallback.wordCount),
		bookMatter: flag(source.bookMatter, fallback.bookMatter),
		contents: flag(source.contents, fallback.contents),
		highlights: flag(source.highlights, fallback.highlights),
		layout: {
			size: oneOf(layout.size, ['letter', 'a4'] as const, base.size),
			margin: bounded(layout.margin, 0.25, 2.5, base.margin),
			font: text(layout.font, base.font, 80).trim() || base.font,
			fontSize: bounded(layout.fontSize, 6, 36, base.fontSize),
			lineSpacing: bounded(layout.lineSpacing, 1, 3, base.lineSpacing),
			paragraphSpacing: bounded(layout.paragraphSpacing, 0, 48, base.paragraphSpacing),
			indent: bounded(layout.indent, 0, 2, base.indent),
			align: oneOf(layout.align, ['left', 'justify'] as const, base.align),
			chapterBreaks: flag(layout.chapterBreaks, base.chapterBreaks),
			pageNumbers: flag(layout.pageNumbers, base.pageNumbers),
			runningHeader: flag(layout.runningHeader, base.runningHeader),
		},
	};
}

export function cloneOptions(options: CompileOptions): CompileOptions {
	return { ...options, layout: { ...options.layout } };
}

export function sameOptions(a: CompileOptions, b: CompileOptions): boolean {
	return JSON.stringify(normalizeCompileOptions(a)) === JSON.stringify(normalizeCompileOptions(b));
}

export function normalizeCompileSettings(value: unknown): CompileSettings {
	const source = value && typeof value === 'object' ? value as Partial<CompileSettings> : {};
	const used = new Set(BUILT_IN_PRESETS.map(preset => preset.id));
	const presets: CompilePreset[] = [];
	for (const raw of Array.isArray(source.presets) ? source.presets : []) {
		const preset = raw as Partial<CompilePreset> | null;
		if (!preset || typeof preset.id !== 'string' || used.has(preset.id) || typeof preset.name !== 'string' || !preset.name.trim()) continue;
		used.add(preset.id);
		presets.push({ id: preset.id, name: preset.name.trim().slice(0, 80), builtIn: false, options: normalizeCompileOptions(preset.options) });
	}
	const lastPreset = typeof source.lastPreset === 'string' && used.has(source.lastPreset) ? source.lastPreset : DEFAULT_COMPILE_SETTINGS.lastPreset;
	return { presets, lastPreset, lastDirectory: text(source.lastDirectory, '', 1024), lastAuthor: text(source.lastAuthor, '', 200) };
}

export function allPresets(settings: CompileSettings): CompilePreset[] {
	return [...BUILT_IN_PRESETS, ...settings.presets];
}

const pathList = (value: unknown): string[] | undefined => {
	if (!Array.isArray(value)) return undefined;
	const paths = [...new Set(value.filter((path): path is string => typeof path === 'string' && path.trim().length > 0).map(path => path.trim()))];
	return paths.length ? paths : undefined;
};

/** A stored book-details record, or undefined when nothing is set. Unknown fields are dropped. */
export function normalizeBookDetails(value: unknown): BookDetails | undefined {
	if (!value || typeof value !== 'object') return undefined;
	const source = value as BookDetails;
	const details: BookDetails = {};
	const title = text(source.title, '', 200).trim(), author = text(source.author, '', 200).trim(), language = text(source.language, '', 35).trim();
	if (title) details.title = title;
	if (author) details.author = author;
	if (language) details.language = language;
	const contact = Array.isArray(source.contact) ? source.contact.filter((line): line is string => typeof line === 'string')
		.map(line => line.slice(0, 200).trim()).filter(Boolean).slice(0, 8) : [];
	if (contact.length) details.contact = contact;
	if (typeof source.useCover === 'boolean') details.useCover = source.useCover;
	const front = pathList(source.front), back = pathList(source.back);
	if (front) details.front = front;
	if (back) details.back = back;
	return Object.keys(details).length ? details : undefined;
}

function movedPath(path: string, oldPath: string, newPath: string): string {
	const lower = path.toLocaleLowerCase(), old = oldPath.toLocaleLowerCase();
	if (lower === old) return newPath;
	return lower.startsWith(old + '/') ? newPath + path.slice(oldPath.length) : path;
}

/** Matter note paths after a vault rename of a note or one of its folders; the same record when nothing moved. */
export function renamedBookDetails(details: BookDetails | undefined, oldPath: string, newPath: string): BookDetails | undefined {
	if (!details || (!details.front && !details.back)) return details;
	const front = details.front?.map(path => movedPath(path, oldPath, newPath));
	const back = details.back?.map(path => movedPath(path, oldPath, newPath));
	const same = (a: string[] | undefined, b: string[] | undefined) => (a ?? []).join('\n') === (b ?? []).join('\n');
	if (same(front, details.front) && same(back, details.back)) return details;
	return { ...details, ...(front ? { front } : {}), ...(back ? { back } : {}) };
}

/** The running header text before the page number: `Surname / TITLE / `. */
export function runningHeaderText(book: { readonly author: string; readonly title: string }): string {
	return [authorSurname(book.author), book.title.toLocaleUpperCase()].filter(Boolean).join(' / ') + ' / ';
}

/** `Surname` for the running header: the last word of the author name. */
export function authorSurname(author: string): string {
	const words = author.trim().split(/\s+/u).filter(Boolean);
	return words[words.length - 1] ?? '';
}

/** The visible scene-break text; '' for spacing or no marker. */
export function separatorText(options: Pick<CompileOptions, 'separator' | 'customSeparator'>): string {
	switch (options.separator) {
		case 'asterisks': return '* * *';
		case 'hash': return '#';
		case 'custom': return options.customSeparator.trim() || '* * *';
		default: return '';
	}
}

/** Rounded the way submission title pages state length: tens, hundreds, then thousands. */
export function approximateWords(words: number): string {
	const step = words < 1000 ? 10 : words < 10000 ? 100 : 1000;
	const rounded = Math.max(step, Math.round(words / step) * step);
	return `About ${rounded.toLocaleString('en-US')} words`;
}

/** A file name for the Save dialog: the book title with reserved characters replaced. */
export function exportFileName(title: string, format: CompileFormat): string {
	const stem = Array.from(title.trim() || 'Manuscript', character => character.charCodeAt(0) < 32 || '<>:"/\\|?*'.includes(character) ? '-' : character)
		.join('').replace(/[. ]+$/u, '') || 'Manuscript';
	return `${stem}.${FORMAT_EXTENSIONS[format]}`;
}
