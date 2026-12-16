import { HISTORY_RESERVED_KEYS } from '../history/lore-history-model';
/**
 * Per-Lore-type scene assignment properties. Every configured Lore type owns one Saga-managed scene property
 * (`Character` → `saga-characters`, `Creature` → `saga-creatures`). The key is assigned once, when the type is
 * created or first needs one, and stored with the catalog that owns the type (standalone project or Series), so
 * a later display-name rename keeps it. Keys of removed types stay reserved: re-adding the type restores its key,
 * and no other type can later collide onto it.
 */

/** Map from a normalized Lore-type key (see `loreTypeKey`) to its stable scene property key. */
export type LoreTypePropertyMap = Record<string, string>;

export interface LoreTypeProperty {
	/** Display name from the catalog. */
	readonly type: string;
	/** Normalized, case-insensitive type key. */
	readonly key: string;
	/** Scene frontmatter property holding this type's explicit planning assignments. */
	readonly property: string;
}

/** Built-in types keep their established dedicated properties. */
export const BUILT_IN_LORE_TYPE_PROPERTIES: Readonly<Record<string, string>> = Object.freeze({
	character: 'saga-characters',
	location: 'saga-locations',
});

/**
 * Saga-owned scene/lore keys a generated property must never take. `saga-lore` holds the scene's
 * unclassified-lore assignments (Other lore), so no type may be mapped onto it.
 */
const RESERVED_PROPERTIES: ReadonlySet<string> = new Set([
	...HISTORY_RESERVED_KEYS,
	'saga-summary', 'saga-scene-type', 'saga-scene-goal', 'saga-scene-conflict', 'saga-scene-outcome',
	'saga-location-kind', 'saga-location-parent', 'saga-location-population',
	'saga-lore-images', 'saga-lore-active-image',
	'saga-pov', 'saga-lore', 'saga-scene-plotlines', 'saga-scene-threads', 'saga-scene-tension',
	'saga-scene-id', 'saga-project', 'saga-type', 'saga-books', 'saga-timeline-category', 'saga-travel-routes', 'saga-journey-travel',
	'saga-calendar-schema', 'saga-calendar', 'saga-calendar-revision', 'saga-calendar-date', 'saga-calendar-end-date',
]);

const PROPERTY_PATTERN = /^saga-[\p{L}\p{M}\p{N}]+(?:-[\p{L}\p{M}\p{N}]+)*$/u;

/** Case/width-insensitive Lore-type key, matching how the catalog deduplicates types. */
export function loreTypeKey(type: string | null | undefined): string {
	return type?.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase() ?? '';
}

export function validLoreTypeProperty(property: unknown): property is string {
	return typeof property === 'string' && PROPERTY_PATTERN.test(property) && property === property.toLocaleLowerCase();
}

function pluralize(word: string): string {
	if (/(?:s|x|z|ch|sh)$/u.test(word)) return `${word}es`;
	if (/[^aeiou]y$/u.test(word)) return `${word.slice(0, -1)}ies`;
	return `${word}s`;
}

/** The property a type would get with nothing else claimed: `saga-` + pluralized slug of its name. */
export function baseLoreTypeProperty(type: string): string {
	const key = loreTypeKey(type);
	const builtIn = BUILT_IN_LORE_TYPE_PROPERTIES[key];
	if (builtIn) return builtIn;
	const slug = key.replace(/[^\p{L}\p{M}\p{N}]+/gu, '-').replace(/^-+|-+$/gu, '').toLocaleLowerCase();
	return slug ? `saga-${pluralize(slug)}` : 'saga-lore-type';
}

function claimed(property: string, used: ReadonlySet<string>): boolean {
	return used.has(property) || RESERVED_PROPERTIES.has(property)
		|| Object.values(BUILT_IN_LORE_TYPE_PROPERTIES).includes(property);
}

/** True for Saga-owned keys (and the built-in scene properties) no generated key may take. */
export function reservedSagaProperty(property: string): boolean {
	return claimed(property, new Set());
}

