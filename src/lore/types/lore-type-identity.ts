import { loreTypeKey } from './lore-type-properties';
import { renameLoreAssociatedProperties, type LoreAssociatedPropertyMap } from './lore-associated-properties';
import { renameLoreTypeProperty, type LoreTypePropertyMap } from './lore-type-properties';

export const LOCATION_TYPE_ID = 'saga-location';
export interface LoreTypeIdentity { id: string; label: string; labels: string[]; }
export interface LoreTypeCatalog {
	loreTypes: string[];
	/** Unknown is deliberate: damaged catalog data is retained for repair, never normalized away. */
	loreTypeIdentities?: unknown;
	loreTypeProperties?: LoreTypePropertyMap;
	loreAssociatedProperties?: LoreAssociatedPropertyMap;
}
export type TypeResolution = { status: 'eligible' | 'ineligible' | 'unresolved'; id?: string; label?: string; message?: string };

export function inspectTypeIdentities(catalog: LoreTypeCatalog): LoreTypeIdentity[] {
	if (Object.values(catalog.loreAssociatedProperties ?? {}).some(properties => properties.some(property => ['saga-location-kind', 'saga-location-parent', 'saga-location-population'].includes(property.key))))
		throw new Error('An associated property claims a reserved Geography key. Remove that conflicting configuration and review the note YAML before editing Geography.');
	const value = catalog.loreTypeIdentities;
	if (!Array.isArray(value)) throw new Error('Lore type identities need repair in settings.');
	const ids = new Set<string>(), labels = new Set<string>();
	for (const raw of value as unknown[]) {
		if (!raw || typeof raw !== 'object') throw new Error('Malformed Lore type identity.');
		const entry = raw as Partial<LoreTypeIdentity>;
		if (typeof entry.id !== 'string' || !entry.id || ids.has(entry.id) || typeof entry.label !== 'string'
			|| !loreTypeKey(entry.label) || !Array.isArray(entry.labels) || !entry.labels.length)
			throw new Error('Invalid or duplicate Lore type identity; repair the catalog before editing.');
		ids.add(entry.id);
		for (const label of entry.labels) {
			if (typeof label !== 'string' || label !== loreTypeKey(label) || !label || labels.has(label))
				throw new Error('Invalid or duplicate Lore type label; repair the catalog before editing.');
			labels.add(label);
		}
		if (!entry.labels.includes(loreTypeKey(entry.label))) throw new Error('The current Lore type label is missing from its identity.');
	}
	for (const label of catalog.loreTypes) {
		if (!value.some((entry: LoreTypeIdentity) => loreTypeKey(entry.label) === loreTypeKey(label)))
			throw new Error('An active Lore type has no current identity; repair the catalog.');
	}
	return value as LoreTypeIdentity[];
}

/** Seed once; an explicitly stored malformed value is left byte-for-byte in settings for repair. */
export function migrateTypeIdentities(catalog: LoreTypeCatalog): unknown {
	if (catalog.loreTypeIdentities !== undefined) return catalog.loreTypeIdentities;
	return catalog.loreTypes.map(label => ({ id: loreTypeKey(label) === 'location' ? LOCATION_TYPE_ID : `type-${crypto.randomUUID()}`,
		label, labels: [loreTypeKey(label)] }));
}

export function loreTypeResolver(catalog: LoreTypeCatalog | null | undefined): (label: string | null | undefined) => TypeResolution {
	if (!catalog) return () => ({ status: 'unresolved', message: 'No effective Lore catalog.' });
	try {
		const entries = inspectTypeIdentities({ ...catalog, loreTypeIdentities: migrateTypeIdentities(catalog) });
		const labels = new Map(entries.flatMap(entry => entry.labels.map(label => [label, entry] as const)));
		const active = new Set(catalog.loreTypes.map(loreTypeKey));
		return label => {
			const entry = labels.get(loreTypeKey(label));
			if (!entry || !active.has(loreTypeKey(entry.label))) return { status: 'unresolved', message: 'This Lore type is missing or removed. Restore its catalog identity.' };
			return { status: entry.id === LOCATION_TYPE_ID ? 'eligible' : 'ineligible', id: entry.id, label: entry.label };
		};
	} catch (error) { return () => ({ status: 'unresolved', message: error instanceof Error ? error.message : 'Catalog needs repair.' }); }
}
export function resolveLoreType(catalog: LoreTypeCatalog | null | undefined, label: string | null | undefined): TypeResolution { return loreTypeResolver(catalog)(label); }

export function changeCatalogTypes<T extends LoreTypeCatalog>(catalog: T, loreTypes: string[]): T {
	const identities = inspectTypeIdentities({ ...catalog, loreTypeIdentities: migrateTypeIdentities(catalog) }).map(entry => ({ ...entry, labels: [...entry.labels] }));
	for (const label of loreTypes) {
		const existing = identities.find(entry => entry.labels.includes(loreTypeKey(label)));
		if (existing && loreTypeKey(existing.label) !== loreTypeKey(label)) throw new Error('That label is retained by a renamed type. Restore or rename the existing type.');
		if (!existing) identities.push({ id: `type-${crypto.randomUUID()}`, label, labels: [loreTypeKey(label)] });
	}
	return { ...catalog, loreTypes, loreTypeIdentities: identities };
}

export function renameCatalogType<T extends LoreTypeCatalog>(catalog: T, from: string, to: string): T {
	to = to.normalize('NFKC').trim().replace(/\s+/gu, ' ');
	if (!to) throw new Error('Lore type cannot be empty.');
	const entries = inspectTypeIdentities({ ...catalog, loreTypeIdentities: migrateTypeIdentities(catalog) });
	const identity = entries.find(entry => loreTypeKey(entry.label) === loreTypeKey(from));
	if (!identity || !catalog.loreTypes.includes(from)) throw new Error('That active Lore type no longer exists.');
	if (entries.some(entry => entry !== identity && entry.labels.includes(loreTypeKey(to)))) throw new Error('That label belongs to another Lore type, including removed types.');
	return { ...catalog, loreTypes: catalog.loreTypes.map(label => label === from ? to : label),
		loreTypeIdentities: entries.map(entry => entry === identity ? { ...entry, label: to, labels: [...new Set([...entry.labels, loreTypeKey(to)])] } : entry),
		loreTypeProperties: renameLoreTypeProperty(catalog.loreTypeProperties ?? {}, from, to),
		loreAssociatedProperties: renameLoreAssociatedProperties(catalog.loreAssociatedProperties ?? {}, from, to) };
}
