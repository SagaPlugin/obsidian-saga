import { inspectTypeIdentities, LOCATION_TYPE_ID, loreTypeResolver, migrateTypeIdentities, type LoreTypeCatalog, type LoreTypeIdentity } from '../../lore/types/lore-type-identity';
import { loreTypeKey } from '../../lore/types/lore-type-properties';

/**
 * The Knowledge owner's Lore catalog (the project, or the Series for a member) with its learner-type choice.
 * `knowledgeLearnerTypes` is kept exactly as stored: absent means the default, a list holds Lore type identity IDs.
 */
export interface KnowledgeLearnerCatalog extends LoreTypeCatalog { knowledgeLearnerTypes?: unknown }

/** One active Lore type that can be a learner type; Location and unclassified notes never learn. */
export interface KnowledgeLearnerType { id: string; label: string; enabled: boolean; byDefault: boolean }

export interface KnowledgeLearnerRules {
	/** `default`: the types with the Character scene property. `explicit`: the author's choice. `needs-repair`: an unreadable choice, so no type can learn. */
	readonly mode: 'default' | 'explicit' | 'needs-repair';
	/** Active Lore types other than Location, in catalog order; empty while the catalog needs repair. */
	readonly types: readonly KnowledgeLearnerType[];
	/** A new acquisition may name a note of this type. */
	canLearn(loreType: string | null | undefined): boolean;
	/** A recorded acquisition keeps working: any active Lore type except Location, so a type turned off later keeps its records. */
	isRecorded(loreType: string | null | undefined): boolean;
	/** The note type's current identity, for naming it. */
	typeOf(loreType: string | null | undefined): { id: string; label: string } | null;
}

export const LEARNER_TYPES_REPAIR = 'The Knowledge learner types need repair. Choose them again under Learner types.';

/** The stored choice: absent is the default; anything but a list of unique, nonempty strings needs repair. */
export function readKnowledgeLearnerTypes(value: unknown): { kind: 'default' } | { kind: 'explicit'; ids: readonly string[] } | { kind: 'invalid' } {
	if (value === undefined) return { kind: 'default' };
	if (!Array.isArray(value) || !value.every(id => typeof id === 'string' && !!id) || new Set(value).size !== value.length) return { kind: 'invalid' };
	return { kind: 'explicit', ids: value as string[] };
}

/** The established rule: the Character type and any type assigned the `saga-characters` scene property. */
function learnsByDefault(catalog: LoreTypeCatalog, label: string) {
	const key = loreTypeKey(label);
	return key === 'character' || catalog.loreTypeProperties?.[key] === 'saga-characters';
}

/** One set of rules for a catalog: build it once per check or loop; it is never cached across settings changes. */
export function knowledgeLearnerRules(catalog: KnowledgeLearnerCatalog | null | undefined): KnowledgeLearnerRules {
	const resolve = loreTypeResolver(catalog);
	const stored = readKnowledgeLearnerTypes(catalog?.knowledgeLearnerTypes);
	const enabled = (id: string, label: string) => !!catalog && id !== LOCATION_TYPE_ID
		&& (stored.kind === 'default' ? learnsByDefault(catalog, label) : stored.kind === 'explicit' && stored.ids.includes(id));
	let identities: LoreTypeIdentity[] = [];
	if (catalog) {
		try { identities = inspectTypeIdentities({ ...catalog, loreTypeIdentities: migrateTypeIdentities(catalog) }); }
		catch { identities = []; }
	}
	const active = new Set(catalog?.loreTypes.map(loreTypeKey) ?? []);
	const types = catalog ? identities.filter(entry => entry.id !== LOCATION_TYPE_ID && active.has(loreTypeKey(entry.label)))
		.map(entry => ({ id: entry.id, label: entry.label, enabled: enabled(entry.id, entry.label), byDefault: learnsByDefault(catalog, entry.label) })) : [];
	const typeOf = (loreType: string | null | undefined) => {
		const resolved = resolve(loreType);
		return resolved.status === 'ineligible' && resolved.id && resolved.label ? { id: resolved.id, label: resolved.label } : null;
	};
	return {
		mode: stored.kind === 'invalid' ? 'needs-repair' : stored.kind, types, typeOf,
		canLearn: loreType => { const type = typeOf(loreType); return !!type && enabled(type.id, type.label); },
		isRecorded: loreType => !!typeOf(loreType),
	};
}

/** The new stored value: the chosen IDs in catalog order. Refuses a catalog without stored identities or a type it no longer has. */
export function knowledgeLearnerTypesValue(catalog: KnowledgeLearnerCatalog, ids: readonly string[]): string[] {
	if (catalog.loreTypeIdentities === undefined) throw new Error('Repair the Lore type catalog before choosing learner types.');
	const types = knowledgeLearnerRules(catalog).types;
	if (!types.length && ids.length) throw new Error('The Lore type catalog needs repair before choosing learner types.');
	const known = new Set(types.map(type => type.id));
	if (!ids.every(id => known.has(id))) throw new Error('A chosen Lore type no longer exists. Reopen Learner types.');
	return types.filter(type => ids.includes(type.id)).map(type => type.id);
}

interface LearnerOwnerSettings {
	projects: readonly (KnowledgeLearnerCatalog & { id: string; seriesId: string | null })[];
	series: readonly (KnowledgeLearnerCatalog & { id: string })[];
}
/** The value a dialog reviewed, compared before its save so a concurrent change is never overwritten. */
export function reviewedLearnerTypes(catalog: KnowledgeLearnerCatalog | null | undefined) { return JSON.stringify(catalog?.knowledgeLearnerTypes ?? null); }
/**
 * The owner's records with the chosen learner types: a standalone project's own catalog, or the Series' for its members.
 * Only `knowledgeLearnerTypes` changes; Lore types, identities and every other field stay as they are.
 */
export function withKnowledgeLearnerTypes<T extends LearnerOwnerSettings>(settings: T, owner: { kind: 'project' | 'series'; id: string },
	ids: readonly string[], reviewed: string): Pick<T, 'projects' | 'series'> {
	const record = owner.kind === 'project' ? settings.projects.find(project => project.id === owner.id && project.seriesId === null)
		: settings.series.find(series => series.id === owner.id);
	if (!record) throw new Error('The Knowledge owner changed. Reopen Learner types.');
	if (reviewedLearnerTypes(record) !== reviewed) throw new Error('Learner types changed since this dialog opened. Reopen it.');
	const knowledgeLearnerTypes = knowledgeLearnerTypesValue(record, ids);
	return owner.kind === 'project'
		? { projects: settings.projects.map(entry => entry === record ? { ...entry, knowledgeLearnerTypes } : entry), series: settings.series }
		: { projects: settings.projects, series: settings.series.map(entry => entry === record ? { ...entry, knowledgeLearnerTypes } : entry) };
}
