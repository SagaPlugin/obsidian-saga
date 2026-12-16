import { HISTORY_RESERVED_KEYS } from '../history/lore-history-model';
/**
 * Per-Lore-type associated properties: optional single-choice metadata shown on Lore notes of one type (e.g.
 * Character → "Role in story"). Configuration lives beside the owning catalog (standalone project or Series),
 * keyed by normalized Lore-type key. Each property's Saga YAML key is assigned once, from its label when it is
 * added, and never derived again: relabelling a property or renaming its type keeps the key, and removing a
 * property or choice never touches notes that already hold a value.
 */
import { loreTypeKey, reservedSagaProperty, validLoreTypeProperty } from './lore-type-properties';

export interface LoreAssociatedProperty {
	/** Stable Saga YAML key on Lore notes of the owning type. Empty only on a not-yet-normalized new entry. */
	readonly key: string;
	readonly label: string;
	readonly choices: readonly string[];
}

/** Map from a normalized Lore-type key to that type's associated properties, in display order. */
export type LoreAssociatedPropertyMap = Record<string, LoreAssociatedProperty[]>;

/** The current frontmatter reading of one associated property on a Lore note. */
export interface LoreAssociatedReading {
	/** Scalar value, or null when the property is missing or empty. */
	readonly value: string | null;
	/** False for a list/mapping or duplicate-case key Saga must not overwrite from the Lore header. */
	readonly supported: boolean;
}

/** Seeded once for a catalog's type when that type has never had associated-property configuration. */
export const DEFAULT_LORE_ASSOCIATED_PROPERTIES: Readonly<Record<string, readonly LoreAssociatedProperty[]>> = Object.freeze({
	character: Object.freeze([Object.freeze({ key: 'saga-role-in-story', label: 'Role in story',
		choices: Object.freeze(['Protagonist', 'Antagonist', 'Deuteragonist', 'Supporting', 'Minor']) })]),
});

/** Keys Saga reads from Lore notes for other purposes; no associated property may take them. */
const LORE_NOTE_PROPERTIES: ReadonlySet<string> = new Set(['saga-type', 'saga-books']);

export function associatedPropertyText(value: unknown): string | null {
	return typeof value === 'string' && value.trim() ? value.normalize('NFKC').trim().replace(/\s+/gu, ' ') : null;
}

function uniqueTexts(values: unknown): string[] {
	if (!Array.isArray(values)) return [];
	const seen = new Set<string>(), result: string[] = [];
	for (const value of values) {
		const text = associatedPropertyText(value);
		if (!text || seen.has(text.toLocaleLowerCase())) continue;
		seen.add(text.toLocaleLowerCase()); result.push(text);
	}
	return result;
}

/** `saga-` + slug of the label: `Role in story` → `saga-role-in-story`. */
export function baseAssociatedPropertyKey(label: string): string {
	const slug = (associatedPropertyText(label) ?? '').toLocaleLowerCase()
		.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/gu, '');
	return slug ? `saga-${slug}` : 'saga-property';
}

function claimedKey(key: string, used: ReadonlySet<string>): boolean {
	return used.has(key) || reservedSagaProperty(key) || LORE_NOTE_PROPERTIES.has(key);
}

export function uniqueAssociatedPropertyKey(label: string, used: ReadonlySet<string>): string {
	const base = baseAssociatedPropertyKey(label);
	if (!claimedKey(base, used)) return base;
	for (let suffix = 2; ; suffix++) if (!claimedKey(`${base}-${suffix}`, used)) return `${base}-${suffix}`;
}

interface Draft { key: string; label: string; choices: string[]; }

/**
 * Normalizes stored configuration and seeds defaults for catalog types that have none. Valid stored keys win
 * over new ones regardless of order and are unique across the whole catalog (a note's type can change, and a
 * key must keep one meaning); entries of removed types are kept so re-adding the type restores them. An entry
 * present but empty means the user removed every property, so defaults are not seeded again.
 */
