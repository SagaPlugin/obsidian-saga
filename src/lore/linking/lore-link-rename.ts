import { Notice, TFile, TFolder } from 'obsidian';
import type { App, CachedMetadata } from 'obsidian';
import { splitFrontmatter } from '../../analysis/analysis-cache';
import { configuredPathContains } from '../../core/projects';
import { StaleLinkSnapshotError, type FullDocumentSnapshot } from './lore-link-documents';
import type { LinkEdit } from './lore-link-matcher';

/**
 * Renaming a note must not change the manuscript's visible wording. Obsidian's native link update replaces a
 * label that equals the old file name in a link written with a folder path, and writes the new path in the
 * vault's link format (shortened by default). This module records, when the Vault reports the rename or
 * deletion (before Obsidian's update writes anything), every manuscript link that may point at that note.
 * When the metadata cache reports the rewritten file, each rewritten link gets its former visible wording
 * back, and its full vault path where it had one, through the guarded document edit path. A file whose
 * rewrite Saga cannot confirm is left as Obsidian wrote it and reported.
 */

/** A link as the metadata cache recorded it. */
export interface WordingLink { readonly link: string; readonly original: string }
/** A body link with its offsets in the text the cache was computed from. */
export interface PositionedWordingLink extends WordingLink { readonly from: number; readonly to: number }
/** A recorded link that may name the moved note; `target` is that note now, or null for a deleted one. */
export interface WordingCandidate { readonly full: boolean; readonly target: string | null }

export interface WordingPlanInput {
	readonly before: readonly WordingLink[];
	readonly after: readonly PositionedWordingLink[];
	readonly candidates: ReadonlyMap<number, WordingCandidate>;
	readonly propertiesBefore: ReadonlyMap<string, WordingLink>;
	readonly propertiesAfter: ReadonlyMap<string, WordingLink>;
	readonly propertyCandidates: ReadonlyMap<string, WordingCandidate>;
	/** The vault path a link path resolves to from the source note now. */
	resolve(linkpath: string): string | null;
}
export interface PositionedRestore { readonly from: number; readonly to: number; readonly original: string; readonly text: string }
export interface PropertyRestore { readonly original: string; readonly text: string }
export type WordingPlan =
	| { readonly status: 'waiting' }
	| { readonly status: 'misaligned' }
	| { readonly status: 'refused'; readonly reason: string }
	| { readonly status: 'ready'; readonly body: readonly PositionedRestore[]; readonly properties: readonly PropertyRestore[] };

/** How long a recorded rename waits for Obsidian's update, which can wait on its own confirmation dialog. */
export const WORDING_PENDING_MS = 5 * 60_000;
/** How long a rewritten note may stay busy (saving, synchronizing) before Saga reports it. */
export const WORDING_RETRY_MS = 10_000;
const RETRY_DELAY_MS = 300;
const FAILURE_NOTICE_DELAY_MS = 1500;

