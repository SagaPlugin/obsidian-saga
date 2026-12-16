// The shared safe replacement planner (manuscript Find and Replace now, Consistency corrections later). Given one
// scene's authoritative editor text and exact occurrence ranges with their final replacement wording, it decides
// each occurrence's effect under the chosen link handling and composes the actual source edits. Every plan is
// checked in context before it can be dispatched: the new visible text must equal the old visible text with exactly
// the reviewed substitutions, and the link structure must be unchanged apart from explicitly removed links. Pure:
// no editor, vault or DOM access. Link parsing is the Lore subsystem's `existingLinkRegions`; visible text is the
// shared projection, so hidden link targets, delimiters, markup and frontmatter are never prose.
import { existingLinkRegions, type LinkRegion } from '../../lore/linking/lore-link-occurrences';
import { normalizeVisibleText, splitFrontmatter, type TextRange } from '../../shared/markdown-visible-text';

export type LinkMode = 'preserve' | 'remove' | 'skip';
export const LINK_MODES: readonly { id: LinkMode; label: string; description: string }[] = [
	{ id: 'preserve', label: 'Preserve links', description: 'Change only the visible wording and keep each link’s destination.' },
	{ id: 'remove', label: 'Remove links', description: 'Change the wording and remove the internal link around it. Lore linking may link the new wording later under its normal rules.' },
	{ id: 'skip', label: 'Skip links', description: 'Leave linked wording unchanged and replace only ordinary prose.' },
];
export const isLinkMode = (value: unknown): value is LinkMode => LINK_MODES.some(mode => mode.id === value);

/** One occurrence to replace: an exact source range and its final wording (or why no wording could be produced). */
export interface ReplacementRequest { id: number; from: number; to: number; replacement: string; error?: string }

/**
 * `text`: ordinary prose. `label`: a link's visible label changed, destination kept. `label-added`: an alias-less
 * wikilink gained an explicit label so its destination stays the same. `unlinked`: Remove links removed the
 * internal link around the new wording. `skipped`: Skip links left linked wording alone. `refused`: unsafe.
 */
export type OccurrenceEffect = 'text' | 'label' | 'label-added' | 'unlinked' | 'skipped' | 'refused';
export type LinkKind = 'wiki' | 'markdown' | 'external';

export interface OccurrenceLink { kind: LinkKind; markup: string; target: string; result: string | null }

export interface PlannedOccurrence {
	id: number;
	from: number;
	to: number;
	original: string;
	replacement: string;
	effect: OccurrenceEffect;
	reason?: string;
	link?: OccurrenceLink;
	/** The occurrence in the scene's visible text, for excerpts. */
	visibleFrom: number;
	visibleTo: number;
}

/** One actual source change; several occurrences in one link share it. */
export interface SourceEdit { from: number; to: number; insert: string; original: string; occurrences: number[] }

export interface ScenePlan {
	source: string;
	result: string;
	occurrences: PlannedOccurrence[];
	edits: SourceEdit[];
	/** The scene's visible text before the edits (excerpts and their context). */
	visibleText: string;
}

export interface ScenePlanInput {
	source: string;
	/** A stacked scene body (true) or a full native document whose frontmatter is protected (false). */
	bodyOnly: boolean;
	requests: readonly ReplacementRequest[];
	linkMode: LinkMode;
	/** Comment anchors: an edit may lie outside an anchor or strictly inside it, never across its edges. */
	anchors?: readonly TextRange[];
}

/** Individual edits examined after a combined check fails, before the whole scene is refused. */
const ISOLATION_LIMIT = 100;

/** Link regions of the body with full-source offsets, as the visible-text projection finds them. */
export function linkRegions(source: string, bodyOnly: boolean): LinkRegion[] {
	const offset = bodyOnly ? 0 : splitFrontmatter(source).frontmatter.length;
	const scan = existingLinkRegions(offset ? source.slice(offset) : source, '');
	let step; do { step = scan.next(); } while (!step.done);
	if (!offset) return step.value;
	return step.value.map(region => ({ ...region, from: region.from + offset, to: region.to + offset,
		...(region.display ? { display: { from: region.display.from + offset, to: region.display.to + offset } } : {}) }));
}

