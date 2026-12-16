import { loreTypeResolver, type LoreTypeCatalog } from '../lore/types/lore-type-identity';
import { BUILT_IN_LORE_TYPE_PROPERTIES, loreTypeKey, type LoreTypeProperty } from '../lore/types/lore-type-properties';
import { SCENE_FIELDS } from './scenes/planning-scene-fields';

/** Presentation-only lore filtering for the Plot panel's scene fields. */
export type PlotLoreSection = 'character' | 'location' | 'other' | { readonly type: string };

export interface PlotLoreCandidate {
	readonly loreType: string | null;
}

/** Section key of Other lore: unclassified lore, assigned through `saga-lore`. */
export const OTHER_LORE_KEY = '';
export const OTHER_LORE_LABEL = 'Other lore';

/** Case/width-insensitive lore-type key, matching how configured types are deduplicated. */
export function plotLoreTypeKey(type: string | null | undefined): string {
	return loreTypeKey(type);
}

/** Character/Location always have their own rows backed by `saga-characters`/`saga-locations`. */
function dedicated(key: string): boolean { return Object.prototype.hasOwnProperty.call(BUILT_IN_LORE_TYPE_PROPERTIES, key); }

export function filterPlotLoreCandidates<T extends PlotLoreCandidate>(
	candidates: readonly T[], section: PlotLoreSection, catalog?: LoreTypeCatalog | null,
): T[] {
	const resolve = loreTypeResolver(catalog);
	return candidates.filter(candidate => {
		const resolved = catalog ? resolve(candidate.loreType) : null;
		const type = plotLoreTypeKey(resolved?.label ?? candidate.loreType);
		const property = catalog?.loreTypeProperties?.[type];
		if (section === 'location') return catalog ? resolved?.status === 'eligible' : type === section;
		if (section === 'character') return catalog ? resolved?.status !== 'unresolved' && (type === section || property === 'saga-characters') : type === section;
		// Other lore offers only unclassified notes; any classified note belongs to its own type's section.
		if (section === 'other') return type === OTHER_LORE_KEY;
		return type === plotLoreTypeKey(section.type) && !dedicated(type) && property !== 'saga-locations' && property !== 'saga-characters' && resolved?.status !== 'unresolved';
	});
}

export interface PlotLoreTypeSection {
	readonly key: string;
	readonly label: string;
	/** The type's own stable scene property (`saga-lore` for Other lore); the section reads and writes only this list. */
	readonly property: string;
	readonly section: PlotLoreSection;
	/** The assignments stored in `property`, in stored order. */
	readonly entries: readonly string[];
}

/**
 * Scene-details sections for the configured non-Character/Location Lore types, each backed by its own
 * scene property, then Other lore backed by `saga-lore`. Only sections with assignments, plus those just
 * added in this view (`added`), are shown, in catalog order. Other lore shows every stored `saga-lore`
 * entry, including notes classified after they were assigned; cleaning those up is left to the user.
 */
export function plotLoreTypeSections(configured: readonly LoreTypeProperty[],
	assignments: Readonly<Record<string, readonly string[]>>, added: ReadonlySet<string> = new Set(),
	other: readonly string[] = []): PlotLoreTypeSection[] {
	const sections: PlotLoreTypeSection[] = configured.flatMap(entry => {
		if ((dedicated(entry.key) || ['saga-locations', 'saga-characters'].includes(entry.property))) return [];
		const entries = assignments[entry.property] ?? [];
		return entries.length || added.has(entry.key) ? [{ key: entry.key, label: entry.type, property: entry.property,
			section: { type: entry.type }, entries }] : [];
	});
	if (other.length || added.has(OTHER_LORE_KEY))
		sections.push({ key: OTHER_LORE_KEY, label: OTHER_LORE_LABEL, property: 'saga-lore', section: 'other', entries: other });
	return sections;
}

