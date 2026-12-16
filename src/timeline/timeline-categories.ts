import { TFile, TFolder, type App } from 'obsidian';

/**
 * Timeline categories: a configurable catalog owned like the Lore-type catalog (standalone project, or the Series
 * for its members). Events reference a category by its stable ID, never by its display name, so renaming or
 * restyling a category never touches event notes, and deleting one leaves the events' stored IDs in place.
 */

/** Saga-owned event-note property that holds the category's stable ID. */
export const TIMELINE_CATEGORY_PROPERTY = 'saga-timeline-category';
export const DEFAULT_TIMELINE_CATEGORY_ICON = 'tag';

export interface TimelineCategory {
	/** Stable identity; assigned once and never derived from the name. */
	id: string;
	name: string;
	/** Lucide icon ID. */
	icon: string;
	/** Optional `#rrggbb`; unset means neutral theme styling. */
	color?: string;
}

export interface TimelineCategoryInput {
	name: string;
	icon?: string;
	color?: string | null;
}

export type TimelineCategoryResolution =
	| { status: 'none' }
	| { status: 'resolved'; category: TimelineCategory }
	/** The event names an ID the catalog no longer (or never) had; the stored value is kept as-is. */
	| { status: 'unresolved'; id: string };

const CATEGORY_ID = /^tc-[a-z0-9-]{4,64}$/u;

