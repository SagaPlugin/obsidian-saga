import { normalizePath, type App } from 'obsidian';
import {
	fieldKey,
	templateFieldWithType,
	type ParsedLoreTemplate,
	type TemplatePropertyType,
} from '../creation/lore-template';

export type LorePropertyTypeRegistry = ReadonlyMap<string, TemplatePropertyType>;
export interface ObsidianPropertyChoice { name: string; type: TemplatePropertyType }

const OBSIDIAN_PROPERTY_TYPES: Readonly<Record<string, TemplatePropertyType>> = {
	text: 'text',
	multitext: 'list',
	number: 'number',
	checkbox: 'checkbox',
	date: 'date',
	datetime: 'datetime',
	tags: 'tags',
};

/** Parse Obsidian's read-only vault property-type registry defensively. */
export function parseObsidianPropertyTypes(content: string): LorePropertyTypeRegistry {
	try {
		const document: unknown = JSON.parse(content);
		if (!document || typeof document !== 'object' || Array.isArray(document)) return new Map();
		const types = (document as { types?: unknown }).types;
		if (!types || typeof types !== 'object' || Array.isArray(types)) return new Map();
		const result = new Map<string, TemplatePropertyType>();
		for (const [name, storedType] of Object.entries(types)) {
			if (typeof storedType !== 'string') continue;
			const propertyType = OBSIDIAN_PROPERTY_TYPES[storedType];
			if (propertyType) result.set(fieldKey(name), propertyType);
		}
		return result;
	} catch {
		return new Map();
	}
}

/** Read but never modify Obsidian's vault-wide property-type registry. */
export async function readObsidianPropertyTypes(app: App): Promise<LorePropertyTypeRegistry> {
	const configDir = app.vault.configDir;
	if (!configDir) return new Map();
	const path = normalizePath(`${configDir}/types.json`);
	try {
		if (!await app.vault.adapter.exists(path)) return new Map();
		return parseObsidianPropertyTypes(await app.vault.adapter.read(path));
	} catch {
		return new Map();
	}
}

/** On-demand, read-only names for the picker. The native catalog also includes
 * inferred properties without an explicitly assigned entry in types.json. */
export async function readObsidianPropertyChoices(app: App): Promise<ObsidianPropertyChoice[]> {
	const manager = (app as App & { metadataTypeManager?: { getAllProperties?: () => unknown } }).metadataTypeManager;
	let entries: unknown;
	try { entries = manager?.getAllProperties?.(); } catch { /* Older native versions use the registry fallback. */ }
	if (entries && typeof entries === 'object' && !Array.isArray(entries)) {
		const choices: ObsidianPropertyChoice[] = [];
		for (const value of Object.values(entries)) {
			if (!value || typeof value !== 'object') continue;
			const { name, widget } = value as { name?: unknown; widget?: unknown };
			if (typeof name === 'string' && typeof widget === 'string' && OBSIDIAN_PROPERTY_TYPES[widget])
				choices.push({ name, type: OBSIDIAN_PROPERTY_TYPES[widget] });
		}
		return choices;
	}
	try {
		const path = normalizePath(`${app.vault.configDir}/types.json`);
		if (!app.vault.configDir || !await app.vault.adapter.exists(path)) return [];
		const data: unknown = JSON.parse(await app.vault.adapter.read(path));
		const types = data && typeof data === 'object' ? (data as { types?: unknown }).types : null;
		if (!types || typeof types !== 'object' || Array.isArray(types)) return [];
		return Object.entries(types).flatMap(([name, type]) => typeof type === 'string' && OBSIDIAN_PROPERTY_TYPES[type]
			? [{ name, type: OBSIDIAN_PROPERTY_TYPES[type] }] : []);
	} catch { return []; }
}

export function applyObsidianPropertyTypes(parsed: ParsedLoreTemplate,
	registry: LorePropertyTypeRegistry): ParsedLoreTemplate {
	if (!registry.size) return parsed;
	return {
		...parsed,
		fields: parsed.fields.map(field => {
			if (field.kind !== 'frontmatter' || !field.editable) return field;
			const propertyType = registry.get(fieldKey(field.label));
			if (!propertyType) return field;
			return { ...templateFieldWithType(field, propertyType), typeSource: 'registry' };
		}),
	};
}
