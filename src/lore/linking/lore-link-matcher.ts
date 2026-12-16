import { loreMatchKey } from '../lore-model';
import type { LoreCandidate, LoreResolution } from '../lore-index';
import { existingLinkRegions } from './lore-link-occurrences';
import { fullPropertyLinkRange } from './lore-link-frontmatter';
import { htmlLinkBarriers } from '../../shared/markdown-visible-text';
import { linkExclusions, type LinkExclusion } from './lore-link-exclusions';

export interface LinkEdit { from: number; to: number; text: string; }
export interface LinkOccurrence {
	/** Offsets belong only to this exact source snapshot; callers must revalidate it. */
	path: string; from: number; to: number; text: string; phrase: string;
	candidates: readonly string[]; target?: string; kind: 'match' | 'conflict' | 'link' | 'embed';
	format?: 'wiki' | 'markdown'; displayText?: string;
	failure?: string;
	covered?: boolean;
	snapshotId?: number;
}
export interface LinkPreference { projectId: string; phrase: string; candidates: string[]; target: string; }
export interface LinkPlan {
	occurrences: LinkOccurrence[]; edits: LinkEdit[];
	/** Occurrence-level exclusion markers, valid or inert (see lore-link-exclusions.ts). */
	exclusions?: LinkExclusion[];
}
export interface LinkResolver {
	all(): readonly LoreCandidate[];
	resolve(phrase: string): LoreResolution;
}
interface Trie { next: Map<string, Trie>; keys: Set<string>; }
const node = (): Trie => ({ next: new Map(), keys: new Set() });
const word = (character: string | undefined): boolean => !!character && /[\p{L}\p{N}\p{M}_]/u.test(character);

export function preferenceKey(phrase: string, candidates: readonly string[]): string {
	return JSON.stringify([loreMatchKey(phrase), [...new Set(candidates)].sort()]);
}

/** A compiled search automaton over the shared resolver's keys, never another candidate index. */
export class LoreMatcher {
	private root = node();
	constructor(private resolver: LinkResolver) {
		const keys = new Set(resolver.all().flatMap(candidate => [...candidate.keys]));
		for (const key of keys) {
			const forms = new Set([key]);
			if (/[\p{L}]$/u.test(key)) {
				forms.add(key + 's');
				if (/(?:s|x|z|ch|sh)$/u.test(key)) forms.add(key + 'es');
				if (/[^aeiou]y$/u.test(key)) forms.add(key.slice(0, -1) + 'ies');
			}
			for (const form of forms) {
				let branch = this.root;
				for (const character of form) {
					let next = branch.next.get(character);
					if (!next) { next = node(); branch.next.set(character, next); }
					branch = next;
				}
				branch.keys.add(key);
			}
		}
	}
	resolvePhrase(phrase: string): readonly string[] {
		let branch = this.root;
		for (const character of loreMatchKey(phrase)) {
			const next = branch.next.get(character);
			if (!next) return [];
			branch = next;
		}
		return [...new Set([...branch.keys].flatMap(key => this.resolver.resolve(key).candidates.map(candidate => candidate.path)))].sort();
	}

