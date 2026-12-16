import { comparePlotlines, plotlineNameKey, type PlotlineRecord } from './planning-plotlines';

/**
 * Scene ↔ Plotline membership (`saga-scene-plotlines`). Scene YAML owns the links; everything here is
 * derived from those entries plus the caller's link resolver, and never touches the vault.
 */

export interface PlotlineLinkTarget { target: string; alias: string | null }

/** `[[target#heading|alias]]` → its link target. Plain text is not a link and never counts as membership. */
export function parsePlotlineEntry(raw: string): PlotlineLinkTarget | null {
	const match = /^\s*\[\[([^\]|#]*)(?:#[^\]|]*)?(?:\|([^\]]*))?\]\]\s*$/u.exec(raw);
	const target = match?.[1]?.trim();
	return target ? { target, alias: match?.[2] ?? null } : null;
}

/** Last path segment of a link target without a Markdown extension. */
export function linkTargetName(target: string): string {
	return (target.split('/').pop() ?? target).replace(/\.md$/iu, '');
}

function pathName(path: string): string { return linkTargetName(path); }

/**
 * A scene's Plotline/Thread link read in the scene's own project. Obsidian's first match (`resolved`) wins when
 * it is one of `own` notes or names nothing; otherwise a target that names exactly one `own` note by name or
 * path suffix resolves to it. A Series continuation keeps the earlier segment's name, so a bare `[[Name]]`
 * written while the name was unique becomes ambiguous across books, and Obsidian may pick another book's note.
 * A link that names another book's note by a path no own note ends with keeps resolving there (never counted).
 */
export function preferOwnNote(target: string, resolved: string | null, own: readonly { path: string }[]): string | null {
	if (!resolved || own.some(note => note.path === resolved)) return resolved;
	const key = plotlineNameKey(target.replace(/\.md$/iu, '').replace(/^\/+/u, ''));
	const matches = own.filter(note => {
		const path = plotlineNameKey(note.path.replace(/\.md$/iu, ''));
		return path === key || path.endsWith(`/${key}`);
	});
	return matches.length === 1 ? matches[0]!.path : resolved;
}

/** Short label for a pill: the linked note name, or the raw text when it is not a link. */
export function plotlineEntryLabel(raw: string): string {
	const parsed = parsePlotlineEntry(raw);
	return parsed ? parsed.alias?.trim() || linkTargetName(parsed.target) : raw.trim();
}

export function plotlineLink(linktext: string, alias: string | null = null): string {
	return `[[${linktext}${alias ? `|${alias}` : ''}]]`;
}

/** Entry resolver: link target → resolved vault path, or null when Obsidian cannot resolve it. */
export type PlotlineLinkResolver = (target: string) => string | null;

export type SceneMembershipEntry =
	| { raw: string; status: 'member'; plotline: PlotlineRecord }
	| { raw: string; status: 'dangling'; reason: 'unresolved' | 'not-plotline' };

/** A link is a membership only when it resolves to a valid Plotline of this project. */
export function resolveSceneMembership(entries: readonly string[], resolve: PlotlineLinkResolver,
	plotlines: readonly PlotlineRecord[]): SceneMembershipEntry[] {
	const byPath = new Map(plotlines.map(plotline => [plotline.path, plotline]));
	return entries.map(raw => {
		const parsed = parsePlotlineEntry(raw);
		const path = parsed ? resolve(parsed.target) : null;
		const plotline = path ? byPath.get(path) : undefined;
		return plotline ? { raw, status: 'member', plotline }
			: { raw, status: 'dangling', reason: path ? 'not-plotline' : 'unresolved' };
	});
}

export interface PlotlineMembership {
	/** Plotline ID → number of scenes with at least one link to it. */
	counts: ReadonlyMap<string, number>;
	/** Plotline ID → member scene paths (Focus). */
	scenes: ReadonlyMap<string, readonly string[]>;
	/** Scene path → IDs of the valid Plotlines it belongs to, without duplicates (Scene-card line). */
	byScene: ReadonlyMap<string, readonly string[]>;
	/** Scenes whose list holds entries that are not memberships of a valid Plotline. */
	dangling: readonly { scenePath: string; entries: readonly string[] }[];
}

export function deriveMembership(scenes: Iterable<{ path: string; entries: readonly string[] }>,
	resolve: (target: string, scenePath: string) => string | null, plotlines: readonly PlotlineRecord[]): PlotlineMembership {
	const counts = new Map<string, number>();
	const members = new Map<string, string[]>();
	const byScene = new Map<string, readonly string[]>();
	const dangling: { scenePath: string; entries: string[] }[] = [];
	for (const scene of scenes) {
		if (!scene.entries.length) continue;
		const resolved = resolveSceneMembership(scene.entries, target => resolve(target, scene.path), plotlines);
		const ids = [...new Set(resolved.flatMap(entry => entry.status === 'member' ? [entry.plotline.id] : []))];
		if (ids.length) byScene.set(scene.path, ids);
		for (const id of ids) {
			counts.set(id, (counts.get(id) ?? 0) + 1);
			const paths = members.get(id);
			if (paths) paths.push(scene.path); else members.set(id, [scene.path]);
		}
		const unresolved = resolved.filter(entry => entry.status === 'dangling').map(entry => entry.raw);
		if (unresolved.length) dangling.push({ scenePath: scene.path, entries: unresolved });
	}
	dangling.sort((left, right) => left.scenePath.localeCompare(right.scenePath, undefined, { numeric: true, sensitivity: 'base' }));
	return { counts, scenes: members, byScene, dangling };
}

/** Compact Scene-card line: the first `limit` Plotlines in Storylines order, then `+N`. */
export interface ScenePlotlineLine {
	shown: readonly { name: string; color: string | null }[];
	more: number;
	/** Every member name, for the tooltip. */
	title: string;
}

export function scenePlotlineLine(ids: readonly string[], plotlines: readonly PlotlineRecord[], limit = 2): ScenePlotlineLine | null {
	const wanted = new Set(ids);
	const members = plotlines.filter(plotline => wanted.has(plotline.id)).sort(comparePlotlines);
	if (!members.length) return null;
	return { shown: members.slice(0, limit).map(({ name, color }) => ({ name, color })),
		more: Math.max(0, members.length - limit), title: members.map(plotline => plotline.name).join(', ') };
}

/** Returns the edited list, or null when nothing changes. */
function mapEntries(entries: readonly string[], replace: (raw: string, parsed: PlotlineLinkTarget) => string | null): string[] | null {
	let changed = false;
	const next = entries.map(raw => {
		const parsed = parsePlotlineEntry(raw);
		const replacement = parsed ? replace(raw, parsed) : null;
		if (replacement === null || replacement === raw) return raw;
		changed = true; return replacement;
	});
	return changed ? next : null;
}

/**
 * Live rename repair: an entry that no longer resolves and named the renamed note (full old path or its
 * old basename, case-insensitive like Obsidian's resolver) now links to the Plotline. Entries Obsidian
 * already updated resolve and stay untouched.
 */
export function repairRenamedEntries(entries: readonly string[], oldPath: string, resolves: (target: string) => boolean,
	link: (alias: string | null) => string): string[] | null {
	const oldName = pathName(oldPath).toLocaleLowerCase();
	const oldTarget = oldPath.replace(/\.md$/iu, '').toLocaleLowerCase();
	return mapEntries(entries, (_raw, parsed) => {
		if (resolves(parsed.target)) return null;
		const target = parsed.target.replace(/\.md$/iu, '').toLocaleLowerCase();
		return target === oldTarget || linkTargetName(parsed.target).toLocaleLowerCase() === oldName ? link(parsed.alias) : null;
	});
}

/** Activation repair: an unresolved link whose last path segment exactly names one valid Plotline. */
export function repairByExactName(entries: readonly string[], resolves: (target: string) => boolean,
	plotlines: readonly PlotlineRecord[], link: (plotline: PlotlineRecord, alias: string | null) => string): string[] | null {
	return mapEntries(entries, (_raw, parsed) => {
		if (resolves(parsed.target)) return null;
		const matches = plotlines.filter(plotline => plotline.name === linkTargetName(parsed.target));
		return matches.length === 1 ? link(matches[0]!, parsed.alias) : null;
	});
}

/** The UI names an entry by position and text; a list that changed underneath is refused rather than guessed. */
function entryIndex(entries: readonly string[], index: number, expected: string): number {
	if (entries[index] === expected) return index;
	throw new Error('The scene’s plotlines changed; review them and try again.');
}

export function removePlotlineEntry(entries: readonly string[], index: number, expected: string): string[] {
	const at = entryIndex(entries, index, expected);
	return entries.filter((_entry, position) => position !== at);
}

export function replacePlotlineEntry(entries: readonly string[], index: number, expected: string, link: string): string[] {
	const at = entryIndex(entries, index, expected);
	return entries.map((entry, position) => position === at ? link : entry);
}