/** Source ranges inside links that are not visible wording: delimiters, destinations, embeds, reference definitions. */
export function protectedLinkRanges(regions: readonly LinkRegion[]): TextRange[] {
	const ranges: TextRange[] = [];
	for (const region of regions) {
		if (!region.display) { ranges.push({ from: region.from, to: region.to }); continue; }
		if (region.display.from > region.from) ranges.push({ from: region.from, to: region.display.from });
		if (region.to > region.display.to) ranges.push({ from: region.display.to, to: region.to });
	}
	return ranges.sort((left, right) => left.from - right.from || left.to - right.to);
}

export function linkKind(region: LinkRegion): LinkKind | null {
	if (!region.display) return null;
	if (!region.occurrence) return 'external';
	if (region.occurrence.kind !== 'link') return null;
	return region.occurrence.format === 'wiki' ? 'wiki' : 'markdown';
}

const wikiInner = (source: string, region: LinkRegion): string => source.slice(region.from + 2, region.to - 2);
const isAliased = (source: string, region: LinkRegion): boolean => wikiInner(source, region).includes('|');

function linkTarget(source: string, region: LinkRegion, kind: LinkKind): string {
	if (kind === 'wiki') { const inner = wikiInner(source, region), pipe = inner.indexOf('|'); return pipe < 0 ? inner : inner.slice(0, pipe); }
	const tail = source.slice(region.display!.to + 1, region.to);
	return tail.replace(/^\(\s*<?|>?\s*\)$/gu, '').replace(/^\[|\]$/gu, '') || source.slice(region.display!.from, region.display!.to);
}

/** The structural identity of a link: everything but its visible label; wikilinks by destination (with subpath). */
function linkSignature(source: string, region: LinkRegion): string {
	const kind = linkKind(region);
	if (kind === 'wiki') return `wiki\u0000${linkTarget(source, region, 'wiki')}`;
	if (!region.display) return `fixed\u0000${source.slice(region.from, region.to)}`;
	return `${kind ?? 'other'}\u0000${source.slice(region.from, region.display.from)}\u0000${source.slice(region.display.to, region.to)}`;
}

function labelProblem(kind: LinkKind, label: string): string | null {
	if (!label.trim()) return 'The link label would be empty. Choose Remove links to unlink this wording.';
	if (/[\r\n]/u.test(label)) return 'A link label cannot contain a line break.';
	if (kind === 'wiki' && /[[\]|]/u.test(label)) return 'This wording cannot be a wikilink label (it contains [, ] or |).';
	if (kind !== 'wiki') {
		let depth = 0;
		for (let index = 0; index < label.length; index++) {
			if (label[index] === '\\') { index++; continue; }
			if (label[index] === '[') depth++;
			if (label[index] === ']' && --depth < 0) break;
		}
		if (depth !== 0) return 'This wording would unbalance the link label’s brackets.';
	}
	return null;
}

const isHigh = (code: number) => code >= 0xd800 && code <= 0xdbff;
const isLow = (code: number) => code >= 0xdc00 && code <= 0xdfff;

/** The smallest edit turning `original` (at `from`) into `insert`: shared prefix and suffix are kept in place. */
function minimalEdit(from: number, original: string, insert: string): { from: number; to: number; insert: string; original: string } {
	const limit = Math.min(original.length, insert.length);
	let prefix = 0;
	while (prefix < limit && original.charCodeAt(prefix) === insert.charCodeAt(prefix)) prefix++;
	if (prefix > 0 && isHigh(original.charCodeAt(prefix - 1))) prefix--;
	let suffix = 0;
	while (suffix < limit - prefix && original.charCodeAt(original.length - 1 - suffix) === insert.charCodeAt(insert.length - 1 - suffix)) suffix++;
	if (suffix > 0 && isLow(original.charCodeAt(original.length - suffix))) suffix--;
	return { from: from + prefix, to: from + original.length - suffix, insert: insert.slice(prefix, insert.length - suffix),
		original: original.slice(prefix, original.length - suffix) };
}

export function applySourceEdits(source: string, edits: readonly { from: number; to: number; insert: string }[]): string {
	let cursor = 0;
	const parts: string[] = [];
	for (const edit of edits) {
		if (edit.from < cursor || edit.to < edit.from || edit.to > source.length) throw new Error('Invalid or overlapping replacement edit.');
		parts.push(source.slice(cursor, edit.from), edit.insert);
		cursor = edit.to;
	}
	parts.push(source.slice(cursor));
	return parts.join('');
}