	/** Cooperative pure scan: callers control time slicing and cancellation. */
	*scan(source: string, path: string, projectId: string, preferences: readonly LinkPreference[] = []): Generator<void, LinkPlan> {
		const occurrences: LinkOccurrence[] = [];
		const choices = new Map(preferences.filter(value => value.projectId === projectId)
			.map(value => [preferenceKey(value.phrase, value.candidates), value.target]));
		const resolved = new Map<Trie, readonly string[]>();
		const linkRegions = yield* existingLinkRegions(source, path);
		const eligible = fullPropertyLinkRange(source);
		for (const region of linkRegions) if (region.occurrence && eligible(region.from, region.to)) occurrences.push(region.occurrence);
		// Kept-unlinked wording is protected like existing link markup, so neither it nor a
		// longer or shorter phrase overlapping it is linked, by any scan mode.
		const exclusions = source.includes('<!-- saga-nolink: ') ? linkExclusions(source) : [];
		const protectedRanges: { from: number; to: number }[] = exclusions.some(item => item.valid)
			? [...linkRegions, ...exclusions.filter(item => item.valid).map(item => ({ from: item.from, to: item.markerFrom }))]
				.sort((left, right) => left.from - right.from || right.to - left.to)
			: linkRegions;
		const barriers = htmlLinkBarriers(source);
		const outsideHtml = (from: number, to: number): boolean => {
			let low = 0, high = barriers.length;
			while (low < high) { const mid = (low + high) >>> 1; if (barriers[mid]!.to <= from) low = mid + 1; else high = mid; }
			const barrier = barriers[low];
			return !barrier || barrier.from >= to;
		};
		// Normalize grapheme-sized units while retaining original UTF-16 offsets.
		const chars: string[] = [], starts: number[] = [], ends: number[] = [];
		const units = /\P{M}\p{M}*|\p{M}+/gu;
		let unit: RegExpExecArray | null, operations = 0;
		while ((unit = units.exec(source))) {
			const normalized = unit[0].normalize('NFKC').toLocaleLowerCase();
			for (const character of normalized) {
				const next = /\s/u.test(character) ? ' ' : character;
				if (next === ' ' && chars[chars.length - 1] === ' ') { ends[ends.length - 1] = unit.index + unit[0].length; continue; }
				chars.push(next); starts.push(unit.index); ends.push(unit.index + unit[0].length);
			}
			if (++operations % 1024 === 0) yield;
		}
		let protectedIndex = 0;
		for (let start = 0; start < chars.length; start++) {
			const from = starts[start]!;
			while (protectedRanges[protectedIndex] && protectedRanges[protectedIndex]!.to <= from) protectedIndex++;
			const protectedRange = protectedRanges[protectedIndex];
			if (protectedRange && from >= protectedRange.from) continue;
			if (word(chars[start - 1]) && word(chars[start])) continue;
			let branch = this.root;
			for (let end = start; end < chars.length; end++) {
				if (++operations % 1024 === 0) yield;
				const next = branch.next.get(chars[end]!);
				if (!next) break;
				branch = next;
				if (!branch.keys.size || (word(chars[end]) && word(chars[end + 1]))) continue;
				const to = ends[end]!;
				if (protectedRange && to > protectedRange.from) break;
				if (!eligible(from, to) || !outsideHtml(from, to)) continue;
				// Do not split a compatibility character into several artificial matches.
				if (ends[end + 1] === to || (start > 0 && starts[start - 1] === from)) continue;
				let paths = resolved.get(branch);
				if (!paths) {
					const candidates = new Set<string>();
					for (const key of branch.keys) for (const candidate of this.resolver.resolve(key).candidates) candidates.add(candidate.path);
					paths = [...candidates].sort(); resolved.set(branch, paths);
				}
				if (!paths.length) continue;
				const text = source.slice(from, to), phrase = loreMatchKey(text);
				const preference = choices.get(preferenceKey(phrase, paths));
				const target = paths.length === 1 ? paths[0] : preference && paths.includes(preference) ? preference : undefined;
				occurrences.push({ path, from, to, text, phrase, candidates: paths,
					...(target ? { target } : {}), kind: target ? 'match' : 'conflict' });
			}
			if (++operations % 1024 === 0) yield;
		}
		const plan = yield* planLoreEditSteps(occurrences, path, true);
		if (exclusions.length) plan.exclusions = exclusions;
		return plan;
	}
}

export function planLoreEdits(occurrences: LinkOccurrence[], sourcePath: string): LinkPlan {
	const iterator = planLoreEditSteps(occurrences, sourcePath);
	for (;;) { const step = iterator.next(); if (step.done) return step.value; }
}

