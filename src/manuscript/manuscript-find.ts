import { SearchCursor } from '@codemirror/search';
import { EditorSelection, StateEffect, StateField } from '@codemirror/state';
import type { ChangeDesc, Extension, RangeSet, RangeValue, Text, TransactionSpec } from '@codemirror/state';
import { Decoration, EditorView } from '@codemirror/view';
import type { DecorationSet } from '@codemirror/view';
import { acceptMatch, DEFAULT_FIND_OPTIONS, optionsKey, sceneText, type FindOptions } from './manuscript-find-matching';
import { compileRegex, type RegexHit } from './replace/replace-text';
import { RegexSearchError, type RegexSearchRunner } from './replace/regex-search-runner';
import { linkKind, type LinkKind } from './replace/replace-plan';
import type { ReplaceEditor } from './replace/replace-batch';

/** Obsidian's native Find highlight class, so themes style stacked matches identically. */
export const FIND_MATCH_CLASS = 'obsidian-search-match-highlight';
/** Native Find stops counting at this many matches. */
export const FIND_COUNT_LIMIT = 9999;
const BACKWARD_CHUNK = 10000;
/** Pauses before a regular-expression search reruns after typing in the query or in a scene. */
const REGEX_QUERY_DELAY_MS = 150;
const REGEX_EDIT_DELAY_MS = 300;

export interface FindRange { from: number; to: number; }
export interface ManuscriptFindMatch extends FindRange { path: string; }

/** One mounted scene editor, exposed to the stack-level Find session. */
export interface ManuscriptFindTarget {
	doc(): Text;
	/** Source ranges the manuscript editor hides (link targets and delimiters); never matched. */
	hidden(): RangeSet<RangeValue>;
	selection(): FindRange;
	/** Replace this editor's Find highlights, scrolling `reveal` into view when given. */
	highlight(ranges: readonly FindRange[], reveal: FindRange | null): void;
	/** Focus the editor, selecting `selection` when given. */
	focus(selection: FindRange | null): void;
	/** The editor itself, for guarded replacement; null once it is destroyed. */
	editor?(): ReplaceEditor | null;
}

export interface ManuscriptFindTargetHandle {
	docChanged(changes: ChangeDesc): void;
	selectionChanged(): void;
	dispose(): void;
}

/** One scene's matches for a replacement: exact ranges in that exact document, with regex groups when applicable. */
export interface SceneMatches { path: string; doc: Text; matches: (FindRange & { hit?: RegexHit })[] }
export type MatchCollection = { complete: true; scenes: SceneMatches[]; total: number } | { complete: false; problem: string };

export type FindStatus = { state: 'ready' } | { state: 'searching' } | { state: 'error'; message: string };

const lowerCase = (text: string): string => text.toLowerCase();

// Native Find matches plain text case-insensitively through CodeMirror's SearchCursor; Match case keeps the text as is.
function cursor(doc: Text, query: string, matchCase: boolean, from?: number, to?: number): SearchCursor {
	return new SearchCursor(doc, query, from, to, matchCase ? undefined : lowerCase);
}

type Accept = (from: number, to: number) => boolean;

function firstMatch(doc: Text, accept: Accept, query: string, matchCase: boolean, from: number): FindRange | null {
	const search = cursor(doc, query, matchCase, Math.min(from, doc.length));
	while (!search.nextOverlapping().done) {
		if (accept(search.value.from, search.value.to)) return { from: search.value.from, to: search.value.to };
	}
	return null;
}

/** Last match inside [from, to], searched backwards in chunks like native Find. */
function lastMatch(doc: Text, accept: Accept, query: string, matchCase: boolean, from: number, to: number): FindRange | null {
	for (let end = Math.min(to, doc.length); ; end -= BACKWARD_CHUNK) {
		const start = Math.max(from, end - BACKWARD_CHUNK - query.length);
		const search = cursor(doc, query, matchCase, start, end);
		let found: FindRange | null = null;
		while (!search.nextOverlapping().done) {
			if (accept(search.value.from, search.value.to)) found = { from: search.value.from, to: search.value.to };
		}
		if (found) return found;
		if (start <= from) return null;
	}
}

