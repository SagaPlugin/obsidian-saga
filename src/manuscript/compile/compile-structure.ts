/**
 * Ordered scenes to the shared book structure. Chapters follow the Timeline/Project Statistics rule over the book's
 * active (not cut) Binder inventory: a scene's direct parent below the manuscript root is its Chapter, numbered by the
 * Binder order of distinct Chapter folders, so an excerpt of Chapter 7 keeps Chapter 7. Root-level scenes stay
 * unnumbered where written. A manuscript with no Chapter folders (one note per chapter) uses each scene as a chapter.
 * Ancestor folders holding Chapters but no scenes of their own supply optional Part headings. The scene stream is
 * never reordered: a folder whose scenes are interleaved with a subfolder's repeats its heading as a continuation.
 */
import { binderCoreTitle } from '../../binder/binder-items';
import { timelineChapterFolder, timelineChapterFolders } from '../../timeline/events/timeline-event';
import { containsPath } from '../../snapshots/snapshot-paths';
import type { Block, BodyItem, CompiledBook, CompileWarning, ImageAsset, MatterSection, NavEntry } from './compile-model';
import { parseScene } from './compile-markdown';
import { ExportCancelledError } from './compile-reader';
import { isPaged, separatorText, type CompileOptions } from './compile-options';

export interface CompileSource { readonly path: string; readonly title: string; readonly content: string }
export interface ParsedSource { readonly path: string; readonly title: string; readonly blocks: readonly Block[]; readonly warnings: readonly string[] }
export interface ImageRequest { readonly source: string; readonly target: string }

/** Main-thread budget per slice of parsing before yielding, so a long book never freezes the window. */
const PARSE_SLICE_MS = 12;

/**
 * Parse captured sources once; targets the image lookup has not resolved yet are returned for one async round.
 * Parsing yields between scenes once a slice exceeds its budget, and stops when `signal` is aborted.
 */
export async function parseSources(sources: readonly CompileSource[], image: (source: string, target: string) => ImageAsset | null | undefined,
	signal?: AbortSignal): Promise<{ parsed: ParsedSource[]; missing: ImageRequest[] }> {
	const missing: ImageRequest[] = [];
	const parsed: ParsedSource[] = [];
	let slice = performance.now();
	for (const source of sources) {
		if (performance.now() - slice > PARSE_SLICE_MS) {
			await new Promise<void>(resolve => window.setTimeout(resolve, 0));
			if (signal?.aborted) throw new ExportCancelledError();
			slice = performance.now();
		}
		const result = parseScene(source.content, { source: source.title, image: target => image(source.path, target) });
		for (const target of result.images) missing.push({ source: source.path, target });
		parsed.push({ path: source.path, title: source.title, blocks: result.blocks, warnings: result.warnings });
	}
	return { parsed, missing };
}

export interface BookInput {
	readonly root: string;
	/** Every eligible Binder scene of the book, in Binder order (structure and Part detection). */
	readonly all: readonly string[];
	/**
	 * The book's scenes that are not cut from the manuscript, in Binder order: Chapter numbering. Absent means
	 * `all`. A cut Chapter (no active scene) has no number; an included one is headed by its title only.
	 */
	readonly active?: readonly string[];
	readonly scenes: readonly ParsedSource[];
	readonly front: readonly ParsedSource[];
	readonly back: readonly ParsedSource[];
	readonly options: CompileOptions;
	readonly title: string;
	readonly author: string;
	readonly contact: readonly string[];
	readonly language: string;
	readonly wordCount: string | null;
	readonly cover: ImageAsset | null;
}

const parentOf = (path: string): string => path.includes('/') ? path.slice(0, path.lastIndexOf('/')) : '';
const nameOf = (path: string): string => path.slice(path.lastIndexOf('/') + 1);

/** Whether a title already begins with its own label and number ("Chapter 7", "Chapter 7: …", not "Chapter 70"). */
function startsWithLabel(title: string, label: string): boolean {
	return title.toLocaleLowerCase().startsWith(label.toLocaleLowerCase()) && !/^[\p{L}\p{N}]/u.test(title.slice(label.length));
}

interface Unit { key: string; folder: string | null; number: number | null; title: string; scenes: ParsedSource[] }