/** A collision-safe property for `type`, never one already in `used`, reserved, or a built-in's. */
export function uniqueLoreTypeProperty(type: string, used: ReadonlySet<string>): string {
	const builtIn = BUILT_IN_LORE_TYPE_PROPERTIES[loreTypeKey(type)];
	if (builtIn) return builtIn;
	const base = baseLoreTypeProperty(type);
	if (!claimed(base, used)) return base;
	for (let suffix = 2; ; suffix++) if (!claimed(`${base}-${suffix}`, used)) return `${base}-${suffix}`;
}

/**
 * Normalizes a stored map and assigns keys to `loreTypes` that have none. Existing valid entries (including
 * those of removed types) are kept; a malformed or duplicate entry is dropped and its type reassigned.
 * Built-ins always map to their dedicated property.
 */
export function assignLoreTypeProperties(loreTypes: readonly string[], stored: unknown): LoreTypePropertyMap {
	const result: LoreTypePropertyMap = {};
	const used = new Set<string>();
	const source = stored && typeof stored === 'object' && !Array.isArray(stored) ? stored as Record<string, unknown> : {};
	for (const [rawKey, property] of Object.entries(source)) {
		const key = loreTypeKey(rawKey);
		if (!key || Object.prototype.hasOwnProperty.call(result, key) || BUILT_IN_LORE_TYPE_PROPERTIES[key]) continue;
		if (!validLoreTypeProperty(property) || used.has(property) || (claimed(property, new Set()) && !HISTORY_RESERVED_KEYS.some(key => key === property) && !(Object.values(BUILT_IN_LORE_TYPE_PROPERTIES).includes(property) && !loreTypes.some(type => BUILT_IN_LORE_TYPE_PROPERTIES[loreTypeKey(type)] === property)))) continue;
		result[key] = property; used.add(property);
	}
	for (const type of loreTypes) {
		const key = loreTypeKey(type);
		if (!key || Object.prototype.hasOwnProperty.call(result, key)) continue;
		const property = uniqueLoreTypeProperty(type, used);
		result[key] = property; used.add(property);
	}
	return result;
}

/** True when `map` already holds exactly what `assignLoreTypeProperties` would produce. */
export function sameLoreTypeProperties(left: unknown, right: LoreTypePropertyMap): boolean {
	if (!left || typeof left !== 'object' || Array.isArray(left)) return false;
	const entries = Object.entries(left as Record<string, unknown>);
	return entries.length === Object.keys(right).length && entries.every(([key, value]) => right[key] === value);
}

/**
 * Moves a type's property to its new display name so a rename keeps the stable key. Built-ins keep their
 * dedicated keys; renaming onto a name that already has a key is refused rather than merging two types.
 */
export function renameLoreTypeProperty(map: LoreTypePropertyMap, from: string, to: string): LoreTypePropertyMap {
	const fromKey = loreTypeKey(from), toKey = loreTypeKey(to);
	if (!toKey) throw new Error('Lore type cannot be empty.');
	if (fromKey === toKey) return map;
	const property = BUILT_IN_LORE_TYPE_PROPERTIES[fromKey] ?? map[fromKey];
	if (Object.prototype.hasOwnProperty.call(map, toKey) || (BUILT_IN_LORE_TYPE_PROPERTIES[toKey] && BUILT_IN_LORE_TYPE_PROPERTIES[toKey] !== property))
		throw new Error(`${to} already has its own scene property.`);
	const next: LoreTypePropertyMap = {};
	for (const [key, value] of Object.entries(map)) if (key !== fromKey) next[key] = value;
	if (property) next[toKey] = property;
	return next;
}

/** The catalog's types with their scene properties, in catalog order. */
export function loreTypePropertiesFor(loreTypes: readonly string[], map: unknown): LoreTypeProperty[] {
	const assigned = assignLoreTypeProperties(loreTypes, map);
	return loreTypes.flatMap(type => {
		const key = loreTypeKey(type), property = BUILT_IN_LORE_TYPE_PROPERTIES[key] ?? assigned[key];
		return key && property ? [{ type, key, property }] : [];
	});
}