function literalMatches(doc: Text, accept: Accept, query: string, matchCase: boolean, limit = Infinity): FindRange[] {
	const matches: FindRange[] = [];
	const search = cursor(doc, query, matchCase);
	while (matches.length < limit && !search.next().done) {
		if (accept(search.value.from, search.value.to)) matches.push({ from: search.value.from, to: search.value.to });
	}
	return matches;
}

/** Whether a change overlaps the inside of [from, to]; edits merely adjacent to a match keep it. */
function editsInside(changes: ChangeDesc, from: number, to: number): boolean {
	let inside = false;
	changes.iterChangedRanges((changeFrom, changeTo) => {
		if (changeFrom < to && changeTo > from) inside = true;
	});
	return inside;
}

const setFindHighlights = StateEffect.define<readonly FindRange[]>();
const findHighlightMark = Decoration.mark({ class: FIND_MATCH_CLASS });
const findHighlightField = StateField.define<DecorationSet>({
	create: () => Decoration.none,
	update(highlights, transaction) {
		if (transaction.docChanged) {
			// An edit inside a highlighted match invalidates it; the session drops it by the same rule.
			highlights = highlights
				.update({ filter: (from, to) => !editsInside(transaction.changes, from, to) })
				.map(transaction.changes);
		}
		for (const effect of transaction.effects) {
			if (!effect.is(setFindHighlights)) continue;
			const length = transaction.state.doc.length;
			highlights = Decoration.set(effect.value
				.filter(range => range.from < range.to && range.to <= length)
				.map(range => findHighlightMark.range(range.from, range.to)), true);
		}
		return highlights;
	},
	provide: field => EditorView.decorations.from(field),
});

/** Editor-local highlight state for the stack Find session. */
export function manuscriptFindExtension(): Extension { return findHighlightField; }

export function findHighlightTransaction(ranges: readonly FindRange[]): TransactionSpec {
	return { effects: setFindHighlights.of(ranges) };
}

const REVEAL_ATTEMPTS = 3;

function isHighlighted(view: EditorView, range: FindRange): boolean {
	let found = false;
	view.state.field(findHighlightField, false)?.between(range.from, range.to, (from, to) => {
		if (from !== range.from || to !== range.to) return undefined;
		found = true;
		return false;
	});
	return found;
}

function isShownIn(view: EditorView, scroller: HTMLElement, position: number): boolean {
	const coords = view.coordsAtPos(position);
	const box = scroller.getBoundingClientRect();
	return !!coords && coords.bottom > box.top && coords.top < box.bottom;
}

/**
 * Centre a Find match of a stacked editor in the manuscript scroller.
 *
 * CodeMirror applies a scroll target only after its measure loop settles. In an
 * editor far off screen the line heights are estimates, the loop can run out of
 * passes, and the target then stays pending until something measures that
 * editor again (in practice, the user scrolling). So an off-screen estimate is
 * first brought on screen directly, CodeMirror then refines it, and the next
 * frame verifies the match is visible — retrying a bounded number of times, and
 * only while the match is still this editor's highlighted Find match.
 */
export function revealFindMatch(view: EditorView, scroller: HTMLElement | null, range: FindRange): void {
	revealStackRange(view, scroller, range, () => isHighlighted(view, range));
}

/** Centre `range` of a stacked editor in the manuscript scroller, retrying (as above) only while `current()` holds. */
export function revealStackRange(view: EditorView, scroller: HTMLElement | null, range: FindRange, current: () => boolean, attempts = REVEAL_ATTEMPTS): void {
	if (scroller) {
		const block = view.lineBlockAt(range.from);
		const box = scroller.getBoundingClientRect();
		const offset = view.documentTop + block.top + block.height / 2 - (box.top + box.height / 2);
		if (Math.abs(offset) > box.height / 2) scroller.scrollTop += offset;
	}
	view.dispatch({ effects: EditorView.scrollIntoView(EditorSelection.range(range.from, range.to), { y: 'center' }) });
	if (!scroller || attempts <= 1) return;
	// The stack's own window: a pop-out paints on its own frames.
	(view.dom.ownerDocument.defaultView ?? window).requestAnimationFrame(() => {
		if (!view.dom.isConnected || !current() || isShownIn(view, scroller, range.from)) return;
		revealStackRange(view, scroller, range, current, attempts - 1);
	});
}