function* planLoreEditSteps(occurrences: LinkOccurrence[], sourcePath: string, ordered = false): Generator<void, LinkPlan> {
	const matches: LinkOccurrence[] = [];
	let operations = 0;
	for (const item of occurrences) {
		if (item.kind === 'match' || item.kind === 'conflict') matches.push(item);
		if (++operations % 512 === 0) yield;
	}
	if (!ordered) matches.sort((a, b) => a.from - b.from || b.to - a.to);
	const edits: LinkEdit[] = [];
	// A longest ambiguous phrase reserves its range; shorter phrases never decide its target.
	for (let index = 0; index < matches.length;) {
		const group = [matches[index++]!];
		let end = group[0]!.to;
		while (matches[index] && matches[index]!.from < end) {
			const item = matches[index++]!; group.push(item); end = Math.max(end, item.to);
			if (++operations % 512 === 0) yield;
		}
		const start = group[0]!.from, occupied = new Uint8Array(end - start);
		for (const item of group.sort((a, b) => (b.to - b.from) - (a.to - a.from) || a.from - b.from)) {
			if (++operations % 256 === 0) yield;
			if (occupied.subarray(item.from - start, item.to - start).some(value => value !== 0)) { item.covered = true; continue; }
			occupied.fill(1, item.from - start, item.to - start);
			if (item.kind === 'conflict') continue;
			if (item.target === sourcePath) continue;
			if (!item.target || /[[\]|#\n\r]/u.test(item.target) || /[[\]|\n\r]/u.test(item.text)) {
				item.failure = 'This matched phrase or target cannot be represented safely as a wikilink.'; continue;
			}
			edits.push({ from: item.from, to: item.to, text: `[[${item.target.replace(/\.md$/iu, '')}|${item.text}]]` });
		}
	}
	return { occurrences: occurrences.sort((a, b) => a.from - b.from || a.to - b.to), edits: edits.sort((a, b) => a.from - b.from) };
}

export function applyLinkEdits(source: string, edits: readonly LinkEdit[]): string {
	let end = 0;
	const parts: string[] = [];
	for (const edit of edits) {
		if (edit.from < end || edit.to < edit.from || edit.to > source.length) throw new Error('Invalid or overlapping link edit.');
		parts.push(source.slice(end, edit.from), edit.text); end = edit.to;
	}
	parts.push(source.slice(end)); return parts.join('');
}

/** An existing link whose path names several notes: Obsidian silently opens the first (see obsidian-links.ts). */
export function isAmbiguousLink(occurrence: LinkOccurrence): boolean {
	return occurrence.kind === 'link' && !!occurrence.target && occurrence.candidates.length > 1;
}

export function ambiguousLinkMessage(occurrence: LinkOccurrence): string {
	return `“${occurrence.phrase}” matches ${occurrence.candidates.length.toLocaleString()} notes. Choose the note this link means.`;
}

/**
 * The same link pointing at `target` by its full vault path, with its visible wording and heading/block subpath
 * unchanged. An unlabelled wikilink gains its former visible name as an explicit label; one with a subpath stays
 * unlabelled, since a label would not read the same. Null when the link cannot be represented that way.
 */
export function qualifiedLinkText(occurrence: LinkOccurrence, target: string): string | null {
	if (occurrence.kind !== 'link' || /[[\]|#^\r\n]/u.test(target)) return null;
	if (occurrence.format === 'markdown') {
		const match = /^\[([\s\S]*)\]\(\s*(<[^>\r\n]*>|[^\s()]*)\s*\)$/u.exec(occurrence.text);
		if (!match) return null;
		const destination = match[2]!.replace(/^<|>$/gu, ''), hash = destination.indexOf('#');
		const full = `${target}${hash < 0 ? '' : destination.slice(hash)}`;
		// Spaces and parentheses stay inside the angle-bracket destination form Obsidian accepts.
		return `[${match[1]}](${/[\s()]/u.test(full) ? `<${full}>` : full})`;
	}
	const match = /^\[\[([\s\S]*?)(?:(\\?\|)([\s\S]*))?\]\]$/u.exec(occurrence.text);
	if (!match) return null;
	const raw = match[1]!, hash = raw.search(/#/u), subpath = hash < 0 ? '' : raw.slice(hash), name = hash < 0 ? raw : raw.slice(0, hash);
	const path = target.replace(/\.md$/iu, '');
	if (match[2] !== undefined) return `[[${path}${subpath}${match[2]}${match[3]}]]`;
	if (subpath) return `[[${path}${subpath}]]`;
	const visible = name.slice(name.lastIndexOf('/') + 1);
	return visible ? `[[${path}|${visible}]]` : null;
}

export function unlinkOccurrence(occurrence: LinkOccurrence): LinkEdit {
	if (occurrence.kind !== 'link') throw new Error('Choose a wikilink occurrence.');
	if (occurrence.format === 'markdown') return { from: occurrence.from, to: occurrence.to, text: occurrence.displayText ?? '' };
	const inner = occurrence.text.slice(2, -2), pipe = inner.indexOf('|');
	return { from: occurrence.from, to: occurrence.to, text: occurrence.displayText ?? (pipe < 0 ? inner : inner.slice(pipe + 1)) };
}