/**
 * Comments map their anchors through editor changes; a change that removes an anchor's first or last character, or
 * the whole anchor, would detach it. A pure insertion, or a change strictly inside the anchor, keeps it attached.
 */
function crossesAnchor(edit: { from: number; to: number }, anchors: readonly TextRange[]): boolean {
	if (edit.from === edit.to) return false;
	return anchors.some(anchor => edit.from < anchor.to && edit.to > anchor.from && !(edit.from > anchor.from && edit.to < anchor.to));
}

/** Plan one scene's replacements. Never throws for unsafe input: unsafe occurrences are refused with a reason. */
export function planSceneReplacement(input: ScenePlanInput): ScenePlan {
	const { source, bodyOnly, linkMode } = input;
	const bodyStart = bodyOnly ? 0 : splitFrontmatter(source).frontmatter.length;
	const regions = linkRegions(source, bodyOnly);
	const visible = normalizeVisibleText(source, { bodyOnly });
	const occurrences: PlannedOccurrence[] = [];
	const refuse = (occurrence: PlannedOccurrence, reason: string) => { occurrence.effect = 'refused'; occurrence.reason = reason; };
	const texts: PlannedOccurrence[] = [];
	const linked = new Map<LinkRegion, PlannedOccurrence[]>();
	let end = -1, regionIndex = 0;
	for (const request of [...input.requests].sort((left, right) => left.from - right.from || left.to - right.to)) {
		const range = request.from >= 0 && request.to <= source.length ? visible.visibleRange(request.from, request.to) : { from: 0, to: 0 };
		const occurrence: PlannedOccurrence = { id: request.id, from: request.from, to: request.to, original: source.slice(request.from, request.to),
			replacement: request.replacement, effect: 'text', visibleFrom: range.from, visibleTo: range.to };
		occurrences.push(occurrence);
		if (request.error !== undefined) { refuse(occurrence, request.error); continue; }
		if (request.from < 0 || request.to > source.length || request.to <= request.from) { refuse(occurrence, 'The match is empty or outside the scene.'); continue; }
		if (request.from < end) { refuse(occurrence, 'This match overlaps another one.'); continue; }
		end = request.to;
		if (request.from < bodyStart) { refuse(occurrence, 'Properties are not prose.'); continue; }
		while (regions[regionIndex] && regions[regionIndex]!.to <= request.from) regionIndex++;
		let region: LinkRegion | undefined;
		for (let index = regionIndex; index < regions.length && regions[index]!.from < request.to; index++) {
			if (regions[index]!.to > request.from) { region = regions[index]; break; }
		}
		if (region) {
			const kind = linkKind(region);
			if (request.from < region.from || request.to > region.to) { refuse(occurrence, 'The match crosses link syntax.'); continue; }
			if (!kind || request.from < region.display!.from || request.to > region.display!.to) { refuse(occurrence, 'Hidden link text (destinations, link syntax, embeds) is found but never replaced.'); continue; }
			occurrence.link = { kind, markup: source.slice(region.from, region.to), target: linkTarget(source, region, kind), result: null };
		}
		const sources = visible.sourceRanges(range.from, range.to);
		if (sources.length !== 1 || sources[0]!.from !== request.from || sources[0]!.to !== request.to || visible.text.slice(range.from, range.to) !== occurrence.original) {
			refuse(occurrence, 'The match includes formatting or other hidden Markdown.'); continue;
		}
		if (!region) { texts.push(occurrence); continue; }
		if (linkMode === 'skip') { occurrence.effect = 'skipped'; occurrence.reason = 'Linked wording is skipped.'; continue; }
		const members = linked.get(region) ?? [];
		members.push(occurrence);
		linked.set(region, members);
	}

	interface Candidate { edit: SourceEdit; members: PlannedOccurrence[]; removes?: LinkRegion }
	const candidates: Candidate[] = [];
	for (const occurrence of texts) {
		const edit = minimalEdit(occurrence.from, occurrence.original, occurrence.replacement);
		candidates.push({ edit: { ...edit, occurrences: [occurrence.id] }, members: [occurrence] });
	}
	for (const [region, members] of linked) {
		const kind = linkKind(region)!, display = region.display!;
		let label = '', cursor = display.from;
		for (const member of members) { label += source.slice(cursor, member.from) + member.replacement; cursor = member.to; }
		label += source.slice(cursor, display.to);
		const markup = source.slice(region.from, region.to);
		if (linkMode === 'remove' && kind !== 'external') {
			for (const member of members) { member.effect = 'unlinked'; member.link!.result = label; }
			candidates.push({ edit: { from: region.from, to: region.to, insert: label, original: markup, occurrences: members.map(member => member.id) }, members, removes: region });
			continue;
		}
		const problem = labelProblem(kind, label);
		if (problem) { for (const member of members) refuse(member, problem); continue; }
		let edit: { from: number; to: number; insert: string; original: string };
		if (kind === 'wiki' && !isAliased(source, region)) {
			// Keep the destination: an alias-less link gains an explicit label.
			edit = { from: region.to - 2, to: region.to - 2, insert: `|${label}`, original: '' };
			for (const member of members) member.effect = 'label-added';
		} else {
			edit = minimalEdit(display.from, source.slice(display.from, display.to), label);
			for (const member of members) member.effect = 'label';
		}
		const result = applySourceEdits(markup, [{ from: edit.from - region.from, to: edit.to - region.from, insert: edit.insert }]);
		for (const member of members) {
			member.link!.result = result;
			if (kind === 'external' && linkMode === 'remove') member.reason = 'External links are kept; only their label changes.';
		}
		candidates.push({ edit: { ...edit, occurrences: members.map(member => member.id) }, members });
	}
	candidates.sort((left, right) => left.edit.from - right.edit.from);

	const anchors = input.anchors ?? [];
	let accepted = candidates.filter(candidate => {
		if (!crossesAnchor(candidate.edit, anchors)) return true;
		for (const member of candidate.members) refuse(member, 'A comment is anchored across this text; edit it by hand to keep the comment attached.');
		return false;
	});

	const oldSignatures = regions.map(region => linkSignature(source, region));
	const check = (subset: readonly Candidate[]): boolean => {
		const result = applySourceEdits(source, subset.map(candidate => candidate.edit));
		if (!bodyOnly && splitFrontmatter(result).frontmatter !== source.slice(0, bodyStart)) return false;
		let expected = '', cursor = 0;
		const members = subset.flatMap(candidate => candidate.members).sort((left, right) => left.visibleFrom - right.visibleFrom);
		for (const member of members) { expected += visible.text.slice(cursor, member.visibleFrom) + member.replacement; cursor = member.visibleTo; }
		expected += visible.text.slice(cursor);
		if (normalizeVisibleText(result, { bodyOnly }).text !== expected) return false;
		const removed = new Set(subset.flatMap(candidate => candidate.removes ? [candidate.removes] : []));
		const kept = oldSignatures.filter((_signature, index) => !removed.has(regions[index]!));
		const next = linkRegions(result, bodyOnly).map(region => linkSignature(result, region));
		return next.length === kept.length && next.every((signature, index) => signature === kept[index]);
	};
	if (accepted.length && !check(accepted)) {
		if (accepted.length > ISOLATION_LIMIT) {
			for (const candidate of accepted) for (const member of candidate.members) refuse(member, 'These replacements would change Markdown structure in this scene.');
			accepted = [];
		} else {
			accepted = accepted.filter(candidate => {
				if (check([candidate])) return true;
				for (const member of candidate.members) refuse(member, 'The replacement would change formatting, links or other Markdown here.');
				return false;
			});
			if (accepted.length && !check(accepted)) {
				for (const candidate of accepted) for (const member of candidate.members) refuse(member, 'These replacements interact with the surrounding Markdown.');
				accepted = [];
			}
		}
	}
	// A refused member of a link refuses the link's whole composed edit.
	accepted = accepted.filter(candidate => candidate.members.every(member => member.effect !== 'refused'));
	const edits = accepted.map(candidate => candidate.edit);
	return { source, result: applySourceEdits(source, edits), occurrences, edits, visibleText: visible.text };
}

/** Occurrences that change the text. */
export const changesText = (occurrence: PlannedOccurrence): boolean =>
	occurrence.effect === 'text' || occurrence.effect === 'label' || occurrence.effect === 'label-added' || occurrence.effect === 'unlinked';