interface CountCache { doc: Text; key: string; starts: number[]; }
/** One scene's regular-expression results for exactly `doc`; `limited` when the match limit cut the search short. */
interface RegexScene { doc: Text; hits: RegexHit[]; limited: boolean; accepted?: { key: string; hits: RegexHit[] } }

/**
 * Stack-owned Find session: one query and one current match over every mounted
 * scene editor, in manuscript order. Matching reads each editor's live document,
 * so unsaved edits are searched and hidden frontmatter (never in a scene body)
 * is not. Per-scene counts are cached by document identity and recomputed only
 * for scenes that changed. Literal queries use CodeMirror's SearchCursor;
 * regular expressions run in a terminable worker and their results are kept per
 * scene document, rerun only for scenes whose text changed.
 */
export class ManuscriptFindSession {
	private targets = new Map<string, ManuscriptFindTarget>();
	private listeners = new Set<() => void>();
	private counts = new Map<string, CountCache>();
	private highlighted = new Set<string>();
	private query = '';
	private options: FindOptions = { ...DEFAULT_FIND_OPTIONS };
	private open = false;
	/** Native Find's cursor position: the next search starts after it, the previous one before it. */
	private position: ManuscriptFindMatch | null = null;
	private currentMatch: ManuscriptFindMatch | null = null;
	/** Latest user selection; each new query starts from it, as native Find does. */
	private anchor: ManuscriptFindMatch | null = null;
	/** Bumped whenever the query, options or stack change, so a pending review can tell it is obsolete. */
	private revision = 0;
	private regexScenes = new Map<string, RegexScene>();
	private regexError: string | null = null;
	private regexRunning = false;
	private regexTimer: number | undefined;
	private regexSearch = 0;
	/** After a new query or a replacement, move to the next match once the regex results arrive. */
	private regexAdvance = false;
	/** The current position is text a Replace just produced, shown for inspection rather than a match. */
	private currentReplaced = false;

	constructor(
		private readonly getPaths: () => readonly string[],
		private readonly getActivePath: () => string,
		private readonly activatePath: (path: string) => void,
		private readonly regexRunner: RegexSearchRunner | null = null,
		private readonly isUnavailable: (path: string) => boolean = () => false,
	) {}

	get isOpen(): boolean { return this.open; }
	get current(): ManuscriptFindMatch | null { return this.currentMatch; }
	get findOptions(): Readonly<FindOptions> { return this.options; }
	get currentQuery(): string { return this.query; }
	get generation(): number { return this.revision; }