export function createTimelineCategoryId(): string {
	const uuid = typeof window !== 'undefined' ? window.crypto?.randomUUID?.() : undefined;
	return uuid ? `tc-${uuid}` : `tc-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}

export function validTimelineCategoryId(value: unknown): value is string {
	return typeof value === 'string' && CATEGORY_ID.test(value);
}

export function timelineCategoryName(value: unknown): string {
	return typeof value === 'string' ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : '';
}

/** `#rgb`/`#rrggbb` (any case) → lowercase `#rrggbb`; anything else → undefined. */
export function normalizeTimelineCategoryColor(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim().toLowerCase();
	if (/^#[0-9a-f]{6}$/u.test(trimmed)) return trimmed;
	if (/^#[0-9a-f]{3}$/u.test(trimmed)) return `#${[...trimmed.slice(1)].map(digit => digit + digit).join('')}`;
	return undefined;
}

function iconId(value: unknown): string {
	return typeof value === 'string' && /^[a-z0-9-]+$/u.test(value.trim()) ? value.trim() : DEFAULT_TIMELINE_CATEGORY_ICON;
}

function nameKey(name: string): string { return name.toLocaleLowerCase(); }

function category(id: string, name: string, icon: unknown, color: unknown): TimelineCategory {
	const normalizedColor = normalizeTimelineCategoryColor(color);
	return { id, name, icon: iconId(icon), ...(normalizedColor ? { color: normalizedColor } : {}) };
}

/**
 * Repairs a stored catalog: malformed entries drop, a duplicate ID keeps its first entry, an entry without a
 * usable name keeps its ID under a placeholder name (events may reference it), icons fall back to the default,
 * invalid colors are cleared. Order is preserved. Idempotent.
 */
export function normalizeTimelineCategories(stored: unknown): TimelineCategory[] {
	if (!Array.isArray(stored)) return [];
	const ids = new Set<string>();
	const result: TimelineCategory[] = [];
	for (const entry of stored) {
		if (!entry || typeof entry !== 'object') continue;
		const source = entry as Partial<Record<keyof TimelineCategory, unknown>>;
		if (!validTimelineCategoryId(source.id) || ids.has(source.id)) continue;
		ids.add(source.id);
		result.push(category(source.id, timelineCategoryName(source.name) || 'Untitled category', source.icon, source.color));
	}
	return result;
}

export function sameTimelineCategories(stored: unknown, normalized: readonly TimelineCategory[]): boolean {
	return JSON.stringify(stored) === JSON.stringify(normalized);
}

function assertUniqueName(catalog: readonly TimelineCategory[], name: string, exceptId?: string): void {
	if (!name) throw new Error('Category name cannot be empty.');
	if (catalog.some(entry => entry.id !== exceptId && nameKey(entry.name) === nameKey(name))) {
		throw new Error('A Timeline category with that name already exists.');
	}
}

/** Adds a category with a fresh stable ID (never one already in the catalog). */
export function addTimelineCategory(catalog: readonly TimelineCategory[], input: TimelineCategoryInput,
	createId: () => string = createTimelineCategoryId): { categories: TimelineCategory[]; category: TimelineCategory } {
	const name = timelineCategoryName(input.name);
	assertUniqueName(catalog, name);
	let id = createId();
	while (!validTimelineCategoryId(id) || catalog.some(entry => entry.id === id)) id = createTimelineCategoryId();
	const added = category(id, name, input.icon, input.color);
	return { categories: [...catalog, added], category: added };
}

/** Changes name/icon/color in place; the ID (and so every event reference) is unchanged. `color: null` clears it. */
export function editTimelineCategory(catalog: readonly TimelineCategory[], id: string,
	patch: Partial<TimelineCategoryInput>): TimelineCategory[] {
	const current = catalog.find(entry => entry.id === id);
	if (!current) throw new Error('That Timeline category no longer exists.');
	const name = patch.name === undefined ? current.name : timelineCategoryName(patch.name);
	assertUniqueName(catalog, name, id);
	const next = category(id, name, patch.icon ?? current.icon, patch.color === undefined ? current.color : patch.color);
	return catalog.map(entry => entry.id === id ? next : entry);
}

/** Removes the catalog entry only; event notes keep the ID and read as unresolved. */
export function removeTimelineCategory(catalog: readonly TimelineCategory[], id: string): TimelineCategory[] {
	return catalog.filter(entry => entry.id !== id);
}

/** The category ID an event property value carries: a trimmed non-empty string (the first entry of a list). */
export function timelineCategoryReference(value: unknown): string | null {
	const raw: unknown = Array.isArray(value) ? (value as unknown[])[0] : value;
	if (typeof raw !== 'string') return null;
	const trimmed = raw.trim();
	return trimmed || null;
}

export function resolveTimelineCategory(catalog: readonly TimelineCategory[], value: unknown): TimelineCategoryResolution {
	const id = timelineCategoryReference(value);
	if (!id) return { status: 'none' };
	const found = catalog.find(entry => entry.id === id);
	return found ? { status: 'resolved', category: found } : { status: 'unresolved', id };
}

/** Reads the category property from event frontmatter, matching the key case-insensitively like Obsidian Properties. */
export function timelineEventCategoryValue(frontmatter: Record<string, unknown> | null | undefined): unknown {
	if (!frontmatter) return undefined;
	const wanted = nameKey(TIMELINE_CATEGORY_PROPERTY);
	const key = Object.keys(frontmatter).find(candidate => nameKey(candidate.trim()) === wanted);
	return key === undefined ? undefined : frontmatter[key];
}

/** How many of the given event frontmatter records reference this category ID. */
export function countTimelineCategoryUsage(events: Iterable<Record<string, unknown> | null | undefined>, id: string): number {
	let count = 0;
	for (const frontmatter of events) {
		if (timelineCategoryReference(timelineEventCategoryValue(frontmatter)) === id) count++;
	}
	return count;
}

/**
 * Event notes referencing a category, read from the metadata cache of the given `<project folder>/Timeline/Events`
 * folders only (never a vault scan). Used to warn before a category is deleted.
 */
/** Metadata-cache frontmatter of the Markdown notes below the given Timeline Events folders (no vault scan). */
export function timelineEventsFrontmatter(app: App, eventsFolders: readonly string[]): (Record<string, unknown> | undefined)[] {
	const frontmatter: (Record<string, unknown> | undefined)[] = [];
	const visit = (folder: TFolder) => {
		for (const child of folder.children) {
			if (child instanceof TFolder) visit(child);
			else if (child instanceof TFile && child.extension.toLocaleLowerCase() === 'md') {
				frontmatter.push(app.metadataCache.getFileCache(child)?.frontmatter);
			}
		}
	};
	for (const path of new Set(eventsFolders)) {
		const folder = app.vault.getAbstractFileByPath(path);
		if (folder instanceof TFolder) visit(folder);
	}
	return frontmatter;
}

export function timelineCategoryUsage(app: App, eventsFolders: readonly string[], id: string): number {
	return countTimelineCategoryUsage(timelineEventsFrontmatter(app, eventsFolders), id);
}