/** A link's path as written, before any heading or block subpath and without one leading slash. */
export function linkPathPart(link: string): string {
	const hash = link.indexOf('#');
	return (hash < 0 ? link : link.slice(0, hash)).replace(/^\//u, '');
}

const lastSegment = (path: string): string => path.slice(path.lastIndexOf('/') + 1);
const withoutMarkdown = (path: string): string => path.replace(/\.md$/iu, '');
/** Obsidian compares link paths without case. */
const nameKey = (path: string): string => withoutMarkdown(lastSegment(path)).toLowerCase();

/** Whether a link path as written may name `path`: by its whole vault path, by a trailing part, or not at all. */
export function linkRefersTo(linkpath: string, path: string): 'full' | 'name' | null {
	const key = linkPathPart(linkpath).toLowerCase(), target = path.toLowerCase();
	if (!key) return null;
	for (const form of [key, `${key}.md`]) {
		if (target === form) return 'full';
		if (target.endsWith(`/${form}`)) return 'name';
	}
	return null;
}

interface WikiParts { readonly open: string; readonly path: string; readonly subpath: string; readonly separator: string; readonly label: string }
function wikiParts(text: string): WikiParts | null {
	const match = /^(!?\[\[)([\s\S]*?)(?:(\\?\|)([\s\S]*))?\]\]$/u.exec(text);
	if (!match) return null;
	const target = match[2]!, hash = target.indexOf('#');
	return { open: match[1]!, path: hash < 0 ? target : target.slice(0, hash), subpath: hash < 0 ? '' : target.slice(hash),
		separator: match[3] ?? '', label: match[4] ?? '' };
}
/** Saga's visible wording of a wikilink: its label, or the name after the last folder; none for an unlabelled subpath. */
function wikiVisible(parts: WikiParts): string | null {
	if (parts.separator) return parts.label;
	return parts.subpath ? null : lastSegment(parts.path);
}
/** `resolved`'s vault path in the spelling of the link it replaces (leading slash, `.md`). */
function fullPathLike(resolved: string, written: string): string {
	const path = /\.md$/iu.test(written) ? resolved : withoutMarkdown(resolved);
	return written.startsWith('/') ? `/${path}` : path;
}
const MARKDOWN_LINK = /^\[([\s\S]*)\]\(([\s\S]*)\)$/u;

/**
 * The rewritten link `after` with `before`'s visible wording, and with the note's full vault path when `before`
 * named it by that path. Null when nothing needs restoring or the link cannot be restored exactly.
 */
export function restoredLinkText(before: string, after: string, resolvedPath: string, full: boolean): string | null {
	const previous = wikiParts(before), current = wikiParts(after);
	if (previous && current) {
		// Embeds carry no prose wording.
		if (previous.open !== '[[' || current.open !== '[[') return null;
		const visible = wikiVisible(previous);
		const path = full ? fullPathLike(resolvedPath, previous.path) : current.path;
		if (visible === null && !full) return null;
		const keepsWording = visible === null || wikiVisible({ ...current, path }) === visible;
		const label = keepsWording ? (current.separator ? `${current.separator}${current.label}` : '') : `${current.separator || previous.separator || '|'}${visible}`;
		if (/[\]\r\n]/u.test(label) || /[[\]|]/u.test(path)) return null;
		const restored = `[[${path}${current.subpath}${label}]]`;
		return restored === after ? null : restored;
	}
	const previousMarkdown = MARKDOWN_LINK.exec(before), currentMarkdown = MARKDOWN_LINK.exec(after);
	if (!previousMarkdown || !currentMarkdown || before.startsWith('!') || after.startsWith('!')) return null;
	let destination = currentMarkdown[2]!;
	if (full) {
		const parts = /^\s*(<)?([^<>\s]*?)(#[^<>\s]*)?(>)?\s*$/u.exec(destination);
		// A destination with a title or unusual spacing keeps Obsidian's path.
		if (parts) {
			const path = resolvedPath.replace(/ /gu, '%20').replace(/\(/gu, '%28').replace(/\)/gu, '%29');
			destination = parts[1] ? `<${resolvedPath}${parts[3] ?? ''}>` : `${path}${parts[3] ?? ''}`;
		}
	}
	const restored = `[${previousMarkdown[1]}](${destination})`;
	return restored === after ? null : restored;
}

/** Whether `after`'s wording is what Obsidian's rename update leaves: the old wording, or the target's name or path. */
function obsidianWording(before: string, after: string, resolvedPath: string): boolean {
	const visible = (text: string): string | null => {
		const wiki = wikiParts(text);
		if (wiki) return wikiVisible(wiki);
		return MARKDOWN_LINK.exec(text)?.[1] ?? null;
	};
	const was = visible(before), now = visible(after);
	return now === null || now === was || now === withoutMarkdown(lastSegment(resolvedPath)) || now === withoutMarkdown(resolvedPath) || now === resolvedPath;
}

/**
 * Compare the recorded links with the rewritten ones. The rename update replaces links in place, so the lists
 * align by position; any change to a link Saga did not record, or a rewrite it cannot attribute to the moved
 * note, refuses the whole note.
 */
export function planWordingRestore(input: WordingPlanInput): WordingPlan {
	if (input.before.length !== input.after.length) return { status: 'misaligned' };
	const body: PositionedRestore[] = [], properties: PropertyRestore[] = [];
	let changed = false;
	const check = (before: WordingLink, after: WordingLink, candidate: WordingCandidate | undefined): PropertyRestore | null | string => {
		if (!candidate) return 'A link Saga did not expect changed.';
		const resolved = input.resolve(linkPathPart(after.link));
		if (!resolved || (candidate.target !== null && resolved !== candidate.target)) return 'A rewritten link no longer points at the renamed note.';
		if (!obsidianWording(before.original, after.original, resolved)) return 'A rewritten link was also edited.';
		const text = restoredLinkText(before.original, after.original, resolved, candidate.full);
		return text === null ? null : { original: after.original, text };
	};
	for (let index = 0; index < input.before.length; index++) {
		const before = input.before[index]!, after = input.after[index]!;
		if (before.original === after.original) continue;
		changed = true;
		const result = check(before, after, input.candidates.get(index));
		if (typeof result === 'string') return { status: 'refused', reason: result };
		if (result) body.push({ from: after.from, to: after.to, ...result });
	}
	const keys = new Set([...input.propertiesBefore.keys(), ...input.propertiesAfter.keys()]);
	for (const key of keys) {
		const before = input.propertiesBefore.get(key), after = input.propertiesAfter.get(key);
		if (before?.original === after?.original) continue;
		if (!before || !after) return { status: 'refused', reason: 'A property link was added or removed.' };
		changed = true;
		const result = check(before, after, input.propertyCandidates.get(key));
		if (typeof result === 'string') return { status: 'refused', reason: result };
		if (result) properties.push(result);
	}
	return changed ? { status: 'ready', body, properties } : { status: 'waiting' };
}

const occurrences = (text: string, needle: string): number[] => {
	const found: number[] = [];
	for (let index = text.indexOf(needle); index >= 0; index = text.indexOf(needle, index + needle.length)) found.push(index);
	return found;
};

/**
 * Map a ready plan onto a document snapshot. Body offsets belong to the stored text the cache was computed from;
 * each is carried into the editor's content by its ordinal among identical link texts. Property links have no
 * offsets: each rewritten value must occur in the frontmatter exactly as often as it was rewritten.
 * Null when the snapshot does not hold the rewritten text (yet).
 */
export function wordingEdits(stored: string, content: string, plan: Extract<WordingPlan, { status: 'ready' }>): LinkEdit[] | null {
	const edits: LinkEdit[] = [];
	for (const restore of plan.body) {
		if (stored.slice(restore.from, restore.to) !== restore.original) return null;
		const ordinal = occurrences(stored.slice(0, restore.from), restore.original).length;
		const from = occurrences(content, restore.original)[ordinal];
		if (from === undefined) return null;
		edits.push({ from, to: from + restore.original.length, text: restore.text });
	}
	const frontmatter = splitFrontmatter(content).frontmatter;
	const groups = new Map<string, PropertyRestore[]>();
	for (const restore of plan.properties) groups.set(restore.original, [...groups.get(restore.original) ?? [], restore]);
	for (const [original, restores] of groups) {
		const found = occurrences(frontmatter, original);
		if (found.length !== restores.length || restores.some(item => item.text !== restores[0]!.text)) return null;
		for (const from of found) edits.push({ from, to: from + original.length, text: restores[0]!.text });
	}
	edits.sort((left, right) => left.from - right.from);
	return edits.some((edit, index) => index > 0 && edit.from < edits[index - 1]!.to) ? null : edits;
}

export interface WordingDocuments {
	snapshot(file: TFile): Promise<FullDocumentSnapshot>;
	apply(snapshot: FullDocumentSnapshot, edits: readonly LinkEdit[], canProceed: () => boolean): Promise<void>;
}
export interface WordingHost {
	readonly app: App;
	readonly documents: WordingDocuments;
	/** Every configured project's manuscript root. */
	manuscriptRoots(): readonly string[];
	/** A snapshot operation owns the manuscript: nothing is recorded or restored meanwhile. */
	busy(): boolean;
}

interface MovedNote { readonly oldPath: string; readonly target: TFile | null }
interface PendingWording {
	readonly file: TFile;
	before: WordingLink[];
	propertiesBefore: Map<string, WordingLink>;
	candidates: Map<number, MovedCandidate>;
	propertyCandidates: Map<string, MovedCandidate>;
	moved: MovedNote[];
	expires: number;
	retryUntil?: number;
	running?: boolean;
	again?: boolean;
	timer?: number;
}
interface MovedCandidate { readonly full: boolean; readonly target: TFile | null }

const bodyLinks = (cache: CachedMetadata | null): PositionedWordingLink[] =>
	(cache?.links ?? []).map(link => ({ link: link.link, original: link.original, from: link.position.start.offset, to: link.position.end.offset }));
const propertyLinks = (cache: CachedMetadata | null): Map<string, WordingLink> =>
	new Map((cache?.frontmatterLinks ?? []).map(link => [link.key, { link: link.link, original: link.original }]));
const asCandidate = (candidate: MovedCandidate): WordingCandidate => ({ full: candidate.full, target: candidate.target?.path ?? null });

export class LinkWordingGuard {
	private queued: MovedNote[] = [];
	private pending = new Map<TFile, PendingWording>();
	private failures = new Set<string>();
	private failureTimer: number | undefined;
	private expiryTimer: number | undefined;
	private disposed = false;

	constructor(private host: WordingHost) {}

	/** From the Vault rename event, before Obsidian's link update writes anything. */
	renamed(file: TFile | TFolder, oldPath: string): void {
		if (this.disposed || this.host.busy()) return;
		if (file instanceof TFolder) {
			for (const child of markdownDescendants(file)) this.queue({ oldPath: oldPath + child.path.slice(file.path.length), target: child });
		} else if (file.extension.toLowerCase() === 'md') this.queue({ oldPath, target: file });
	}

	/** A deleted note's links may be retargeted (Note composer's merge) by the same native update. */
	deleted(file: TFile | TFolder): void {
		if (this.disposed || this.host.busy() || !(file instanceof TFile) || file.extension.toLowerCase() !== 'md') return;
		this.pending.delete(file);
		this.queue({ oldPath: file.path, target: null });
	}

	/** From the metadata cache once a recorded note was re-read. */
	metadataChanged(file: TFile): void {
		const pending = this.pending.get(file);
		if (pending && !this.disposed) void this.attempt(pending);
	}

	dispose(): void {
		this.disposed = true;
		for (const pending of this.pending.values()) window.clearTimeout(pending.timer);
		this.pending.clear(); this.queued = []; this.failures.clear();
		window.clearTimeout(this.failureTimer); window.clearTimeout(this.expiryTimer);
	}

	private queue(note: MovedNote): void {
		if (!this.queued.length) queueMicrotask(() => this.capture());
		this.queued.push(note);
	}

	/** One pass over the manuscripts' cached links for every rename/deletion of the same task (a folder moves together). */
	private capture(): void {
		const moved = new Map<string, MovedNote>();
		for (const note of this.queued.splice(0)) moved.set(note.oldPath.toLowerCase(), note);
		if (this.disposed || this.host.busy() || !moved.size) return;
		const byName = new Map<string, MovedNote[]>();
		for (const note of moved.values()) byName.set(nameKey(note.oldPath), [...byName.get(nameKey(note.oldPath)) ?? [], note]);
		const match = (link: string): MovedCandidate | null => {
			let found: MovedCandidate | null = null;
			for (const note of byName.get(nameKey(linkPathPart(link))) ?? []) {
				const reference = linkRefersTo(link, note.oldPath);
				if (!reference) continue;
				// Two moved notes a bare name could mean: accept either.
				found = found ? { full: found.full && reference === 'full', target: null } : { full: reference === 'full', target: note.target };
			}
			return found;
		};
		const now = Date.now();
		for (const file of this.manuscriptFiles()) {
			const cache = this.host.app.metadataCache.getFileCache(file);
			const links = bodyLinks(cache), properties = propertyLinks(cache);
			const candidates = new Map<number, MovedCandidate>(), propertyCandidates = new Map<string, MovedCandidate>();
			links.forEach((link, index) => { const hit = match(link.link); if (hit) candidates.set(index, hit); });
			for (const [key, link] of properties) { const hit = match(link.link); if (hit) propertyCandidates.set(key, hit); }
			if (!candidates.size && !propertyCandidates.size) continue;
			const before = links.map(({ link, original }) => ({ link, original }));
			const existing = this.pending.get(file);
			if (existing && sameLinks(existing.before, before) && sameProperties(existing.propertiesBefore, properties)) {
				for (const [index, hit] of candidates) existing.candidates.set(index, hit);
				for (const [key, hit] of propertyCandidates) existing.propertyCandidates.set(key, hit);
				existing.moved.push(...moved.values());
				existing.expires = now + WORDING_PENDING_MS;
				continue;
			}
			if (existing) window.clearTimeout(existing.timer);
			this.pending.set(file, { file, before, propertiesBefore: properties, candidates, propertyCandidates, moved: [...moved.values()], expires: now + WORDING_PENDING_MS });
		}
		this.scheduleExpiry();
	}

	private manuscriptFiles(): TFile[] {
		const roots = [...new Set(this.host.manuscriptRoots().filter(Boolean))];
		const outer = roots.filter(root => !roots.some(other => other !== root && configuredPathContains(other, root)));
		const files: TFile[] = [];
		for (const root of outer) {
			const folder = this.host.app.vault.getAbstractFileByPath(root);
			if (folder instanceof TFolder) files.push(...markdownDescendants(folder));
		}
		return files;
	}

	private async attempt(pending: PendingWording): Promise<void> {
		if (pending.running) { pending.again = true; return; }
		pending.running = true;
		try { await this.restore(pending); }
		catch (error) { this.fail(pending, error instanceof Error ? error.message : undefined); }
		finally {
			pending.running = false;
			if (pending.again && this.pending.get(pending.file) === pending) { pending.again = false; void this.attempt(pending); }
		}
	}

	private async restore(pending: PendingWording): Promise<void> {
		const { file } = pending;
		if (this.pending.get(file) !== pending) return;
		if (this.host.busy()) { this.forget(pending); return; }
		const cache = this.host.app.metadataCache.getFileCache(file);
		const plan = planWordingRestore({
			before: pending.before, after: bodyLinks(cache), candidates: new Map([...pending.candidates].map(([key, value]) => [key, asCandidate(value)])),
			propertiesBefore: pending.propertiesBefore, propertiesAfter: propertyLinks(cache),
			propertyCandidates: new Map([...pending.propertyCandidates].map(([key, value]) => [key, asCandidate(value)])),
			resolve: linkpath => this.host.app.metadataCache.getFirstLinkpathDest(linkpath, file.path)?.path ?? null,
		});
		if (plan.status === 'waiting') return;
		if (plan.status === 'misaligned') { this.rebase(pending, cache); return; }
		if (plan.status === 'refused') { this.fail(pending, plan.reason); return; }
		if (!plan.body.length && !plan.properties.length) { this.forget(pending); return; }
		let snapshot: FullDocumentSnapshot;
		try { snapshot = await this.host.documents.snapshot(file); }
		catch (error) {
			if (error instanceof StaleLinkSnapshotError) { this.retry(pending); return; }
			throw error;
		}
		const edits = wordingEdits(snapshot.stored, snapshot.content, plan);
		if (!edits) { this.retry(pending); return; }
		try {
			await this.host.documents.apply(snapshot, edits, () => !this.disposed && this.pending.get(file) === pending);
			this.forget(pending);
		} catch (error) {
			if (error instanceof StaleLinkSnapshotError) { this.retry(pending); return; }
			throw error;
		}
	}

	/**
	 * The note's link count changed. Before Obsidian's update (its confirmation can wait), an edit simply moves
	 * the baseline. If its rewrite already landed, the links can no longer be paired: report the note.
	 */
	private rebase(pending: PendingWording, cache: CachedMetadata | null): void {
		const links = bodyLinks(cache), properties = propertyLinks(cache), candidates = new Map<number, MovedCandidate>(), propertyCandidates = new Map<string, MovedCandidate>();
		const match = (link: string): MovedCandidate | null => {
			const hits = pending.moved.flatMap(note => { const reference = linkRefersTo(link, note.oldPath); return reference ? [{ full: reference === 'full', target: note.target }] : []; });
			return hits.length === 1 ? hits[0]! : hits.length ? { full: hits.every(hit => hit.full), target: null } : null;
		};
		links.forEach((link, index) => { const hit = match(link.link); if (hit) candidates.set(index, hit); });
		for (const [key, link] of properties) { const hit = match(link.link); if (hit) propertyCandidates.set(key, hit); }
		if (candidates.size || propertyCandidates.size) {
			Object.assign(pending, { before: links.map(({ link, original }) => ({ link, original })), propertiesBefore: properties, candidates, propertyCandidates });
			return;
		}
		const targets = new Set(pending.moved.map(note => note.target).filter((target): target is TFile => !!target));
		const rewritten = [...links, ...properties.values()].some(link => {
			const destination = this.host.app.metadataCache.getFirstLinkpathDest(linkPathPart(link.link), pending.file.path);
			return !!destination && targets.has(destination);
		});
		if (rewritten) this.fail(pending, 'The note changed while its links were updated.');
		else this.forget(pending);
	}

	private retry(pending: PendingWording): void {
		const now = Date.now();
		pending.retryUntil ??= now + WORDING_RETRY_MS;
		if (now > pending.retryUntil) { this.fail(pending, 'The note stayed busy.'); return; }
		window.clearTimeout(pending.timer);
		pending.timer = window.setTimeout(() => { pending.timer = undefined; void this.attempt(pending); }, RETRY_DELAY_MS);
	}

	private forget(pending: PendingWording): void {
		window.clearTimeout(pending.timer);
		if (this.pending.get(pending.file) === pending) this.pending.delete(pending.file);
	}

	private fail(pending: PendingWording, reason?: string): void {
		this.forget(pending);
		if (this.disposed) return;
		if (reason) console.warn(`Saga: link wording in ${pending.file.path} was not restored: ${reason}`);
		this.failures.add(pending.file.path);
		window.clearTimeout(this.failureTimer);
		this.failureTimer = window.setTimeout(() => this.reportFailures(), FAILURE_NOTICE_DELAY_MS);
	}

	private reportFailures(): void {
		const paths = [...this.failures]; this.failures.clear();
		if (!paths.length || this.disposed) return;
		const names = paths.slice(0, 5).map(path => withoutMarkdown(lastSegment(path)));
		const more = paths.length > names.length ? ` and ${(paths.length - names.length).toLocaleString()} more` : '';
		new Notice(`Saga could not keep the link wording in ${paths.length === 1 ? 'a note' : `${paths.length.toLocaleString()} notes`} after a rename, `
			+ `so Obsidian's update stays: ${names.join(', ')}${more}. Check their links.`);
	}

	private scheduleExpiry(): void {
		window.clearTimeout(this.expiryTimer);
		if (!this.pending.size || this.disposed) return;
		const next = Math.min(...[...this.pending.values()].map(item => item.expires));
		this.expiryTimer = window.setTimeout(() => {
			const now = Date.now();
			for (const pending of [...this.pending.values()]) if (pending.expires <= now && !pending.running) this.forget(pending);
			this.scheduleExpiry();
		}, Math.max(0, next - Date.now()) + 50);
	}
}

function markdownDescendants(folder: TFolder): TFile[] {
	const files: TFile[] = [], stack = [folder];
	while (stack.length) {
		for (const child of stack.pop()!.children) {
			if (child instanceof TFolder) stack.push(child);
			else if (child instanceof TFile && child.extension.toLowerCase() === 'md') files.push(child);
		}
	}
	return files;
}

const sameLinks = (left: readonly WordingLink[], right: readonly WordingLink[]): boolean =>
	left.length === right.length && left.every((link, index) => link.original === right[index]!.original);
const sameProperties = (left: ReadonlyMap<string, WordingLink>, right: ReadonlyMap<string, WordingLink>): boolean =>
	left.size === right.size && [...left].every(([key, link]) => right.get(key)?.original === link.original);