	get status(): FindStatus {
		if (!this.options.regex || !this.query) return { state: 'ready' };
		if (this.regexError) return { state: 'error', message: this.regexError };
		if (this.regexRunning || this.regexTimer !== undefined || this.orderedPaths().some(path => !this.regexScene(path))) return { state: 'searching' };
		return { state: 'ready' };
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	registerTarget(path: string, target: ManuscriptFindTarget): ManuscriptFindTargetHandle {
		this.targets.set(path, target);
		this.counts.delete(path);
		this.highlighted.delete(path);
		this.regexScenes.delete(path);
		if (this.open && this.query) {
			if (this.options.regex) this.scheduleRegex(REGEX_EDIT_DELAY_MS);
			this.notify();
		}
		const owns = () => this.targets.get(path) === target;
		return {
			docChanged: changes => {
				if (!owns() || !this.open) return;
				this.position = mapMatch(this.position, path, changes, true);
				this.currentMatch = mapMatch(this.currentMatch, path, changes);
				this.anchor = mapMatch(this.anchor, path, changes, true);
				if (this.query) {
					if (this.options.regex) this.scheduleRegex(REGEX_EDIT_DELAY_MS);
					this.notify();
				}
			},
			selectionChanged: () => {
				if (!owns() || !this.open) return;
				this.anchor = { path, ...target.selection() };
			},
			dispose: () => {
				if (!owns()) return;
				this.targets.delete(path);
				this.counts.delete(path);
				this.highlighted.delete(path);
				this.regexScenes.delete(path);
				if (this.position?.path === path) this.position = null;
				if (this.currentMatch?.path === path) this.currentMatch = null;
				if (this.anchor?.path === path) this.anchor = null;
				if (this.open && this.query) this.notify();
			},
		};
	}

	/** Open (or refocus) Find; returns the active scene's selected text for prefilling. */
	show(): string {
		this.open = true;
		const path = this.anchorPath();
		const target = path ? this.targets.get(path) : undefined;
		if (!path || !target) {
			this.anchor = null;
			return '';
		}
		const selection = target.selection();
		this.anchor = { path, ...selection };
		return target.doc().sliceString(selection.from, selection.to);
	}

	/** Native `onSearchInput`: restart from the user's selection and find the next match. */
	setQuery(query: string): ManuscriptFindMatch | null {
		if (!this.open) return null;
		if (query !== this.query) { this.counts.clear(); this.resetRegex(); }
		this.query = query;
		this.revision++;
		this.position = this.anchor;
		if (!query) return this.setCurrent(null, []);
		if (this.options.regex) return this.startRegex();
		return this.findNext();
	}

	/** Change Match case, Whole word, Regular expression or the region, then search again from the user's selection. */
	setOptions(options: Partial<FindOptions>): ManuscriptFindMatch | null {
		const next = { ...this.options, ...options };
		if (optionsKey(next) === optionsKey(this.options)) return this.currentMatch;
		const regexChanged = next.regex !== this.options.regex || next.matchCase !== this.options.matchCase;
		this.options = next;
		this.counts.clear();
		if (regexChanged) this.resetRegex();
		else for (const scene of this.regexScenes.values()) delete scene.accepted;
		if (!this.open) return null;
		return this.setQuery(this.query);
	}

	findNext(): ManuscriptFindMatch | null {
		if (!this.open || !this.query) return null;
		const ordered = this.orderedPaths();
		if (!ordered.length) return this.setCurrent(null, []);
		const index = this.position ? ordered.indexOf(this.position.path) : -1;
		const start = Math.max(0, index);
		const offset = index >= 0 && this.position ? this.position.to : 0;
		for (let step = 0; step <= ordered.length; step++) {
			const path = ordered[(start + step) % ordered.length]!;
			const match = this.firstIn(path, step === 0 ? offset : 0);
			if (match) return this.moveTo({ path, ...match });
		}
		return this.setCurrent(null, []);
	}

	findPrevious(): ManuscriptFindMatch | null {
		if (!this.open || !this.query) return null;
		const ordered = this.orderedPaths();
		if (!ordered.length) return this.setCurrent(null, []);
		const index = this.position ? ordered.indexOf(this.position.path) : -1;
		const start = index >= 0 ? index : ordered.length - 1;
		const startPath = ordered[start]!;
		const startDoc = this.targets.get(startPath)!.doc();
		const offset = index >= 0 && this.position ? this.position.from : startDoc.length;
		const before = this.lastIn(startPath, 0, offset);
		if (before) return this.moveTo({ path: startPath, ...before });
		for (let step = 1; step < ordered.length; step++) {
			const path = ordered[(start - step + ordered.length) % ordered.length]!;
			const match = this.lastIn(path, 0, this.targets.get(path)!.doc().length);
			if (match) return this.moveTo({ path, ...match });
		}
		const wrapped = this.lastIn(startPath, offset, startDoc.length);
		return wrapped ? this.moveTo({ path: startPath, ...wrapped }) : this.setCurrent(null, []);
	}

	/** Native "Find all": highlight every match across the stack and reveal the first. */
	findAll(): ManuscriptFindMatch[] {
		if (!this.open || !this.query) return [];
		const matches: ManuscriptFindMatch[] = [];
		for (const path of this.orderedPaths()) {
			for (const match of this.allIn(path) ?? []) matches.push({ path, ...match });
		}
		this.render(matches, matches[0] ?? null);
		return matches;
	}

	/** Native count: matches starting at or before the current match's end, of the stack total. */
	indexAndCount(): [number, number] {
		if (!this.open || !this.query) return [0, 0];
		let index = 0, total = 0;
		for (const path of this.orderedPaths()) {
			if (total >= FIND_COUNT_LIMIT) break;
			const starts = this.sceneStarts(path, FIND_COUNT_LIMIT - total);
			if (this.currentMatch?.path === path) {
				const end = this.currentMatch.to;
				index = total + starts.filter(start => start <= end).length;
			}
			total += starts.length;
		}
		return this.currentMatch ? [index, total] : [0, total];
	}

	/** Native dismissal: optionally select the current match, then return focus to its scene. */
	hide(selectCurrent: boolean): void {
		if (!this.open) return;
		const match = this.currentMatch;
		const shown = match ? { path: match.path, ...this.shownRange(match.path, match) } : null;
		const path = match?.path ?? this.anchorPath();
		this.reset();
		const target = path ? this.targets.get(path) : undefined;
		target?.focus(selectCurrent && shown ? shown : null);
	}

	/** The manuscript selection changed: keep the query, restart from the top of the new stack. */
	selectionChanged(): void {
		const paths = new Set(this.getPaths());
		for (const path of [...this.counts.keys()]) if (!paths.has(path)) this.counts.delete(path);
		for (const path of [...this.regexScenes.keys()]) if (!paths.has(path)) this.regexScenes.delete(path);
		this.revision++;
		if (!this.open) return;
		this.clearHighlights();
		this.position = this.currentMatch = this.anchor = null;
		if (this.query && this.options.regex) this.scheduleRegex(REGEX_EDIT_DELAY_MS);
		this.notify();
	}

	/**
	 * Eligibility rules outside the documents changed (the dialogue convention, D2): cached counts and accepted regex
	 * hits are recomputed; the query, options and raw regex results stay. A pending review becomes obsolete.
	 */
	refreshMatching(): void {
		this.counts.clear();
		for (const scene of this.regexScenes.values()) delete scene.accepted;
		this.revision++;
		if (this.open && this.query) this.notify();
	}

	/** Close without moving focus (view closure, project/root switch). */
	reset(): void {
		this.clearHighlights();
		this.open = false;
		this.query = '';
		this.revision++;
		this.position = this.currentMatch = this.anchor = null;
		this.counts.clear();
		this.resetRegex();
		this.notify();
	}

	dispose(): void {
		this.reset();
		this.regexRunner?.dispose();
		this.targets.clear();
		this.listeners.clear();
	}

	// ----- Replacement support -----

	target(path: string): ManuscriptFindTarget | undefined { return this.targets.get(path); }

	/** The current match, verified against its scene's live text: its exact document and its regex groups. */
	currentDetail(): { path: string; doc: Text; from: number; to: number; hit?: RegexHit } | null {
		const match = this.currentMatch;
		if (!this.open || !this.query || !match || this.currentReplaced) return null;
		const target = this.targets.get(match.path);
		if (!target) return null;
		const doc = target.doc();
		if (this.options.regex) {
			const hit = this.acceptedHits(match.path)?.find(candidate => candidate.from === match.from && candidate.to === match.to);
			return hit ? { path: match.path, doc, from: match.from, to: match.to, hit } : null;
		}
		const text = doc.sliceString(match.from, match.to);
		const same = this.options.matchCase ? text === this.query : text.toLowerCase() === this.query.toLowerCase();
		return same && this.accept(match.path)(match.from, match.to) ? { path: match.path, doc, from: match.from, to: match.to } : null;
	}

	/**
	 * The link holding the current match, if any: its kind, whether the match is in hidden link text (a destination,
	 * delimiter or embed; found only with *Include hidden link text*, never replaceable) and the link's source.
	 */
	currentLink(): { kind: LinkKind | null; hidden: boolean; markup: string } | null {
		const match = this.currentMatch, target = match ? this.targets.get(match.path) : undefined;
		if (!match || !target) return null;
		const scene = sceneText(target.doc());
		const region = scene.regionOverlapping(match.from, match.to);
		if (!region || match.from < region.from || match.to > region.to) return null;
		return { kind: linkKind(region), hidden: scene.inHiddenLinkText(match.from, match.to), markup: scene.source.slice(region.from, region.to) };
	}

	/**
	 * Stacked scenes Find cannot search yet (`loading`) or at all (`unavailable`, an editor that failed to start).
	 * Counts and matches cover only the other scenes, so the bar says so and Replace all refuses.
	 */
	coverage(): { loading: number; unavailable: number } {
		let loading = 0, unavailable = 0;
		for (const path of this.getPaths()) {
			if (this.targets.has(path)) continue;
			if (this.isUnavailable(path)) unavailable++;
			else loading++;
		}
		return { loading, unavailable };
	}

	/** A scene became unavailable or was retried: the open bar's coverage line changes. */
	availabilityChanged(): void {
		if (this.open && this.query) this.notify();
	}

	/**
	 * Every match on the stack for a reviewed batch. Incomplete searches are never presented as complete: scenes still
	 * loading or unavailable, a running or failed regular-expression search, or more matches than the count limit.
	 */
	collect(): MatchCollection {
		if (!this.open || !this.query) return { complete: false, problem: 'Type something to find first.' };
		const paths = this.getPaths();
		const { loading, unavailable } = this.coverage();
		if (unavailable) return { complete: false, problem: `${unavailable.toLocaleString()} ${unavailable === 1 ? 'scene' : 'scenes'} could not be opened, so not every scene can be searched. Retry ${unavailable === 1 ? 'it' : 'them'} in the manuscript first.` };
		if (loading) return { complete: false, problem: `${loading.toLocaleString()} ${loading === 1 ? 'scene is' : 'scenes are'} still loading; try again when the manuscript has loaded.` };
		const status = this.status;
		if (status.state === 'error') return { complete: false, problem: status.message };
		if (status.state === 'searching') return { complete: false, problem: 'The search is still running.' };
		const scenes: SceneMatches[] = [];
		let total = 0;
		for (const path of paths) {
			const target = this.targets.get(path)!, doc = target.doc();
			let matches: (FindRange & { hit?: RegexHit })[];
			if (this.options.regex) {
				const scene = this.regexScene(path);
				if (!scene) return { complete: false, problem: 'The search is still running.' };
				if (scene.limited) return { complete: false, problem: `More than ${FIND_COUNT_LIMIT.toLocaleString()} matches. Narrow the search before replacing all.` };
				matches = this.acceptedHits(path)!.map(hit => ({ from: hit.from, to: hit.to, hit }));
			} else {
				matches = literalMatches(doc, this.accept(path), this.query, this.options.matchCase, FIND_COUNT_LIMIT + 1 - total);
			}
			total += matches.length;
			if (total > FIND_COUNT_LIMIT) return { complete: false, problem: `More than ${FIND_COUNT_LIMIT.toLocaleString()} matches. Narrow the search before replacing all.` };
			if (matches.length) scenes.push({ path, doc, matches });
		}
		return { complete: true, scenes, total };
	}

	/**
	 * After Replace current: stay on the replaced text so it can be inspected. It is highlighted, revealed and becomes
	 * the cursor position, but it is not a match: the next Replace or Next moves on to the following match.
	 */
	showReplaced(path: string, range: FindRange): void {
		if (!this.open || !this.targets.has(path)) return;
		const match = { path, ...range };
		this.position = match;
		this.currentMatch = range.to > range.from ? match : null;
		this.currentReplaced = true;
		this.render(this.currentMatch ? [match] : [], this.currentMatch);
		this.notify();
	}

	/** Make an exact range of a mounted scene the current position (a review's "show in manuscript"). */
	reveal(path: string, range: FindRange): boolean {
		const target = this.targets.get(path);
		if (!this.open || !target || range.to > target.doc().length || range.to <= range.from) return false;
		this.moveTo({ path, ...range });
		return true;
	}

	// ----- Matching -----

	private accept(path: string): Accept {
		const target = this.targets.get(path)!;
		const doc = target.doc(), hidden = target.hidden(), options = this.options;
		return (from, to) => acceptMatch(doc, hidden, from, to, options);
	}

	private firstIn(path: string, from: number): FindRange | null {
		if (this.options.regex) return this.acceptedHits(path)?.find(hit => hit.from >= from) ?? null;
		return firstMatch(this.targets.get(path)!.doc(), this.accept(path), this.query, this.options.matchCase, from);
	}

	private lastIn(path: string, from: number, to: number): FindRange | null {
		if (this.options.regex) {
			const hits = this.acceptedHits(path) ?? [];
			for (let index = hits.length - 1; index >= 0; index--) if (hits[index]!.from >= from && hits[index]!.to <= to) return hits[index]!;
			return null;
		}
		return lastMatch(this.targets.get(path)!.doc(), this.accept(path), this.query, this.options.matchCase, from, to);
	}

	private allIn(path: string): FindRange[] | null {
		if (this.options.regex) return this.acceptedHits(path);
		return literalMatches(this.targets.get(path)!.doc(), this.accept(path), this.query, this.options.matchCase);
	}

	private orderedPaths(): string[] {
		return this.getPaths().filter(path => this.targets.has(path));
	}

	private anchorPath(): string | null {
		const active = this.getActivePath();
		if (active && this.targets.has(active) && this.getPaths().includes(active)) return active;
		return this.orderedPaths()[0] ?? null;
	}

	private sceneStarts(path: string, limit: number): number[] {
		const doc = this.targets.get(path)!.doc();
		const key = `${optionsKey(this.options)}\u0000${this.query}`;
		const cached = this.counts.get(path);
		// Hidden link ranges change only with the document, so its identity keys the cache.
		let starts = cached?.doc === doc && cached.key === key ? cached.starts : undefined;
		if (!starts) {
			if (this.options.regex) {
				const hits = this.acceptedHits(path);
				if (!hits) return [];
				starts = hits.map(hit => hit.from);
			} else starts = literalMatches(doc, this.accept(path), this.query, this.options.matchCase, FIND_COUNT_LIMIT).map(match => match.from);
			this.counts.set(path, { doc, key, starts });
		}
		return starts.length > limit ? starts.slice(0, limit) : starts;
	}

	// ----- Regular expressions -----

	private regexScene(path: string): RegexScene | null {
		const target = this.targets.get(path), scene = this.regexScenes.get(path);
		return target && scene && scene.doc === target.doc() ? scene : null;
	}

	/** This scene's regex results that are eligible matches under the current options; null until searched. */
	private acceptedHits(path: string): RegexHit[] | null {
		const scene = this.regexScene(path);
		if (!scene) return null;
		const key = optionsKey(this.options);
		if (scene.accepted?.key !== key) {
			const accept = this.accept(path);
			scene.accepted = { key, hits: scene.hits.filter(hit => accept(hit.from, hit.to)) };
		}
		return scene.accepted.hits;
	}

	private startRegex(): ManuscriptFindMatch | null {
		const compiled = compileRegex(this.query, this.options.matchCase);
		this.setCurrent(null, []);
		if (!(compiled instanceof RegExp)) {
			this.regexError = `Invalid regular expression: ${compiled.error}`;
			this.notify();
			return null;
		}
		if (!this.regexRunner) {
			this.regexError = 'Regular expressions are unavailable here.';
			this.notify();
			return null;
		}
		this.regexAdvance = true;
		this.scheduleRegex(REGEX_QUERY_DELAY_MS);
		this.notify();
		return null;
	}

	private resetRegex(): void {
		window.clearTimeout(this.regexTimer);
		this.regexTimer = undefined;
		this.regexSearch++;
		this.regexRunner?.cancel();
		this.regexRunning = false;
		this.regexScenes.clear();
		this.regexError = null;
		this.regexAdvance = false;
	}

	private scheduleRegex(delay: number): void {
		if (!this.open || !this.query || !this.options.regex || this.regexError || !this.regexRunner) return;
		window.clearTimeout(this.regexTimer);
		this.regexTimer = window.setTimeout(() => { this.regexTimer = undefined; this.runRegex(); }, delay);
	}

	/** Search the scenes whose results are missing or stale; scenes that changed meanwhile are searched again. */
	private runRegex(): void {
		const runner = this.regexRunner;
		if (!runner || !this.open || !this.query || !this.options.regex || this.regexError) return;
		const stale = this.orderedPaths().filter(path => !this.regexScene(path));
		if (!stale.length) { this.regexRunning = false; this.afterRegex(); return; }
		const docs = stale.map(path => this.targets.get(path)!.doc());
		const id = ++this.regexSearch, query = this.query, matchCase = this.options.matchCase;
		this.regexRunning = true;
		this.notify();
		runner.search({ pattern: query, matchCase, texts: docs.map(doc => doc.toString()), limit: FIND_COUNT_LIMIT }).then(result => {
			if (id !== this.regexSearch) return;
			this.regexRunning = false;
			stale.forEach((path, index) => {
				const target = this.targets.get(path);
				if (!target || target.doc() !== docs[index]) return;
				this.regexScenes.set(path, { doc: docs[index], hits: result.hits[index] ?? [], limited: result.limitedAt !== null && index >= result.limitedAt });
			});
			if (this.orderedPaths().some(path => !this.regexScene(path))) this.scheduleRegex(REGEX_EDIT_DELAY_MS);
			this.afterRegex();
		}, (error: unknown) => {
			if (id !== this.regexSearch) return;
			this.regexRunning = false;
			if (error instanceof RegexSearchError && error.kind === 'cancelled') return;
			this.regexError = error instanceof Error ? error.message : 'The regular expression failed.';
			this.regexAdvance = false;
			this.notify();
		});
	}

	private afterRegex(): void {
		if (this.regexAdvance && this.status.state === 'ready') {
			this.regexAdvance = false;
			this.findNext();
			return;
		}
		this.notify();
	}

	// ----- Presentation -----

	private moveTo(match: ManuscriptFindMatch): ManuscriptFindMatch {
		this.position = match;
		this.setCurrent(match, [match]);
		if (match.path !== this.getActivePath()) this.activatePath(match.path);
		return match;
	}

	private setCurrent(match: ManuscriptFindMatch | null, highlights: readonly ManuscriptFindMatch[]): ManuscriptFindMatch | null {
		this.currentMatch = match;
		this.currentReplaced = false;
		this.render(highlights, match);
		this.notify();
		return match;
	}

	/**
	 * Where a match is shown and selected. A match in text the editor hides (a wikilink target or delimiter, found
	 * with *Include hidden link text*) is shown on its link's visible label, because hidden text cannot display a
	 * highlight or a selection.
	 */
	private shownRange(path: string, range: FindRange): FindRange {
		if (!this.options.hiddenLinks) return range;
		const target = this.targets.get(path);
		if (!target) return range;
		let hidden = false;
		target.hidden().between(range.from, range.to, (from, to) => {
			if (from < range.to && to > range.from) { hidden = true; return false; }
			return undefined;
		});
		if (!hidden) return range;
		const region = sceneText(target.doc()).regionOverlapping(range.from, range.to);
		if (!region) return range;
		return region.display && region.display.to > region.display.from ? { ...region.display } : { from: region.from, to: region.to };
	}

	private render(matches: readonly ManuscriptFindMatch[], reveal: ManuscriptFindMatch | null): void {
		const byPath = new Map<string, FindRange[]>();
		for (const { path, from, to } of matches) {
			const ranges = byPath.get(path) ?? [];
			ranges.push(this.shownRange(path, { from, to }));
			byPath.set(path, ranges);
		}
		for (const path of this.highlighted) {
			if (!byPath.has(path)) this.targets.get(path)?.highlight([], null);
		}
		this.highlighted.clear();
		for (const [path, ranges] of byPath) {
			const target = this.targets.get(path);
			if (!target) continue;
			target.highlight(ranges, reveal?.path === path ? this.shownRange(path, reveal) : null);
			this.highlighted.add(path);
		}
	}

	private clearHighlights(): void {
		for (const path of this.highlighted) this.targets.get(path)?.highlight([], null);
		this.highlighted.clear();
	}

	private notify(): void {
		for (const listener of this.listeners) listener();
	}
}

function mapMatch(match: ManuscriptFindMatch | null, path: string, changes: ChangeDesc, caret = false): ManuscriptFindMatch | null {
	if (!match || match.path !== path) return match;
	if (!caret && editsInside(changes, match.from, match.to)) return null;
	const from = changes.mapPos(match.from, 1);
	const to = Math.max(from, changes.mapPos(match.to, -1));
	return caret || to > from ? { path, from, to } : null;
}
