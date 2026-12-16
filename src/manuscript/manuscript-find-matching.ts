// What a stacked Find match may be: by default, source text the editor shows as prose. Link delimiters,
// destinations (also an alias-less link's subpath and Markdown link URLs), embeds and reference definitions are
// not matched, in any search mode; matches inside a link are its visible label only. *Include hidden link text*
// also matches inside those parts (still within one link; HTML markup and kept-unlinked markers stay excluded),
// for finding only: replacement never edits them. Options add case sensitivity, whole words and the shared
// narration/dialogue regions. Derived per-document data is cached by CodeMirror document identity.
import type { RangeSet, RangeValue, Text } from '@codemirror/state';
import type { LinkRegion } from '../lore/linking/lore-link-occurrences';
import { normalizeVisibleText, type TextRange, type VisibleText } from '../shared/markdown-visible-text';
import { dialogueQuotes, dialogueRanges, type DialogueQuotes } from '../analysis/analysis-rules';
import { linkRegions, protectedLinkRanges } from './replace/replace-plan';

export type FindRegion = 'all' | 'narration' | 'dialogue';
export interface FindOptions { matchCase: boolean; wholeWord: boolean; regex: boolean; region: FindRegion; hiddenLinks: boolean }
export const DEFAULT_FIND_OPTIONS: Readonly<FindOptions> = Object.freeze({ matchCase: false, wholeWord: false, regex: false, region: 'all', hiddenLinks: false });
export const FIND_REGIONS: readonly { id: FindRegion; label: string }[] = [
	{ id: 'all', label: 'All prose' }, { id: 'narration', label: 'Narration only' }, { id: 'dialogue', label: 'Dialogue only' },
];
export const optionsKey = (options: FindOptions): string => `${+options.matchCase}${+options.wholeWord}${+options.regex}${+options.hiddenLinks}${options.region}`;

/** Lazily derived facts about one immutable scene document. */
export class SceneText {
	private sourceText: string | undefined;
	private regionList: LinkRegion[] | undefined;
	private protectedList: TextRange[] | undefined;
	private projection: VisibleText | undefined;
	private dialogue: { quotes: DialogueQuotes; ranges: TextRange[] } | undefined;
	constructor(readonly doc: Text) {}
	get source(): string { return this.sourceText ??= this.doc.toString(); }
	get regions(): LinkRegion[] { return this.regionList ??= linkRegions(this.source, true); }
	get protectedRanges(): TextRange[] { return this.protectedList ??= protectedLinkRanges(this.regions); }
	get visible(): VisibleText { return this.projection ??= normalizeVisibleText(this.source, { bodyOnly: true }); }
	/** The shared recognizer's passages under the active quotation convention (D2); a convention change recomputes them. */
	get dialogueRanges(): TextRange[] {
		const quotes = dialogueQuotes();
		if (this.dialogue?.quotes !== quotes) this.dialogue = { quotes, ranges: dialogueRanges(this.visible.text, quotes) };
		return this.dialogue.ranges;
	}
	/** The link whose visible label contains [from, to], if any. */
	linkAt(from: number, to: number): LinkRegion | null {
		if (!this.source.includes('[')) return null;
		return this.regions.find(region => region.display && region.display.from <= from && to <= region.display.to) ?? null;
	}
	/** The link region overlapping [from, to], if any (link regions never overlap each other). */
	regionOverlapping(from: number, to: number): LinkRegion | null {
		if (!this.source.includes('[')) return null;
		const regions = this.regions;
		let low = 0, high = regions.length;
		while (low < high) { const mid = (low + high) >>> 1; if (regions[mid]!.to <= from) low = mid + 1; else high = mid; }
		const region = regions[low];
		return region && region.from < Math.max(to, from + 1) ? region : null;
	}
	/** Whether [from, to] touches a part of a link that is not its visible label. */
	inHiddenLinkText(from: number, to: number): boolean {
		return this.source.includes('[') && overlapsSorted(this.protectedRanges, from, to);
	}
}

const scenes = new WeakMap<Text, SceneText>();
export function sceneText(doc: Text): SceneText {
	let scene = scenes.get(doc);
	if (!scene) { scene = new SceneText(doc); scenes.set(doc, scene); }
	return scene;
}

function overlapsSorted(ranges: readonly TextRange[], from: number, to: number): boolean {
	let low = 0, high = ranges.length;
	while (low < high) { const mid = (low + high) >>> 1; if (ranges[mid]!.to <= from) low = mid + 1; else high = mid; }
	for (let index = low; index < ranges.length && ranges[index]!.from < to; index++) if (ranges[index]!.to > from) return true;
	return false;
}

const WORD_BEFORE = /[\p{L}\p{N}\p{M}_]$/u, WORD_AFTER = /^[\p{L}\p{N}\p{M}_]/u;

/** Whether [from, to] is an eligible match in `doc`; `hidden` is the editor's own hidden-markup range set. */
export function acceptMatch(doc: Text, hidden: RangeSet<RangeValue>, from: number, to: number, options: FindOptions): boolean {
	if (to <= from) return false;
	const scene = sceneText(doc);
	// With hidden link text included, a match lies wholly inside one link or wholly outside links.
	const link = options.hiddenLinks ? scene.regionOverlapping(from, to) : null;
	if (link && (from < link.from || to > link.to)) return false;
	let clear = true;
	hidden.between(from, to, (hiddenFrom, hiddenTo) => {
		// The editor hides a wikilink's target and delimiters; included on request. Other hidden markup never matches.
		if (link && hiddenFrom >= link.from && hiddenTo <= link.to) return undefined;
		if (hiddenFrom < to && hiddenTo > from) { clear = false; return false; }
		return undefined;
	});
	if (!clear) return false;
	if (!options.hiddenLinks && scene.inHiddenLinkText(from, to)) return false;
	if (options.wholeWord) {
		const first = doc.sliceString(from, Math.min(to, from + 2)), last = doc.sliceString(Math.max(from, to - 2), to);
		if (WORD_AFTER.test(first) && WORD_BEFORE.test(doc.sliceString(Math.max(0, from - 2), from))) return false;
		if (WORD_BEFORE.test(last) && WORD_AFTER.test(doc.sliceString(to, Math.min(doc.length, to + 2)))) return false;
	}
	if (options.region !== 'all') {
		// Hidden link text belongs to the region of its link's visible label.
		const range = link && scene.inHiddenLinkText(from, to) ? scene.visible.visibleRange(link.from, link.to) : scene.visible.visibleRange(from, to);
		if (range.to <= range.from) return false;
		const dialogue = scene.dialogueRanges;
		const inside = dialogue.some(region => region.from <= range.from && range.to <= region.to);
		if (options.region === 'dialogue' ? !inside : overlapsSorted(dialogue, range.from, range.to)) return false;
	}
	return true;
}