/** Types offered by Add lore type: configured non-Character/Location types without a section yet, then Other lore. */
export function plotLoreTypeChoices(configured: readonly LoreTypeProperty[], shown: ReadonlySet<string>): { key: string; label: string }[] {
	const choices = configured.filter(entry => !(dedicated(entry.key) || ['saga-locations', 'saga-characters'].includes(entry.property)) && !shown.has(entry.key))
		.map(entry => ({ key: entry.key, label: entry.type }));
	if (!shown.has(OTHER_LORE_KEY)) choices.push({ key: OTHER_LORE_KEY, label: OTHER_LORE_LABEL });
	return choices;
}

/** Minimal link cache of a scene: Obsidian's `CachedMetadata` body links, embeds and frontmatter links. */
export interface SceneLinkCache {
	readonly links?: readonly { readonly link: string }[];
	readonly embeds?: readonly { readonly link: string }[];
	readonly frontmatterLinks?: readonly { readonly key: string; readonly link: string }[];
}

/**
 * Lore paths the scene mentions, from Obsidian's link cache (the same resolved links as "Also linked in
 * scene"); no parsing of its own. Links held by Saga's own assignment properties (`ignoredProperties`, and
 * their list items `key.N`) are explicit assignments, not mentions, so they never count.
 */
export function sceneMentionedPaths(cache: SceneLinkCache | null | undefined, resolve: (link: string) => string | null,
	ignoredProperties: ReadonlySet<string>): Set<string> {
	const mentioned = new Set<string>();
	if (!cache) return mentioned;
	const add = (link: string) => {
		const target = resolve(link.split('#')[0] ?? '');
		if (target) mentioned.add(target);
	};
	for (const entry of cache.links ?? []) add(entry.link);
	for (const entry of cache.embeds ?? []) add(entry.link);
	for (const entry of cache.frontmatterLinks ?? []) {
		const dot = entry.key.indexOf('.');
		if (!ignoredProperties.has(dot < 0 ? entry.key : entry.key.slice(0, dot))) add(entry.link);
	}
	return mentioned;
}

/** The slice of Obsidian's `MetadataCache` the scene-mention helper reads. */
export interface SceneMentionMetadata {
	getCache(path: string): SceneLinkCache | null;
	getFirstLinkpathDest(link: string, sourcePath: string): { readonly path: string } | null;
}

/**
 * Lore paths linked from a scene's text, shared by the Plot lore pickers and Add timeline event: Saga's own
 * assignment properties (and every active Lore type's property) are not mentions.
 */
export function sceneMentionedLore(metadata: SceneMentionMetadata, path: string,
	loreTypeProperties: readonly Pick<LoreTypeProperty, 'property'>[]): Set<string> {
	const ignored = new Set<string>([SCENE_FIELDS.pov, SCENE_FIELDS.characters, SCENE_FIELDS.locations, SCENE_FIELDS.lore,
		SCENE_FIELDS.plotlines, SCENE_FIELDS.threads, ...loreTypeProperties.map(entry => entry.property)]);
	return sceneMentionedPaths(metadata.getCache(path), link => metadata.getFirstLinkpathDest(link, path)?.path ?? null, ignored);
}

export const MENTIONED_IN_SCENE_LABEL = 'Mentioned in this scene';

/**
 * Presentation-only ranking for the Plot and Add timeline event lore pickers: candidates the scene mentions move above the others,
 * each group keeping the caller's order, and carry the mention indicator. Nothing else about a candidate changes.
 */
export function rankMentionedCandidates<T extends { readonly path: string }>(candidates: readonly T[],
	mentioned: ReadonlySet<string>): (T & { indicator?: { icon: string; label: string } })[] {
	const indicator = { icon: 'at-sign', label: MENTIONED_IN_SCENE_LABEL };
	const first = candidates.filter(candidate => mentioned.has(candidate.path)).map(candidate => ({ ...candidate, indicator }));
	return [...first, ...candidates.filter(candidate => !mentioned.has(candidate.path))];
}