export function normalizeLoreAssociatedProperties(loreTypes: readonly string[], stored: unknown): LoreAssociatedPropertyMap {
	const used = new Set<string>();
	const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
	const drafts = new Map<string, Draft[]>();
	for (const [rawKey, list] of Object.entries(source)) {
		const typeKey = loreTypeKey(rawKey);
		if (!typeKey || drafts.has(typeKey) || !Array.isArray(list)) continue;
		const labels = new Set<string>(), items: Draft[] = [];
		for (const entry of list as unknown[]) {
			if (!entry || typeof entry !== 'object' || Array.isArray(entry)) continue;
			const record = entry as Record<string, unknown>;
			const label = associatedPropertyText(record.label);
			if (!label || labels.has(label.toLocaleLowerCase())) continue;
			labels.add(label.toLocaleLowerCase());
			let key = typeof record.key === 'string' ? record.key : '';
			// Legacy collisions with the new Geography domain are retained for explicit repair, never silently re-keyed.
			const metadataConflict = [...HISTORY_RESERVED_KEYS, 'saga-location-kind', 'saga-location-parent', 'saga-location-population', 'saga-lore-images', 'saga-lore-active-image'].includes(key);
			if (!metadataConflict && (!validLoreTypeProperty(key) || claimedKey(key, used))) key = '';
			if (key) used.add(key);
			items.push({ key, label, choices: uniqueTexts(record.choices) });
		}
		drafts.set(typeKey, items);
	}
	for (const type of loreTypes) {
		const typeKey = loreTypeKey(type), defaults = DEFAULT_LORE_ASSOCIATED_PROPERTIES[typeKey];
		if (!typeKey || drafts.has(typeKey) || !defaults) continue;
		drafts.set(typeKey, defaults.map(entry => ({ key: '', label: entry.label, choices: [...entry.choices] })));
	}
	const result: LoreAssociatedPropertyMap = {};
	for (const [typeKey, items] of drafts) {
		result[typeKey] = items.map(item => {
			const key = item.key || uniqueAssociatedPropertyKey(item.label, used);
			used.add(key);
			return { key, label: item.label, choices: item.choices };
		});
	}
	return result;
}

export function sameLoreAssociatedProperties(left: unknown, right: LoreAssociatedPropertyMap): boolean {
	return JSON.stringify(left) === JSON.stringify(right);
}

/** The associated properties configured for `loreType` (none for Unclassified or an unknown type). */
export function loreAssociatedPropertiesFor(map: LoreAssociatedPropertyMap | undefined,
	loreType: string | null | undefined): readonly LoreAssociatedProperty[] {
	const key = loreTypeKey(loreType);
	return key && map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] ?? [] : [];
}

/** Replaces one type's list; new entries may carry an empty key, which normalization assigns from the label. */
export function withLoreAssociatedProperties(map: LoreAssociatedPropertyMap | undefined, loreType: string,
	properties: readonly LoreAssociatedProperty[]): LoreAssociatedPropertyMap {
	if (properties.some(property => ['saga-location-kind', 'saga-location-parent', 'saga-location-population'].includes(property.key)))
		throw new Error('Remove the associated property using a reserved Geography key before saving other configuration changes.');
	if (properties.some(property => ['saga-lore-images', 'saga-lore-active-image'].includes(property.key)))
		throw new Error('Remove the associated property using a reserved Lore image key before saving other configuration changes.');
	const key = loreTypeKey(loreType);
	if (!key) throw new Error('Lore type cannot be empty.');
	return { ...map, [key]: properties.map(entry => ({ key: entry.key, label: entry.label, choices: [...entry.choices] })) };
}

/** Moves a type's configuration to its new name so a Lore-type rename keeps every stable YAML key. */
export function renameLoreAssociatedProperties(map: LoreAssociatedPropertyMap, from: string, to: string): LoreAssociatedPropertyMap {
	const fromKey = loreTypeKey(from), toKey = loreTypeKey(to);
	if (!toKey) throw new Error('Lore type cannot be empty.');
	if (fromKey === toKey || !Object.prototype.hasOwnProperty.call(map, fromKey)) return map;
	if (Object.prototype.hasOwnProperty.call(map, toKey)) throw new Error(`${to} already has its own associated properties.`);
	const next: LoreAssociatedPropertyMap = {};
	for (const [key, value] of Object.entries(map)) next[key === fromKey ? toKey : key] = value;
	return next;
}

/** Reads every top-level `saga-*` scalar from parsed frontmatter, keyed by lowercase property name. */
export function readSagaScalarProperties(frontmatter: unknown): Readonly<Record<string, LoreAssociatedReading>> {
	if (!frontmatter || typeof frontmatter !== 'object' || Array.isArray(frontmatter)) return Object.freeze({});
	const result: Record<string, LoreAssociatedReading> = {};
	for (const [rawKey, value] of Object.entries(frontmatter as Record<string, unknown>)) {
		const key = rawKey.toLocaleLowerCase();
		if (!key.startsWith('saga-') || LORE_NOTE_PROPERTIES.has(key)) continue;
		result[key] = Object.prototype.hasOwnProperty.call(result, key) ? { value: null, supported: false } : associatedValueReading(value);
	}
	return Object.freeze(result);
}

/** Scalars are editable (numbers/booleans read as text); lists and mappings are not. */
export function associatedValueReading(value: unknown): LoreAssociatedReading {
	return value === null || value === undefined ? { value: null, supported: true }
		: typeof value === 'string' ? { value: associatedPropertyText(value), supported: true }
		: typeof value === 'number' || typeof value === 'boolean' ? { value: String(value), supported: true }
		: { value: null, supported: false };
}

/** How the note currently holds `key`: a missing property reads as unset. */
export function associatedReading(values: Readonly<Record<string, LoreAssociatedReading>> | undefined,
	key: string): LoreAssociatedReading {
	return values?.[key.toLocaleLowerCase()] ?? { value: null, supported: true };
}