export function buildBook(input: BookInput): CompiledBook {
	const { options, root } = input;
	const paged = isPaged(options.format);
	const numbered = input.active ?? input.all;
	// Whether the book uses Chapter folders at all comes from its whole structure; numbers from its active scenes.
	const flat = timelineChapterFolders(root, input.all, () => false).length === 0;
	const chapterFolders = timelineChapterFolders(root, numbered);
	const directSceneFolders = new Set(input.all.map(parentOf).map(path => path.toLocaleLowerCase()));
	const warnings: CompileWarning[] = [];
	for (const source of [...input.front, ...input.scenes, ...input.back])
		for (const message of source.warnings) warnings.push({ source: source.title, message });

	// Consecutive scenes of one Chapter form a run; every other scene is its own unit.
	const units: Unit[] = [];
	for (const scene of input.scenes) {
		const folder = flat ? null : timelineChapterFolder(root, scene.path);
		const key = folder === null ? 'scene:' + scene.path : 'folder:' + folder.toLocaleLowerCase();
		const last = units[units.length - 1];
		if (last && last.key === key) { last.scenes.push(scene); continue; }
		const number = folder !== null ? chapterFolders.indexOf(folder) + 1 || null : flat ? numbered.indexOf(scene.path) + 1 || null : null;
		units.push({ key, folder, number, title: folder !== null ? binderCoreTitle(nameOf(folder), true) : scene.title, scenes: [scene] });
	}

	const body: BodyItem[] = [];
	const nav: NavEntry[] = [];
	const ids = new Map<string, number>();
	const id = (base: string) => { const count = (ids.get(base) ?? 0) + 1; ids.set(base, count); return count > 1 ? `${base}-${count}` : base; };
	const seen = new Set<string>();
	const sepText = separatorText(options);
	const separator = () => { if (options.separator !== 'none') body.push({ kind: 'separator' }); };
	let openParts: string[] = [];
	let started = false;

	for (const unit of units) {
		const content = unit.scenes.filter(scene => scene.blocks.length > 0);
		if (!content.length) continue;
		// Part headings: ancestors between the root and the Chapter folder with no direct scenes of their own.
		const parts: string[] = [];
		if (unit.folder !== null) {
			for (let folder = parentOf(unit.folder); folder && folder.toLocaleLowerCase() !== root.toLocaleLowerCase() && containsPath(root, folder); folder = parentOf(folder))
				if (!directSceneFolders.has(folder.toLocaleLowerCase())) parts.unshift(folder);
		}
		let shared = 0;
		while (shared < parts.length && shared < openParts.length && parts[shared]!.toLocaleLowerCase() === openParts[shared]!.toLocaleLowerCase()) shared++;
		let partShown = false;
		if (options.partHeadings) {
			for (let depth = shared; depth < parts.length; depth++) {
				const partId = id('part-' + (nav.filter(entry => entry.id.startsWith('part-')).length + 1));
				const title = binderCoreTitle(nameOf(parts[depth]!), true);
				body.push({ kind: 'part', id: partId, title, depth });
				nav.push({ id: partId, label: title, depth });
				partShown = true;
			}
		}
		openParts = parts;

		const mode = options.chapterHeadings;
		const numberText = unit.number !== null ? `${options.chapterLabel} ${unit.number}` : '';
		const continuation = seen.has(unit.key);
		seen.add(unit.key);
		let label = mode === 'both' || mode === 'number' ? numberText : '';
		let title = mode === 'both' || mode === 'title' ? unit.title : '';
		// A folder already named "Chapter 7 …" is not given a second "Chapter 7" line.
		if (mode === 'both' && label && startsWithLabel(title, numberText)) label = '';
		const visible = mode !== 'none' && !!(label || title);
		if (continuation) { if (label) label += ' (continued)'; else if (title) title += ' (continued)'; }
		const chapterId = id(unit.number !== null && !flat ? 'chapter-' + unit.number : 'section-' + (units.indexOf(unit) + 1));
		const pageBreak = paged && options.layout.chapterBreaks && (started || partShown);
		const navLabel = numberText && !startsWithLabel(unit.title, numberText) ? [numberText, unit.title].filter(Boolean).join(': ') : unit.title || numberText;
		body.push({ kind: 'chapter', id: chapterId, label, title, continuation, pageBreak, visible, navLabel });
		if (!continuation) nav.push({ id: chapterId, label: navLabel, depth: options.partHeadings ? parts.length : 0 });
		// A hidden heading that is not a page or Part boundary still needs a marker, so adjacent chapters never merge.
		if (!visible && started && !pageBreak && !partShown) separator();

		// A root-level scene already headed by its own title needs no second scene title.
		const sceneHeadings = options.sceneTitles && !flat && !(unit.folder === null && visible);
		content.forEach((scene, index) => {
			if (sceneHeadings)
				body.push({ kind: 'scene-title', id: id('scene-' + (input.scenes.indexOf(scene) + 1)), title: scene.title });
			else if (index > 0) separator();
			body.push({ kind: 'content', blocks: scene.blocks });
		});
		started = true;
	}
	if (!started) throw new Error('The selected scenes have no text to export.');

	const matter = (sources: readonly ParsedSource[], prefix: string): MatterSection[] => sources.flatMap((source, index) => {
		if (!source.blocks.length) { warnings.push({ source: source.title, message: 'This note is empty and was left out.' }); return []; }
		return [{ id: `${prefix}-${index + 1}`, title: source.title, blocks: source.blocks }];
	});
	return {
		title: input.title, author: input.author, contact: input.contact, language: input.language, wordCount: input.wordCount,
		titlePage: options.titlePage, cover: input.cover,
		front: options.bookMatter ? matter(input.front, 'front') : [], back: options.bookMatter ? matter(input.back, 'back') : [],
		body, nav, separatorText: sepText, separatorSpace: options.separator === 'space',
		sceneCount: input.scenes.length, warnings,
	};
}
