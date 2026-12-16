import type { KnowledgeClaim } from '../planning/knowledge/knowledge-model';
import { planKnowledgeTransitions, type KnowledgeTransition } from '../planning/knowledge/knowledge-owner';
import type { RelationshipClaim } from '../lore/relationships/relationship-model';
import { planRelationshipTransitions, type RelationshipTransition } from '../lore/relationships/relationship-owner';
import { manuscriptGoal } from './manuscript-goals';
import { planMapsTransitions, type MapsTransition } from '../maps/storage/maps-transitions';
import { planHistoryTransitions, type HistoryOwnerTransition } from '../lore/history/storage/lore-history-owner';
import { changeCatalogTypes, migrateTypeIdentities, resolveLoreType, inspectTypeIdentities, type LoreTypeCatalog } from '../lore/types/lore-type-identity';
import type { LinkPreference } from '../lore/linking/lore-link-matcher';
import { readLibrary, type CustomStructure } from '../planning/structure/custom-story-structures';
import { isStoryStructureId, type StoryStructureId } from '../planning/structure/planning-plot-structures';
import { assignLoreTypeProperties, loreTypePropertiesFor, sameLoreTypeProperties, type LoreTypeProperty, type LoreTypePropertyMap } from '../lore/types/lore-type-properties';
import { normalizeLoreAssociatedProperties, sameLoreAssociatedProperties, type LoreAssociatedPropertyMap } from '../lore/types/lore-associated-properties';
import { normalizeTimelineCategories, sameTimelineCategories, type TimelineCategory } from '../timeline/timeline-categories';
import { normalizeBookDetails, renamedBookDetails, type BookDetails } from '../manuscript/compile/compile-options';

export const PROJECT_SCHEMA_VERSION = 8;
export const PROJECT_CONFIGURATION_CHANGED_EVENT = 'saga-project-configuration-changed';
export const LEGACY_PROJECT_MIGRATION_VERSION = 1;

export const DEFAULT_LORE_TYPES = Object.freeze([
	'Character',
	'Location',
	'Object/item',
	'Organization/group',
] as const);

export type ProjectRootKind = 'manuscriptRoot' | 'standaloneLoreRoot' | 'standalonePlanningRoot';
export type SeriesFolderKind = 'loreRoot' | 'planningRoot';
export type ConfiguredRootKind = ProjectRootKind | 'seriesLoreRoot' | 'seriesPlanningRoot';

/** Timeline storage is project-bound: `<effective Planning root>/<project folder>/Timeline/Events`. */
export const TIMELINE_FOLDER_NAME = 'Timeline';
/** Project images (the cover) live in `<effective Planning root>/<project folder>/Images`, created with the first import. */
export const PROJECT_IMAGES_FOLDER_NAME = 'Images';
export type ConfigurationIssueKind = ConfiguredRootKind | 'planningCanvas' | 'seriesMembership';

export interface SagaProject extends LoreTypeCatalog {
	id: string;
	name: string;
	manuscriptRoot?: string;
	standaloneLoreRoot?: string;
	standalonePlanningRoot?: string;
	planningCanvas?: string;
	seriesId: string | null;
	seriesOrder?: number;
	loreTypes: string[];
	/** Native owner Maps-folder rename locator; defaults to Maps. Never a second owner/root. */
	mapsFolderName?: string;
	loreHistoryFolderName?: string;
	/**
	 * The project folder's name directly inside the effective Planning root: the explicit project-to-folder
	 * association. Assigned when Saga first creates (or migrates) the folder and kept current by native renames;
	 * never derived from the project name afterwards. `needs-repair:<path>` records a folder moved out of the root.
	 */
	planningFolderName?: string;
	/** Startup-migration journal: the retired `<name>--<id>` folder being renamed to `planningFolderName`. */
	legacyPlanningFolderName?: string;
	/** This project's folder inside the manuscript parent's shared `Snapshots` folder (same association rules). */
	snapshotFolderName?: string;
	/** This project's folder inside the manuscript parent's shared `Trash` folder (same association rules). */
	trashFolderName?: string;
	/** Stable per-Lore-type scene assignment properties of this project's own catalog (`lore-type-properties.ts`). */
	loreTypeProperties?: LoreTypePropertyMap;
	/** Associated Lore-note properties per type of this project's own catalog (`lore-associated-properties.ts`). */
	loreAssociatedProperties?: LoreAssociatedPropertyMap;
	automaticLoreLinking?: boolean;
	loreLinkPreferences?: LinkPreference[];
	/** Explicit finished manuscript length, independent of folder and scene goals. */
	manuscriptWordGoal?: number;
	/** Story structure Add plot points creates canonical cards for; absent until the user picks one. */
	storyStructure?: StoryStructureId;
	adoptedStoryStructures?: CustomStructure[];
	/** Timeline category catalog of this project (`timeline-categories.ts`); dormant while it is a Series member. */
	timelineCategories?: TimelineCategory[];
	/**
	 * Vault path of the project's cover image, imported into its `Images` folder. Presentation only: it never
	 * affects identity, validation or attention, and a missing or unsupported file reads as no cover.
	 */
	coverImage?: string;
	/** Optional book details for manuscript export: title, author, contact, language, cover use and matter notes. */
	bookDetails?: BookDetails;
	/** Own custom calendar configuration, kept exactly as stored and retained while the project uses a shared calendar (`calendar-settings.ts`). */
	calendarConfiguration?: unknown;
	/** Explicit opt-in to the current Series's shared calendar for new Events; cleared on every membership change. */
	useSeriesCalendar?: boolean;
	/** A standalone project's own conversions between its calendars; kept but dormant while it is a Series member. */
	calendarConversions?: unknown;
	/** Knowledge learner types of this project's own catalog, kept exactly as stored (`knowledge-learners.ts`); dormant while it is a Series member. */
	knowledgeLearnerTypes?: unknown;
	needsAttention: boolean;
}

export interface SagaSeries extends LoreTypeCatalog {
	id: string;
	name: string;
	loreRoot?: string;
	planningRoot?: string;
	loreTypes: string[];
	/** Native owner Maps-folder rename locator; defaults to Maps. Never a second owner/root. */
	mapsFolderName?: string;
	loreHistoryFolderName?: string;
	/** Stable per-Lore-type scene assignment properties of the Series-shared catalog. */
	loreTypeProperties?: LoreTypePropertyMap;
	/** Associated Lore-note properties per type of the Series-shared catalog. */
	loreAssociatedProperties?: LoreAssociatedPropertyMap;
	/** Timeline category catalog shared by every member project. */
	timelineCategories?: TimelineCategory[];
	/** Optional shared calendar configuration; members use it only after opting in (`calendar-settings.ts`). */
	calendarConfiguration?: unknown;
	/** Series-owned ratio-and-anchor assignments between calendars; never copied on membership changes. */
	calendarConversions?: unknown;
	/** Knowledge learner types of the Series-shared catalog, kept exactly as stored (`knowledge-learners.ts`). */
	knowledgeLearnerTypes?: unknown;
	needsAttention: boolean;
}

export interface ProjectSettingsState {
	knowledgeClaims?: KnowledgeClaim[];
	relationshipClaims?: RelationshipClaim[];
	projectSchemaVersion: number;
	legacyProjectMigrationVersion: number;
	legacyProjectId: string | null;
	projects: SagaProject[];
	series: SagaSeries[];
	activeProjectId: string | null;
}

export interface RootValidationIssue {
	projectId?: string;
	seriesId?: string;
	kind: ConfigurationIssueKind;
	path: string;
	message: string;
}

export function normalizeLoreTypes(value: unknown, fallback: readonly string[] = DEFAULT_LORE_TYPES): string[] {
	const source = Array.isArray(value) ? value : fallback;
	const seen = new Set<string>();
	const result: string[] = [];
	for (const entry of source) {
		if (typeof entry !== 'string') continue;
		const type = entry.normalize('NFKC').trim().replace(/\s+/gu, ' ');
		const key = type.toLocaleLowerCase();
		if (!type || seen.has(key)) continue;
		seen.add(key);
		result.push(type);
	}
	return result;
}

export function effectiveLoreTypes(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
): readonly string[] {
	const project = projectId ? state.projects.find(record => record.id === projectId) : undefined;
	if (!project) return [];
	if (!project.seriesId) return project.loreTypes;
	return state.series.find(record => record.id === project.seriesId)?.loreTypes ?? [];
}

/** The existing effective catalog owner, shared by semantic consumers. */
export function effectiveLoreCatalog(state: Pick<ProjectSettingsState, 'projects' | 'series'>, projectId: string | null): LoreTypeCatalog | null {
	const project = state.projects.find(record => record.id === projectId);
	return project ? (project.seriesId ? state.series.find(record => record.id === project.seriesId) ?? null : project) : null;
}

/** The effective catalog's Lore types with their stable scene assignment properties (Series-owned for members). */
export function effectiveLoreTypeProperties(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
): LoreTypeProperty[] {
	const project = projectId ? state.projects.find(record => record.id === projectId) : undefined;
	if (!project) return [];
	const owner = project.seriesId ? state.series.find(record => record.id === project.seriesId) : project;
	return owner ? loreTypePropertiesFor(owner.loreTypes, owner.loreTypeProperties) : [];
}

/** The effective catalog's associated Lore-note properties per type (Series-owned for members). */
export function effectiveLoreAssociatedProperties(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
): LoreAssociatedPropertyMap {
	const project = projectId ? state.projects.find(record => record.id === projectId) : undefined;
	if (!project) return {};
	const owner = project.seriesId ? state.series.find(record => record.id === project.seriesId) : project;
	if (!owner) return {};
	const properties = normalizeLoreAssociatedProperties(owner.loreTypes, owner.loreAssociatedProperties);
	let identities; try { identities = inspectTypeIdentities({ ...owner, loreTypeIdentities: migrateTypeIdentities(owner) }); } catch { return properties; }
	for (const label of owner.loreTypes) {
		const resolved = resolveLoreType(owner, label);
		const identity = identities.find(entry => entry.id === resolved.id);
		if (identity) for (const former of identity.labels) properties[former] = properties[label.toLocaleLowerCase()] ?? [];
	}
	return properties;
}

/** The record that owns a project's effective Timeline category catalog: itself when standalone, else its Series. */
export function timelineCategoryOwner(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
): { kind: 'project' | 'series'; id: string } | null {
	const project = projectId ? state.projects.find(record => record.id === projectId) : undefined;
	if (!project) return null;
	if (!project.seriesId) return { kind: 'project', id: project.id };
	return state.series.some(record => record.id === project.seriesId) ? { kind: 'series', id: project.seriesId } : null;
}

/** The effective Timeline category catalog (Series-owned for members). */
export function effectiveTimelineCategories(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
): TimelineCategory[] {
	const owner = timelineCategoryOwner(state, projectId);
	if (!owner) return [];
	const record = owner.kind === 'project' ? state.projects.find(item => item.id === owner.id) : state.series.find(item => item.id === owner.id);
	return normalizeTimelineCategories(record?.timelineCategories);
}

export type VaultPathKind = 'missing' | 'file' | 'folder';

export interface SnapshotScope {
	manuscriptRoot: string;
	projectId: string;
	projectName: string;
	/** This project's associated (or, before the first snapshot, proposed) folder name below the shared `Snapshots` folder. */
	folderName: string;
	/** Folder names associated with every project sharing that `Snapshots` folder; never offered as legacy snapshots. */
	ownedFolderNames: string[];
	projectIds: string[];
	includeLegacyRootSnapshots: boolean;
	/** Why this project's snapshot folder cannot be used (moved out, association conflict); creation is refused. */
	issue?: string;
	/** Persists the proposed association before a legacy folder is created; protected captures need none. */
	claim?: () => Promise<void>;
	/** True while this scope's project and manuscript root are still the active ones; checked after every await. */
	current?: () => boolean;
}

interface RootEntry {
	ownerKind: 'project' | 'series';
	ownerId: string;
	ownerName: string;
	kind: ConfiguredRootKind;
	path: string;
}

export function normalizeConfiguredRoot(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	const trimmed = value.trim().replace(/\\/g, '/');
	if (!trimmed) return undefined;
	if (/^\/+$/u.test(trimmed)) return '/';
	const normalized = trimmed.replace(/^\/+|\/+$/g, '').replace(/\/{2,}/g, '/');
	return normalized && normalized !== '.' ? normalized : undefined;
}

export function configuredPathKey(path: string): string {
	const normalized = normalizeConfiguredRoot(path);
	return normalized === '/' ? '' : normalized ?? '';
}

export function configuredPathsOverlap(left: string, right: string): boolean {
	const a = configuredPathKey(left).toLocaleLowerCase();
	const b = configuredPathKey(right).toLocaleLowerCase();
	return !a || !b || a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);
}

export function configuredPathContains(parent: string, child: string): boolean {
	const root = configuredPathKey(parent).toLocaleLowerCase();
	const path = configuredPathKey(child).toLocaleLowerCase();
	return !root || path === root || path.startsWith(`${root}/`);
}

export function configuredRootParent(path: string): string {
	const key = configuredPathKey(path);
	const index = key.lastIndexOf('/');
	return index < 0 ? '' : key.slice(0, index);
}

export function operationalParentPath(manuscriptRoot: string, name: 'Snapshots' | 'Trash'): string {
	const parent = configuredRootParent(manuscriptRoot);
	return parent ? `${parent}/${name}` : name;
}

/** Prefix of a tracked folder locator whose folder was moved out of its parent (shared with the Maps locators). */
export const FOLDER_NEEDS_REPAIR_PREFIX = 'needs-repair:';

/** The human-readable, filesystem-safe folder name a project's name suggests. Never carries the stable ID. */
export function projectFolderBaseName(projectName: string): string {
	return Array.from(projectName.trim(), character => character.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(character) ? '-' : character)
		.join('').replace(/\s+/g, ' ').replace(/[. ]+$/g, '').slice(0, 80).replace(/[. ]+$/g, '') || 'Project';
}

/** `Project Name--stable-project-id`: the property value form (`saga-project`, `saga-books`); never a folder name. */
export function projectReferenceValue(projectName: string, projectId: string): string {
	return `${projectFolderBaseName(projectName)}--${projectId}`;
}

/** The retired `<name>--<id>` (or ID-only) folder convention; recognized only to migrate such folders. */
export function isLegacyProjectFolderName(folderName: string, projectId: string): boolean {
	const name = folderName.toLocaleLowerCase();
	const id = projectId.toLocaleLowerCase();
	return name === id || name.endsWith(`--${id}`);
}

/** The visible part of a legacy folder name (`Book One--project-…` → `Book One`); ID-only folders have none. */
export function legacyProjectFolderPrefix(folderName: string, projectId: string): string | null {
	if (folderName.toLocaleLowerCase() === projectId.toLocaleLowerCase()) return null;
	return folderName.slice(0, folderName.length - projectId.length - 2) || null;
}

/** `base`, else `base (2)`, `base (3)`…: the first name no taken name matches (callers compare case-insensitively). */
export function uniqueProjectFolderName(base: string, taken: (name: string) => boolean): string {
	if (!taken(base)) return base;
	for (let number = 2; number < 10000; number++) {
		const candidate = `${base} (${number})`;
		if (!taken(candidate)) return candidate;
	}
	throw new Error(`Could not find a free folder name for ${base}.`);
}

/** A stored association: one plain folder name, or a needs-repair locator. Anything else is dropped on load. */
export function normalizeProjectFolderName(value: unknown): string | undefined {
	if (typeof value !== 'string') return undefined;
	if (value.startsWith(FOLDER_NEEDS_REPAIR_PREFIX)) return value.length > FOLDER_NEEDS_REPAIR_PREFIX.length ? value : undefined;
	return value && value === value.trim() && value !== '.' && value !== '..' && !/[\\/]/u.test(value)
		&& !Array.from(value).some(character => character.charCodeAt(0) < 32) ? value : undefined;
}

export function projectOperationalPath(manuscriptRoot: string, name: 'Snapshots' | 'Trash', folderName: string): string {
	return `${operationalParentPath(manuscriptRoot, name)}/${folderName}`;
}

export type OperationalFolderKind = 'Snapshots' | 'Trash';
export const OPERATIONAL_FOLDER_FIELD = { Snapshots: 'snapshotFolderName', Trash: 'trashFolderName' } as const;

export type ProjectOperationalFolder =
	| { status: 'ready'; parent: string; name: string; path: string; associated: boolean }
	| { status: 'invalid'; message: string };

/** Folder names other projects associate inside the same shared `Snapshots`/`Trash` folder. */
export function operationalFolderReservedNames(projects: readonly SagaProject[], projectId: string, kind: OperationalFolderKind): string[] {
	const project = projects.find(record => record.id === projectId);
	const root = normalizeConfiguredRoot(project?.manuscriptRoot);
	if (!root) return [];
	const parent = operationalParentPath(root, kind).toLocaleLowerCase();
	const field = OPERATIONAL_FOLDER_FIELD[kind];
	return projects.flatMap(other => {
		const otherRoot = normalizeConfiguredRoot(other.manuscriptRoot);
		const name = other[field];
		return other.id !== projectId && otherRoot && name && !name.startsWith(FOLDER_NEEDS_REPAIR_PREFIX)
			&& operationalParentPath(otherRoot, kind).toLocaleLowerCase() === parent ? [name] : [];
	});
}

/**
 * `<manuscript parent>/<Snapshots|Trash>/<folder>`: the associated folder, or a proposed clean name that no child
 * of the shared folder (`childNames`, any kind) and no other project's association uses. An unassociated project
 * never takes over an existing folder; the proposal is associated (`claim`) before the folder is first created.
 */
export function resolveProjectOperationalFolder(
	projects: readonly SagaProject[],
	projectId: string,
	kind: OperationalFolderKind,
	childNames: (parent: string) => readonly string[] = () => [],
): ProjectOperationalFolder | null {
	const project = projects.find(record => record.id === projectId);
	const root = normalizeConfiguredRoot(project?.manuscriptRoot);
	if (!project || !root) return null;
	const parent = operationalParentPath(root, kind);
	const reserved = operationalFolderReservedNames(projects, projectId, kind).map(name => name.toLocaleLowerCase());
	const associated = project[OPERATIONAL_FOLDER_FIELD[kind]];
	if (associated?.startsWith(FOLDER_NEEDS_REPAIR_PREFIX))
		return { status: 'invalid', message: `${project.name}'s ${kind} folder was moved out of ${parent} (${associated.slice(FOLDER_NEEDS_REPAIR_PREFIX.length)}). Move it back to reconnect it.` };
	if (associated) {
		if (reserved.includes(associated.toLocaleLowerCase()))
			return { status: 'invalid', message: `Another project also uses ${parent}/${associated}. Rename one of the folders in File Explorer.` };
		return { status: 'ready', parent, name: associated, path: `${parent}/${associated}`, associated: true };
	}
	const taken = new Set([...reserved, ...childNames(parent).map(name => name.toLocaleLowerCase())]);
	const name = uniqueProjectFolderName(projectFolderBaseName(project.name), candidate => taken.has(candidate.toLocaleLowerCase()));
	return { status: 'ready', parent, name, path: `${parent}/${name}`, associated: false };
}

/** Records the folder association; the caller creates the folder and persists the returned projects. */
export function associateProjectFolder(
	projects: SagaProject[],
	projectId: string,
	field: 'planningFolderName' | 'snapshotFolderName' | 'trashFolderName',
	name: string,
): SagaProject[] {
	const folderName = normalizeProjectFolderName(name);
	if (!folderName || folderName.startsWith(FOLDER_NEEDS_REPAIR_PREFIX)) throw new Error(`${name} is not a valid folder name.`);
	if (!projects.some(project => project.id === projectId)) throw new Error('That project no longer exists.');
	return projects.map(project => {
		if (project.id !== projectId) return project;
		const next = { ...project, [field]: folderName };
		if (field === 'planningFolderName') delete next.legacyPlanningFolderName;
		return next;
	});
}

export function legacySnapshotPath(manuscriptRoot: string): string {
	return operationalParentPath(manuscriptRoot, 'Snapshots');
}

function rootEntries(projects: SagaProject[], series: SagaSeries[]): RootEntry[] {
	const entries: RootEntry[] = [];
	for (const project of projects) {
		for (const kind of ['manuscriptRoot', 'standaloneLoreRoot'] as const) {
			const path = normalizeConfiguredRoot(project[kind]);
			if (path) entries.push({ ownerKind: 'project', ownerId: project.id, ownerName: project.name, kind, path });
		}
		if (!project.seriesId) {
			const path = normalizeConfiguredRoot(project.standalonePlanningRoot);
			if (path) entries.push({ ownerKind: 'project', ownerId: project.id, ownerName: project.name, kind: 'standalonePlanningRoot', path });
		}
	}
	for (const record of series) {
		const path = normalizeConfiguredRoot(record.loreRoot);
		if (path) entries.push({ ownerKind: 'series', ownerId: record.id, ownerName: record.name, kind: 'seriesLoreRoot', path });
		const planning = normalizeConfiguredRoot(record.planningRoot);
		if (planning) entries.push({ ownerKind: 'series', ownerId: record.id, ownerName: record.name, kind: 'seriesPlanningRoot', path: planning });
	}
	return entries;
}

function rootLabel(root: RootEntry): string {
	const owner = root.ownerKind === 'series' ? `Series ${root.ownerName}` : root.ownerName;
	const label = root.kind === 'manuscriptRoot' ? 'manuscript root'
		: root.kind === 'standaloneLoreRoot' || root.kind === 'seriesLoreRoot' ? 'lore root'
		: 'Planning root';
	return `${owner} ${label} (${root.path})`;
}

function effectivePlanningRoot(project: SagaProject, series: SagaSeries[]): string | undefined {
	return normalizeConfiguredRoot(project.seriesId
		? series.find(record => record.id === project.seriesId)?.planningRoot
		: project.standalonePlanningRoot);
}

/** Canonical structural validator used by migration, Settings, and vault-rename handling. */
export function validateProjectRoots(
	projects: SagaProject[],
	pathKind?: (path: string) => VaultPathKind,
	series: SagaSeries[] = [],
): RootValidationIssue[] {
	const roots = rootEntries(projects, series);
	const issues: RootValidationIssue[] = [];
	const seen = new Set<string>();
	const add = (root: RootEntry, message: string): void => {
		const key = `${root.ownerKind}\u0000${root.ownerId}\u0000${root.kind}\u0000${message}`;
		if (!seen.has(key)) {
			seen.add(key);
			issues.push({
				...(root.ownerKind === 'project' ? { projectId: root.ownerId } : { seriesId: root.ownerId }),
				kind: root.kind,
				path: root.path,
				message,
			});
		}
	};
	const addMembership = (project: SagaProject, message: string): void => {
		const key = `project\u0000${project.id}\u0000seriesMembership\u0000${message}`;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push({ projectId: project.id, kind: 'seriesMembership', path: '', message });
	};
	const addCanvas = (project: SagaProject, path: string, message: string): void => {
		const key = `project\u0000${project.id}\u0000planningCanvas\u0000${message}`;
		if (seen.has(key)) return;
		seen.add(key);
		issues.push({ projectId: project.id, kind: 'planningCanvas', path, message });
	};
	const seriesIds = new Set(series.map(record => record.id));
	for (const project of projects) {
		if (!project.seriesId) continue;
		if (!seriesIds.has(project.seriesId)) addMembership(project, `${project.name} references a Series that no longer exists.`);
		if (normalizeConfiguredRoot(project.standaloneLoreRoot)) {
			addMembership(project, `${project.name} cannot keep a standalone lore root while it belongs to a Series.`);
		}
	}

	for (let leftIndex = 0; leftIndex < roots.length; leftIndex++) {
		const left = roots[leftIndex];
		if (!left) continue;
		for (let rightIndex = leftIndex + 1; rightIndex < roots.length; rightIndex++) {
			const right = roots[rightIndex];
			if (!right || !configuredPathsOverlap(left.path, right.path)) continue;
			const allowedSameProjectPair = left.ownerKind === right.ownerKind && left.ownerId === right.ownerId
				&& left.kind === right.kind;
			if (allowedSameProjectPair) continue;
			add(left, `${rootLabel(left)} overlaps ${rootLabel(right)}.`);
			add(right, `${rootLabel(right)} overlaps ${rootLabel(left)}.`);
		}
	}

	const manuscripts = roots.filter(root => root.kind === 'manuscriptRoot');
	for (const manuscript of manuscripts) {
		for (const name of ['Snapshots', 'Trash'] as const) {
			const reserved = operationalParentPath(manuscript.path, name);
			for (const root of roots) {
				// Vault root is intentionally allowed to contain its own reserved children.
				if (root === manuscript && manuscript.path === '/') continue;
				if (!configuredPathsOverlap(root.path, reserved)) continue;
				add(root, `${rootLabel(root)} overlaps reserved operational path ${reserved}.`);
			}
			if (pathKind?.(reserved) === 'file') add(manuscript, `${reserved} is a file and cannot be used as the shared ${name} folder.`);
			const folderName = projects.find(project => project.id === manuscript.ownerId)?.[OPERATIONAL_FOLDER_FIELD[name]];
			const child = folderName && !folderName.startsWith(FOLDER_NEEDS_REPAIR_PREFIX) ? projectOperationalPath(manuscript.path, name, folderName) : null;
			if (child && pathKind?.(child) === 'file') add(manuscript, `${child} is a file and cannot be used for project operations.`);
		}
	}
	for (const root of roots) {
		if (pathKind?.(root.path) === 'file') add(root, `${root.path} is a file and cannot be used as a configured folder.`);
	}
	const canvasOwners = new Map<string, SagaProject>();
	for (const project of projects) {
		const path = normalizeConfiguredRoot(project.planningCanvas);
		if (!path) continue;
		const root = effectivePlanningRoot(project, series);
		const fileName = configuredPathKey(path).split('/').pop() ?? '';
		if (!root) addCanvas(project, path, `${project.name} has a registered Planning Canvas but no effective Planning root.`);
		else if (configuredRootParent(path).toLocaleLowerCase() !== configuredPathKey(root).toLocaleLowerCase()) {
			addCanvas(project, path, `${path} must be directly inside ${project.name}'s effective Planning root (${root}).`);
		}
		if (!/^[^/]+\.canvas$/iu.test(fileName)) addCanvas(project, path, `${path} must be a native .canvas file.`);
		if (pathKind && pathKind(path) !== 'file') addCanvas(project, path, `${path} is missing or is not a Canvas file.`);
		const key = configuredPathKey(path).toLocaleLowerCase();
		const other = canvasOwners.get(key);
		if (other) {
			addCanvas(project, path, `${path} is already registered by ${other.name}.`);
			addCanvas(other, path, `${path} is also registered by ${project.name}.`);
		} else canvasOwners.set(key, project);
	}

	return issues;
}

export function projectNeedsAttention(
	project: SagaProject,
	projects: SagaProject[],
	folderExists: (path: string) => boolean,
	series: SagaSeries[] = [],
): boolean {
	const manuscript = normalizeConfiguredRoot(project.manuscriptRoot);
	const owningSeries = project.seriesId ? series.find(record => record.id === project.seriesId) : null;
	const lore = normalizeConfiguredRoot(owningSeries?.loreRoot ?? project.standaloneLoreRoot);
	const planning = effectivePlanningRoot(project, series);
	if (!manuscript || !lore) return true;
	if (!folderExists(manuscript) || !folderExists(lore)) return true;
	if (planning && !folderExists(planning)) return true;
	return validateProjectRoots(projects, undefined, series).some(issue => issue.projectId === project.id
		|| (!!owningSeries && issue.seriesId === owningSeries.id));
}

export function refreshConfigurationAttention(
	projects: SagaProject[],
	series: SagaSeries[],
	folderExists: (path: string) => boolean,
	pathKind?: (path: string) => VaultPathKind,
): { projects: SagaProject[]; series: SagaSeries[] } {
	const issues = validateProjectRoots(projects, pathKind, series);
	const invalidProjects = new Set(issues.flatMap(issue => issue.projectId ? [issue.projectId] : []));
	const invalidSeries = new Set(issues.flatMap(issue => issue.seriesId ? [issue.seriesId] : []));
	const nextSeries = series.map(record => {
		const root = normalizeConfiguredRoot(record.loreRoot);
		const planning = normalizeConfiguredRoot(record.planningRoot);
		return {
			...record,
			needsAttention: !root || !folderExists(root) || (!!planning && !folderExists(planning)) || invalidSeries.has(record.id),
		};
	});
	const seriesById = new Map(nextSeries.map(record => [record.id, record]));
	const nextProjects = projects.map(project => {
		const manuscript = normalizeConfiguredRoot(project.manuscriptRoot);
		const owningSeries = project.seriesId ? seriesById.get(project.seriesId) : undefined;
		const lore = normalizeConfiguredRoot(owningSeries?.loreRoot ?? project.standaloneLoreRoot);
		const planning = effectivePlanningRoot(project, nextSeries);
		return {
		...project,
		needsAttention: !manuscript
			|| !folderExists(manuscript)
			|| !lore
			|| !folderExists(lore)
			|| (!!planning && !folderExists(planning))
			|| (!!planning && !project.planningCanvas)
			|| invalidProjects.has(project.id)
			|| (!!project.seriesId && (!owningSeries || owningSeries.needsAttention)),
		};
	});
	return { projects: nextProjects, series: nextSeries };
}

export function refreshProjectAttention(
	projects: SagaProject[],
	folderExists: (path: string) => boolean,
	pathKind?: (path: string) => VaultPathKind,
	series: SagaSeries[] = [],
): SagaProject[] {
	return refreshConfigurationAttention(projects, series, folderExists, pathKind).projects;
}

function validProjectId(value: unknown): value is string {
	return typeof value === 'string' && /^[a-z0-9][a-z0-9_-]*$/iu.test(value);
}

function uniqueProjectId(used: Set<string>, createId: () => string): string {
	for (let attempt = 0; attempt < 100; attempt++) {
		const candidate = createId().trim();
		if (validProjectId(candidate) && !used.has(candidate)) return candidate;
	}
	throw new Error('Could not create a unique project ID.');
}

export function createStableProjectId(): string {
	const uuid = window.crypto?.randomUUID?.();
	return uuid ? `project-${uuid}` : `project-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function createStableSeriesId(): string {
	const uuid = window.crypto?.randomUUID?.();
	return uuid ? `series-${uuid}` : `series-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export interface ProjectMigrationResult extends ProjectSettingsState {
	changed: boolean;
}

/** Calendar settings are carried over exactly as stored (malformed values included, for repair); they are inspected strictly when read. */
/** Fields kept exactly as stored (calendar configuration, Knowledge learner types); their owners validate them on use. */
function verbatimFields(source: object, keys: readonly string[]): Record<string, unknown> {
	const fields: Record<string, unknown> = {};
	for (const key of keys) { const value = (source as Record<string, unknown>)[key]; if (value !== undefined) fields[key] = structuredClone(value); }
	return fields;
}

function validSeriesOrder(value: unknown): value is number {
	return typeof value === 'number' && Number.isInteger(value) && value > 0;
}

/** Derive one stable order from member fields, using persisted project order as the fallback. */
export function orderedSeriesProjects(projects: readonly SagaProject[], seriesId: string): SagaProject[] {
	return projects
		.map((project, index) => ({ project, index }))
		.filter(entry => entry.project.seriesId === seriesId)
		.sort((left, right) => {
			const leftOrder = validSeriesOrder(left.project.seriesOrder) ? left.project.seriesOrder : Number.POSITIVE_INFINITY;
			const rightOrder = validSeriesOrder(right.project.seriesOrder) ? right.project.seriesOrder : Number.POSITIVE_INFINITY;
			return leftOrder - rightOrder || left.index - right.index;
		})
		.map(entry => entry.project);
}

/** Enforce unique contiguous Series positions without persisting a second member list. */
export function normalizeSeriesProjectOrders(projects: SagaProject[]): SagaProject[] {
	const expected = new Map<string, number>();
	const seriesIds = [...new Set(projects.flatMap(project => project.seriesId ? [project.seriesId] : []))];
	for (const seriesId of seriesIds) {
		orderedSeriesProjects(projects, seriesId).forEach((project, index) => expected.set(project.id, index + 1));
	}
	let changed = false;
	const normalized = projects.map(project => {
		const order = expected.get(project.id);
		if (order === undefined) {
			if (!Object.prototype.hasOwnProperty.call(project, 'seriesOrder')) return project;
			const next = { ...project };
			delete next.seriesOrder;
			changed = true;
			return next;
		}
		if (project.seriesOrder === order) return project;
		changed = true;
		return { ...project, seriesOrder: order };
	});
	return changed ? normalized : projects;
}

export function seriesOrderPositions(projects: readonly SagaProject[], seriesId: string): number[] {
	return orderedSeriesProjects(projects, seriesId).map((_, index) => index + 1);
}

/** Move one member and atomically resequence its complete Series. */
export function moveProjectInSeries(projects: SagaProject[], projectId: string, position: number): SagaProject[] {
	const normalized = normalizeSeriesProjectOrders(projects);
	const project = projectById(normalized, projectId);
	if (!project.seriesId) throw new Error('Only a Series member has a Series order.');
	const members = orderedSeriesProjects(normalized, project.seriesId);
	if (!Number.isInteger(position) || position < 1 || position > members.length) {
		throw new Error(`Series order must be between 1 and ${members.length}.`);
	}
	const reordered = members.filter(member => member.id !== projectId);
	reordered.splice(position - 1, 0, project);
	const positions = new Map(reordered.map((member, index) => [member.id, index + 1]));
	return normalized.map(candidate => positions.has(candidate.id)
		? { ...candidate, seriesOrder: positions.get(candidate.id)! }
		: candidate);
}

/** The sole Binder eligibility selector: one existing Series with at least two members. */
export function binderSeriesProjects(
	state: Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>,
): SagaProject[] {
	const current = activeProject(state);
	if (!current?.seriesId || !state.series.some(record => record.id === current.seriesId)) return [];
	const members = orderedSeriesProjects(state.projects, current.seriesId);
	return members.length > 1 ? members : [];
}

export function selectBinderSeriesProject(
	state: Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>,
	projectId: string,
): string {
	const target = binderSeriesProjects(state).find(project => project.id === projectId);
	if (!target) throw new Error('The Binder can switch only between projects in the active Series.');
	return target.id;
}

/** One-way compatibility migration. The legacy key is read only while the marker is absent. */
export function migrateProjectSettings(
	stored: Record<string, unknown>,
	folderExists: (path: string) => boolean,
	createId: () => string = createStableProjectId,
	createSeriesId: () => string = createStableSeriesId,
): ProjectMigrationResult {
	const marker = Number(stored.legacyProjectMigrationVersion) || 0;
	const schema = Number(stored.projectSchemaVersion) || 0;
	const rawProjects = Array.isArray(stored.projects) ? stored.projects : [];
	const used = new Set<string>();
	let changed = schema !== PROJECT_SCHEMA_VERSION || marker < LEGACY_PROJECT_MIGRATION_VERSION;
	let projects: SagaProject[] = [];
	const rawSeries = Array.isArray(stored.series) ? stored.series : [];
	const usedSeriesIds = new Set<string>();
	const seriesNeedingLoreTypes = new Set<string>();
	const seriesNeedingTypeIdentities = new Set<string>();
	let series: SagaSeries[] = [];

	for (const raw of rawSeries) {
		if (!raw || typeof raw !== 'object') { changed = true; continue; }
		const source = raw as Partial<SagaSeries>;
		let id = source.id;
		if (!validProjectId(id) || usedSeriesIds.has(id)) { id = uniqueProjectId(usedSeriesIds, createSeriesId); changed = true; }
		usedSeriesIds.add(id);
		const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : 'Untitled series';
		const loreRoot = normalizeConfiguredRoot(source.loreRoot);
		// Obsolete Series-shared Timeline roots are dropped; the Timeline now lives in each project folder.
		if ('timelineFolder' in source) changed = true;
		const planningRoot = normalizeConfiguredRoot(source.planningRoot);
		const hasLoreTypes = Object.prototype.hasOwnProperty.call(source, 'loreTypes');
		const loreTypes = hasLoreTypes ? normalizeLoreTypes(source.loreTypes) : [];
		if (!hasLoreTypes) seriesNeedingLoreTypes.add(id);
		if (!hasLoreTypes || JSON.stringify(source.loreTypes) !== JSON.stringify(loreTypes)) changed = true;
		const loreTypeIdentities = migrateTypeIdentities({ loreTypes, loreTypeIdentities: source.loreTypeIdentities });
		if (source.loreTypeIdentities === undefined) { seriesNeedingTypeIdentities.add(id); changed = true; }
		const loreTypeProperties = assignLoreTypeProperties(loreTypes, source.loreTypeProperties);
		if (!sameLoreTypeProperties(source.loreTypeProperties, loreTypeProperties)) changed = true;
		const loreAssociatedProperties = normalizeLoreAssociatedProperties(loreTypes, source.loreAssociatedProperties);
		if (!sameLoreAssociatedProperties(source.loreAssociatedProperties, loreAssociatedProperties)) changed = true;
		const timelineCategories = normalizeTimelineCategories(source.timelineCategories);
		if (!sameTimelineCategories(source.timelineCategories, timelineCategories)) changed = true;
		series.push({ id, name, ...(loreRoot ? { loreRoot } : {}),
			...(planningRoot ? { planningRoot } : {}), ...(source.mapsFolderName ? { mapsFolderName: source.mapsFolderName } : {}), ...(source.loreHistoryFolderName ? { loreHistoryFolderName: source.loreHistoryFolderName } : {}), loreTypes, loreTypeIdentities, loreTypeProperties, loreAssociatedProperties, timelineCategories,
			...verbatimFields(source, ['calendarConfiguration', 'calendarConversions', 'knowledgeLearnerTypes']), needsAttention: true });
	}

	for (const raw of rawProjects) {
		if (!raw || typeof raw !== 'object') { changed = true; continue; }
		const source = raw as Partial<SagaProject>;
		let id = source.id;
		if (!validProjectId(id) || used.has(id)) { id = uniqueProjectId(used, createId); changed = true; }
		used.add(id);
		const name = typeof source.name === 'string' && source.name.trim() ? source.name.trim() : 'Untitled project';
		const manuscriptRoot = normalizeConfiguredRoot(source.manuscriptRoot);
		const standaloneLoreRoot = normalizeConfiguredRoot(source.standaloneLoreRoot);
		if ('standaloneTimelineFolder' in source) changed = true;
		const standalonePlanningRoot = normalizeConfiguredRoot(source.standalonePlanningRoot);
		const planningCanvas = normalizeConfiguredRoot(source.planningCanvas);
		const seriesId = source.seriesId === null || source.seriesId === undefined
			? null
			: validProjectId(source.seriesId) ? source.seriesId : null;
		if (seriesId !== source.seriesId && source.seriesId !== undefined) changed = true;
		const seriesOrder = seriesId && validSeriesOrder(source.seriesOrder) ? source.seriesOrder : undefined;
		if (source.seriesOrder !== seriesOrder) changed = true;
		const loreTypes = normalizeLoreTypes(source.loreTypes);
		if (JSON.stringify(source.loreTypes) !== JSON.stringify(loreTypes)) changed = true;
		const loreTypeIdentities = migrateTypeIdentities({ loreTypes, loreTypeIdentities: source.loreTypeIdentities });
		if (source.loreTypeIdentities === undefined) changed = true;
		const loreTypeProperties = assignLoreTypeProperties(loreTypes, source.loreTypeProperties);
		if (!sameLoreTypeProperties(source.loreTypeProperties, loreTypeProperties)) changed = true;
		const loreAssociatedProperties = normalizeLoreAssociatedProperties(loreTypes, source.loreAssociatedProperties);
		if (!sameLoreAssociatedProperties(source.loreAssociatedProperties, loreAssociatedProperties)) changed = true;
		const automaticLoreLinking = schema >= 5 && source.automaticLoreLinking === true;
		const loreLinkPreferences = Array.isArray(source.loreLinkPreferences) ? source.loreLinkPreferences.filter(value =>
			value && value.projectId === id && typeof value.phrase === 'string' && typeof value.target === 'string'
			&& Array.isArray(value.candidates) && value.candidates.every(path => typeof path === 'string') && value.candidates.includes(value.target)) : [];
		const adoptedStoryStructures = readLibrary(source.adoptedStoryStructures);
		const storyStructure = isStoryStructureId(source.storyStructure) ? source.storyStructure : adoptedStoryStructures.find(s => s.id === source.storyStructure)?.id;
		if (source.adoptedStoryStructures !== undefined && JSON.stringify(adoptedStoryStructures) !== JSON.stringify(source.adoptedStoryStructures)) changed = true;
		if (source.storyStructure !== storyStructure) changed = true;
		const timelineCategories = normalizeTimelineCategories(source.timelineCategories);
		if (!sameTimelineCategories(source.timelineCategories, timelineCategories)) changed = true;
		const coverImage = normalizeCoverImagePath(source.coverImage);
		if (source.coverImage !== coverImage) changed = true;
		const bookDetails = normalizeBookDetails(source.bookDetails);
		if (JSON.stringify(source.bookDetails) !== JSON.stringify(bookDetails)) changed = true;
		// A shared-calendar opt-in belongs to the current membership only; a stray or malformed flag is not carried into a future Series.
		const useSeriesCalendar = seriesId !== null && source.useSeriesCalendar === true;
		if (source.useSeriesCalendar !== undefined && !useSeriesCalendar) changed = true;
		const folderNames: Partial<Pick<SagaProject, 'planningFolderName' | 'legacyPlanningFolderName' | 'snapshotFolderName' | 'trashFolderName'>> = {};
		for (const field of ['planningFolderName', 'legacyPlanningFolderName', 'snapshotFolderName', 'trashFolderName'] as const) {
			const value = normalizeProjectFolderName(source[field]);
			if (value !== source[field]) changed = true;
			if (value) folderNames[field] = value;
		}
		// A migration journal only means something next to the association it renames to.
		if (folderNames.legacyPlanningFolderName && (!folderNames.planningFolderName || folderNames.planningFolderName.startsWith(FOLDER_NEEDS_REPAIR_PREFIX)
			|| folderNames.legacyPlanningFolderName.startsWith(FOLDER_NEEDS_REPAIR_PREFIX))) { delete folderNames.legacyPlanningFolderName; changed = true; }
		projects.push({ id, name, ...(manuscriptRoot ? { manuscriptRoot } : {}), ...(standaloneLoreRoot ? { standaloneLoreRoot } : {}),
			...(standalonePlanningRoot ? { standalonePlanningRoot } : {}), ...(planningCanvas ? { planningCanvas } : {}),
			seriesId, ...(seriesOrder ? { seriesOrder } : {}), ...(source.mapsFolderName ? { mapsFolderName: source.mapsFolderName } : {}), ...(source.loreHistoryFolderName ? { loreHistoryFolderName: source.loreHistoryFolderName } : {}), ...folderNames, loreTypes, loreTypeIdentities, loreTypeProperties, loreAssociatedProperties, automaticLoreLinking, loreLinkPreferences,
			...(manuscriptGoal(source.manuscriptWordGoal) && { manuscriptWordGoal: source.manuscriptWordGoal }),
			...(storyStructure ? { storyStructure } : {}), ...(adoptedStoryStructures.length ? { adoptedStoryStructures } : {}), timelineCategories, ...(coverImage ? { coverImage } : {}), ...(bookDetails ? { bookDetails } : {}),
			...verbatimFields(source, ['calendarConfiguration', 'calendarConversions', 'knowledgeLearnerTypes']), ...(useSeriesCalendar ? { useSeriesCalendar } : {}), needsAttention: true });
	}
	if (seriesNeedingLoreTypes.size) {
		series = series.map(record => {
			if (!seriesNeedingLoreTypes.has(record.id)) return record;
			const members = projects.filter(project => project.seriesId === record.id);
			const loreTypes = members.length
				? normalizeLoreTypes(members.flatMap(project => project.loreTypes), [])
				: normalizeLoreTypes(undefined);
			// Member keys seed the Series catalog; a key two members assigned differently is reassigned once.
			const seeded = Object.assign({}, ...members.map(project => project.loreTypeProperties ?? {})) as LoreTypePropertyMap;
			const associated = Object.assign({}, ...members.map(project => project.loreAssociatedProperties ?? {})) as LoreAssociatedPropertyMap;
			return { ...record, loreTypes, loreTypeIdentities: migrateTypeIdentities({ loreTypes, loreTypeIdentities: seriesNeedingTypeIdentities.has(record.id) ? undefined : record.loreTypeIdentities }), loreTypeProperties: assignLoreTypeProperties(loreTypes, seeded),
				loreAssociatedProperties: normalizeLoreAssociatedProperties(loreTypes, associated) };
		});
	}

	let legacyProjectId = validProjectId(stored.legacyProjectId) ? stored.legacyProjectId : null;
	let activeProjectId = validProjectId(stored.activeProjectId) ? stored.activeProjectId : null;
	if (marker < LEGACY_PROJECT_MIGRATION_VERSION) {
		const legacyRoot = normalizeConfiguredRoot(stored.mySetting);
		if (legacyRoot) {
			const id = uniqueProjectId(used, createId);
			used.add(id);
			const name = legacyRoot === '/' ? 'Saga project' : legacyRoot.split('/').pop() || 'Saga project';
			const loreTypes = normalizeLoreTypes(undefined);
			projects.push({ id, name, manuscriptRoot: legacyRoot, seriesId: null,
				loreTypes, loreTypeIdentities: migrateTypeIdentities({ loreTypes }), loreTypeProperties: assignLoreTypeProperties(loreTypes, undefined),
				loreAssociatedProperties: normalizeLoreAssociatedProperties(loreTypes, undefined), automaticLoreLinking: false, loreLinkPreferences: [],
				timelineCategories: [], needsAttention: true });
			legacyProjectId = id;
			activeProjectId = id;
		}
	}
	if (!projects.some(project => project.id === activeProjectId)) activeProjectId = null;
	const orderedProjects = normalizeSeriesProjectOrders(projects);
	if (orderedProjects !== projects) changed = true;
	projects = orderedProjects;
	const refreshed = refreshConfigurationAttention(projects, series, folderExists);
	projects = refreshed.projects;
	series = refreshed.series;
	return {
		projectSchemaVersion: PROJECT_SCHEMA_VERSION,
		legacyProjectMigrationVersion: LEGACY_PROJECT_MIGRATION_VERSION,
		legacyProjectId,
		projects,
		series,
		activeProjectId,
		changed,
	};
}

export function activeProject(state: Pick<ProjectSettingsState, 'projects' | 'activeProjectId'>): SagaProject | null {
	return state.activeProjectId ? state.projects.find(project => project.id === state.activeProjectId) ?? null : null;
}

export type EffectiveLoreScopeStatus = 'none' | 'unset' | 'missing' | 'invalid' | 'ready';

export interface EffectiveLoreScope {
	projectId: string | null;
	seriesId: string | null;
	source: 'none' | 'standalone' | 'series';
	root: string | null;
	status: EffectiveLoreScopeStatus;
	message?: string;
}

/** One downstream contract for the sole lore scope owned by a project or its Series. */
export function resolveEffectiveLoreScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
	pathKind?: (path: string) => VaultPathKind,
): EffectiveLoreScope {
	if (!projectId) return { projectId: null, seriesId: null, source: 'none', root: null, status: 'none' };
	const project = state.projects.find(record => record.id === projectId);
	if (!project) return { projectId, seriesId: null, source: 'none', root: null, status: 'invalid', message: 'That project no longer exists.' };
	const issues = validateProjectRoots(state.projects, pathKind, state.series);
	if (project.seriesId) {
		const record = state.series.find(candidate => candidate.id === project.seriesId);
		if (!record) return { projectId, seriesId: project.seriesId, source: 'series', root: null, status: 'invalid', message: `${project.name} references a Series that no longer exists.` };
		const root = normalizeConfiguredRoot(record.loreRoot) ?? null;
		if (!root) return { projectId, seriesId: record.id, source: 'series', root: null, status: 'unset', message: `${record.name} has no lore root configured.` };
		const issue = issues.find(candidate => (candidate.seriesId === record.id && candidate.kind === 'seriesLoreRoot')
			|| (candidate.projectId === project.id && (candidate.kind === 'seriesMembership' || candidate.kind === 'manuscriptRoot')));
		if (issue) return { projectId, seriesId: record.id, source: 'series', root, status: 'invalid', message: issue.message };
		if (pathKind && pathKind(root) !== 'folder') return { projectId, seriesId: record.id, source: 'series', root, status: 'missing', message: `${root} is missing or is not a folder.` };
		return { projectId, seriesId: record.id, source: 'series', root, status: 'ready' };
	}
	const root = normalizeConfiguredRoot(project.standaloneLoreRoot) ?? null;
	if (!root) return { projectId, seriesId: null, source: 'standalone', root: null, status: 'unset', message: `${project.name} has no standalone lore root configured.` };
	const issue = issues.find(candidate => candidate.projectId === project.id
		&& (candidate.kind === 'standaloneLoreRoot' || candidate.kind === 'manuscriptRoot'));
	if (issue) return { projectId, seriesId: null, source: 'standalone', root, status: 'invalid', message: issue.message };
	if (pathKind && pathKind(root) !== 'folder') return { projectId, seriesId: null, source: 'standalone', root, status: 'missing', message: `${root} is missing or is not a folder.` };
	return { projectId, seriesId: null, source: 'standalone', root, status: 'ready' };
}

export function activeEffectiveLoreScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>,
	pathKind?: (path: string) => VaultPathKind,
): EffectiveLoreScope {
	return resolveEffectiveLoreScope(state, state.activeProjectId, pathKind);
}

export type EffectiveTimelineScopeStatus = 'none' | 'unset' | 'missing' | 'invalid' | 'ready';

export interface EffectiveTimelineScope {
	projectId: string | null;
	seriesId: string | null;
	source: 'none' | 'standalone' | 'series';
	/** The effective Planning root (standalone or Series-owned) that holds the project folder. */
	planningRoot?: string | null;
	/** `<Planning root>/<project folder>`; the folder may not exist yet (created with the first event). */
	projectFolder?: string | null;
	/** `<project folder>/Timeline`. */
	folder: string | null;
	/** False while the project folder name is only proposed (see `EffectiveProjectFolder.associated`). */
	associated?: boolean;
	status: EffectiveTimelineScopeStatus;
	message?: string;
}

export type ProjectFolderResolution =
	/** No folder yet: `name` is the association, or (`associated: false`) the proposal the first creation claims. */
	| { status: 'missing'; name: string; associated: boolean }
	/** `legacy`: an unmigrated `<name>--<id>` folder, used as it is until the startup migration renames it. */
	| { status: 'ready'; name: string; legacy?: boolean }
	| { status: 'ambiguous'; names: string[] }
	| { status: 'invalid'; message: string };

export type ProjectFolderOwner = Pick<SagaProject, 'id' | 'name' | 'planningFolderName' | 'legacyPlanningFolderName'>;

/**
 * The explicit association owns the folder; the project name only suggests a name for a folder not created yet,
 * and a project rename never renames the folder. `reserved` are names other owners in this Planning root use
 * (other members' associations, the Maps and Lore history folders); `occupied` reports non-folder children. Without
 * an association only exactly one legacy `<name>--<id>` folder is recognized; anything else is never adopted.
 */
export function resolveProjectFolder(
	childFolderNames: readonly string[],
	owner: ProjectFolderOwner,
	reserved: readonly string[] = [],
	occupied: (name: string) => boolean = () => false,
): ProjectFolderResolution {
	const key = (name: string) => name.toLocaleLowerCase();
	const reservedKeys = new Set(reserved.map(key));
	const associated = owner.planningFolderName;
	if (associated?.startsWith(FOLDER_NEEDS_REPAIR_PREFIX)) return { status: 'invalid',
		message: `${owner.name}'s project folder was moved out of its Planning root (${associated.slice(FOLDER_NEEDS_REPAIR_PREFIX.length)}). Move it back to reconnect it.` };
	if (associated) {
		if (reservedKeys.has(key(associated))) return { status: 'invalid',
			message: `${associated} in the Planning root is also used by another project or Saga folder. Rename one of them in File Explorer.` };
		const present = childFolderNames.includes(associated);
		const legacy = owner.legacyPlanningFolderName;
		if (legacy && childFolderNames.includes(legacy)) return { status: 'invalid', message: present
			? `Both ${legacy} and ${associated} exist for ${owner.name}. Saga never merges project folders; move the contents you want to keep into ${associated} and remove ${legacy}.`
			: `${owner.name}'s project folder ${legacy} is waiting to be renamed to ${associated}. Reload Saga to finish the migration.` };
		if (present) return { status: 'ready', name: associated };
		const other = childFolderNames.find(name => key(name) === key(associated));
		if (other || occupied(associated)) return { status: 'invalid',
			message: `${other ?? associated} occupies ${owner.name}'s project folder name ${associated}. Rename it in File Explorer.` };
		return { status: 'missing', name: associated, associated: true };
	}
	const legacy = childFolderNames.filter(name => isLegacyProjectFolderName(name, owner.id) && !reservedKeys.has(key(name)));
	if (legacy.length > 1) return { status: 'ambiguous', names: [...legacy].sort() };
	if (legacy[0]) return { status: 'ready', name: legacy[0], legacy: true };
	const taken = new Set([...reservedKeys, ...childFolderNames.map(key)]);
	const name = uniqueProjectFolderName(projectFolderBaseName(owner.name), candidate => taken.has(key(candidate)) || occupied(candidate));
	return { status: 'missing', name, associated: false };
}

/** The project's effective Planning root (standalone or Series-owned), if configured. */
export function effectivePlanningRootOf(state: Pick<ProjectSettingsState, 'projects' | 'series'>, projectId: string): string | undefined {
	const project = state.projects.find(record => record.id === projectId);
	return project ? effectivePlanningRoot(project, state.series) : undefined;
}

/** Default names of the Planning-root folders Maps and Lore history own (`mapsFolderName`/`loreHistoryFolderName`). */
const PLANNING_OWNER_FOLDER_DEFAULTS = { mapsFolderName: 'Maps', loreHistoryFolderName: 'Lore history' } as const;

/** Names in the project's effective Planning root that belong to someone else: other members and owner folders. */
export function planningFolderReservedNames(state: ProjectSeriesConfiguration, projectId: string): string[] {
	const project = state.projects.find(record => record.id === projectId);
	const root = project ? effectivePlanningRoot(project, state.series) : undefined;
	if (!project || !root) return [];
	const owner = project.seriesId ? state.series.find(record => record.id === project.seriesId) : project;
	const names: string[] = (['mapsFolderName', 'loreHistoryFolderName'] as const).map(field => owner?.[field] ?? PLANNING_OWNER_FOLDER_DEFAULTS[field]);
	for (const claims of [state.knowledgeClaims, state.relationshipClaims]) if (Array.isArray(claims)) for (const claim of claims as unknown[]) {
		const folder = (claim as { folder?: unknown } | null)?.folder;
		if (typeof folder === 'string' && configuredPathKey(configuredRootParent(folder)).toLowerCase() === configuredPathKey(root).toLowerCase())
			names.push(folder.split('/').pop()!);
	}
	for (const other of state.projects) {
		if (other.id === projectId || effectivePlanningRoot(other, state.series)?.toLocaleLowerCase() !== root.toLocaleLowerCase()) continue;
		names.push(...[other.planningFolderName, other.legacyPlanningFolderName].filter((name): name is string => !!name));
	}
	return names.filter(name => !name.startsWith(FOLDER_NEEDS_REPAIR_PREFIX));
}

/** The project whose Planning folder is `folderPath` (a direct child of its effective Planning root), if any. */
export function projectAtPlanningFolder(state: Pick<ProjectSettingsState, 'projects' | 'series'>, folderPath: string): string | null {
	const path = configuredPathKey(folderPath);
	const parent = configuredRootParent(path).toLocaleLowerCase(), name = path.slice(path.lastIndexOf('/') + 1);
	if (!name) return null;
	const inRoot = state.projects.filter(project => {
		const root = effectivePlanningRoot(project, state.series);
		return !!root && configuredPathKey(root).toLocaleLowerCase() === parent;
	});
	const associated = inRoot.find(project => project.planningFolderName?.toLocaleLowerCase() === name.toLocaleLowerCase());
	if (associated) return associated.id;
	const legacy = inRoot.filter(project => !project.planningFolderName && isLegacyProjectFolderName(name, project.id));
	return legacy.length === 1 ? legacy[0]!.id : null;
}

export function derivedTimelineFolder(projectFolder: string): string {
	return `${configuredPathKey(projectFolder)}/${TIMELINE_FOLDER_NAME}`;
}

export type EffectiveProjectFolderStatus = 'none' | 'unset' | 'missing' | 'invalid' | 'ready';

export interface EffectiveProjectFolder {
	projectId: string | null;
	seriesId: string | null;
	source: 'none' | 'standalone' | 'series';
	/** The effective Planning root (standalone or Series-owned) that holds the project folder. */
	planningRoot?: string | null;
	/** `<Planning root>/<project folder>`; the folder may not exist yet (created lazily). */
	projectFolder?: string | null;
	/** False while the folder name is only proposed: the first creation must claim it (`claimProjectFolder`). */
	associated?: boolean;
	status: EffectiveProjectFolderStatus;
	message?: string;
}

/**
 * The project's managed folder, `<effective Planning root>/<project folder>`, holding `Plotlines/`, `Threads/`,
 * `Timeline/` and `Images/`. Standalone and Series-member projects share this layout, so everything in it
 * travels with the project folder through every Planning-root transition. `childFolderNames` lists the
 * Planning root's direct child folders (never deeper); without it the project folder is assumed not to exist
 * yet. `purpose` names what the caller stores there, for messages.
 */
export function resolveEffectiveProjectFolder(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
	pathKind?: (path: string) => VaultPathKind,
	childFolderNames?: (root: string) => readonly string[],
	purpose = 'Timeline events',
): EffectiveProjectFolder {
	if (!projectId) return { projectId: null, seriesId: null, source: 'none', status: 'none' };
	const project = state.projects.find(record => record.id === projectId);
	if (!project) return { projectId, seriesId: null, source: 'none', status: 'invalid', message: 'That project no longer exists.' };
	const record = project.seriesId ? state.series.find(candidate => candidate.id === project.seriesId) : undefined;
	const source = project.seriesId ? 'series' : 'standalone';
	const seriesId = project.seriesId;
	if (project.seriesId && !record) return { projectId, seriesId, source, status: 'invalid', message: `${project.name} references a Series that no longer exists.` };
	const ownerName = record?.name ?? project.name;
	const root = effectivePlanningRoot(project, state.series) ?? null;
	if (!root) return { projectId, seriesId, source, planningRoot: null, projectFolder: null, status: 'unset', message: `${ownerName} has no Planning root configured.` };
	const base = { projectId, seriesId, source, planningRoot: root } as const;
	const resolution = resolveProjectFolder(childFolderNames ? childFolderNames(root) : [], project,
		planningFolderReservedNames(state, project.id), name => pathKind?.(planningChildPath(root, name)) === 'file');
	if (resolution.status === 'ambiguous') return { ...base, projectFolder: null, status: 'invalid',
		message: `More than one project folder in ${root} belongs to ${project.name} (${resolution.names.join(', ')}). Resolve the duplicate before adding ${purpose}.` };
	if (resolution.status === 'invalid') return { ...base, projectFolder: null, status: 'invalid', message: resolution.message };
	const projectFolder = planningChildPath(root, resolution.name);
	const scoped = { ...base, projectFolder, associated: resolution.status === 'ready' || resolution.associated };
	const issues = validateProjectRoots(state.projects, pathKind, state.series);
	const issue = issues.find(candidate => (candidate.projectId === project.id
		&& (candidate.kind === 'standalonePlanningRoot' || candidate.kind === 'seriesMembership'))
		|| (!!record && candidate.seriesId === record.id && candidate.kind === 'seriesPlanningRoot'));
	if (issue) return { ...scoped, status: 'invalid', message: issue.message };
	if (pathKind && root !== '/' && pathKind(root) !== 'folder') return { ...scoped, status: 'missing', message: `${root} is missing or is not a folder.` };
	if (pathKind && pathKind(projectFolder) === 'file') return { ...scoped, status: 'invalid', message: `${projectFolder} is a file and cannot hold ${purpose}.` };
	return { ...scoped, status: 'ready' };
}

/**
 * The sole Timeline folder for a project: `<effective Planning root>/<project folder>/Timeline`, a sibling of
 * `Plotlines/`, `Threads/` and `Images/` (see `resolveEffectiveProjectFolder`).
 */
export function resolveEffectiveTimelineScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
	pathKind?: (path: string) => VaultPathKind,
	childFolderNames?: (root: string) => readonly string[],
): EffectiveTimelineScope {
	const resolved = resolveEffectiveProjectFolder(state, projectId, pathKind, childFolderNames);
	const folder = resolved.projectFolder ? derivedTimelineFolder(resolved.projectFolder) : null;
	const scope: EffectiveTimelineScope = { ...resolved, folder };
	if (resolved.status === 'ready' && folder && pathKind && pathKind(folder) === 'file')
		return { ...scope, status: 'invalid', message: `${folder} is a file and cannot hold Timeline events.` };
	return scope;
}

/** `<project folder>/Images`: where the project's cover is imported. */
export function derivedProjectImagesFolder(projectFolder: string): string {
	return `${configuredPathKey(projectFolder)}/${PROJECT_IMAGES_FOLDER_NAME}`;
}

/** Image formats a cover may use (the ones Obsidian embeds natively). */
export const PROJECT_COVER_EXTENSIONS: readonly string[] = ['png', 'jpg', 'jpeg', 'gif', 'webp', 'svg', 'bmp', 'avif'];

export function isProjectCoverExtension(extension: string): boolean {
	return PROJECT_COVER_EXTENSIONS.includes(extension.toLocaleLowerCase());
}

export function normalizeCoverImagePath(value: unknown): string | undefined {
	const path = normalizeConfiguredRoot(value);
	return path && path !== '/' ? path : undefined;
}

/** Rewrites a cover path inside a moved folder (or the moved file itself); anything else is returned unchanged. */
export function movedCoverImagePath(coverImage: string | undefined, from: string, to: string): string | undefined {
	const path = normalizeCoverImagePath(coverImage);
	const source = normalizeConfiguredRoot(from);
	const target = normalizeConfiguredRoot(to);
	if (!path || !source || source === '/' || !target || !configuredPathContains(source, path)) return coverImage;
	return normalizeCoverImagePath(`${configuredPathKey(target)}${configuredPathKey(path).slice(configuredPathKey(source).length)}`) ?? coverImage;
}

export function activeEffectiveTimelineScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>,
	pathKind?: (path: string) => VaultPathKind,
	childFolderNames?: (root: string) => readonly string[],
): EffectiveTimelineScope {
	return resolveEffectiveTimelineScope(state, state.activeProjectId, pathKind, childFolderNames);
}

export type EffectivePlanningScopeStatus = 'none' | 'unset' | 'missing' | 'invalid' | 'unregistered' | 'ready';

export interface EffectivePlanningScope {
	projectId: string | null;
	seriesId: string | null;
	source: 'none' | 'standalone' | 'series';
	root: string | null;
	canvas: string | null;
	status: EffectivePlanningScopeStatus;
	message?: string;
}

/** Planning is optional; a configured root without a registered Canvas is a valid setup state. */
export function resolveEffectivePlanningScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series'>,
	projectId: string | null,
	pathKind?: (path: string) => VaultPathKind,
): EffectivePlanningScope {
	if (!projectId) return { projectId: null, seriesId: null, source: 'none', root: null, canvas: null, status: 'none' };
	const project = state.projects.find(record => record.id === projectId);
	if (!project) return { projectId, seriesId: null, source: 'none', root: null, canvas: null, status: 'invalid', message: 'That project no longer exists.' };
	const series = project.seriesId ? state.series.find(record => record.id === project.seriesId) : undefined;
	const source = project.seriesId ? 'series' : 'standalone';
	const canvas = normalizeConfiguredRoot(project.planningCanvas) ?? null;
	if (project.seriesId && !series) return { projectId, seriesId: project.seriesId, source, root: null, canvas,
		status: 'invalid', message: `${project.name} references a Series that no longer exists.` };
	const root = effectivePlanningRoot(project, state.series) ?? null;
	const base: Omit<EffectivePlanningScope, 'status' | 'message'> = { projectId, seriesId: project.seriesId, source, root, canvas };
	if (!root) return { ...base, status: canvas ? 'invalid' : 'unset',
		message: canvas ? `${project.name} has a registered Planning Canvas but no effective Planning root.` : undefined };
	if (pathKind && root !== '/' && pathKind(root) !== 'folder') return { ...base, status: 'missing', message: `${root} is missing or is not a folder.` };
	if (canvas && pathKind && pathKind(canvas) !== 'file') return { ...base, status: 'missing', message: `${canvas} is missing or is not a Canvas file.` };
	const issues = validateProjectRoots(state.projects, pathKind, state.series);
	const issue = issues.find(candidate => (candidate.projectId === project.id && (candidate.kind === 'planningCanvas'
		|| candidate.kind === 'standalonePlanningRoot' || candidate.kind === 'seriesMembership'))
		|| (!!series && candidate.seriesId === series.id && candidate.kind === 'seriesPlanningRoot'));
	if (issue) return { ...base, status: 'invalid', message: issue.message };
	return { ...base, status: canvas ? 'ready' : 'unregistered' };
}

export function activeEffectivePlanningScope(
	state: Pick<ProjectSettingsState, 'projects' | 'series' | 'activeProjectId'>,
	pathKind?: (path: string) => VaultPathKind,
): EffectivePlanningScope {
	return resolveEffectivePlanningScope(state, state.activeProjectId, pathKind);
}

export function addProjectRecord(projects: SagaProject[], record: SagaProject): SagaProject[] {
	if (!validProjectId(record.id) || projects.some(project => project.id === record.id)) throw new Error('Project IDs must be valid and unique.');
	if (!record.name.trim()) throw new Error('Project name cannot be empty.');
	const loreTypes = normalizeLoreTypes(record.loreTypes);
	const next = { ...record, name: record.name.trim(), loreTypes, loreTypeIdentities: migrateTypeIdentities({ ...record, loreTypes }),
		loreTypeProperties: assignLoreTypeProperties(loreTypes, record.loreTypeProperties),
		loreAssociatedProperties: normalizeLoreAssociatedProperties(loreTypes, record.loreAssociatedProperties),
		automaticLoreLinking: record.automaticLoreLinking === true, loreLinkPreferences: record.loreLinkPreferences ?? [],
		timelineCategories: normalizeTimelineCategories(record.timelineCategories) };
	for (const kind of ['manuscriptRoot', 'standaloneLoreRoot', 'standalonePlanningRoot', 'planningCanvas'] as const) {
		const path = normalizeConfiguredRoot(next[kind]);
		if (path) next[kind] = path;
		else delete next[kind];
	}
	delete next.seriesOrder;
	return normalizeSeriesProjectOrders([...projects, next]);
}

export function addSeriesRecord(series: SagaSeries[], record: SagaSeries): SagaSeries[] {
	if (!validProjectId(record.id) || series.some(candidate => candidate.id === record.id)) throw new Error('Series IDs must be valid and unique.');
	if (!record.name.trim()) throw new Error('Series name cannot be empty.');
	const loreRoot = normalizeConfiguredRoot(record.loreRoot);
	const planningRoot = normalizeConfiguredRoot(record.planningRoot);
	const loreTypes = normalizeLoreTypes(record.loreTypes);
	const next = { ...record, name: record.name.trim(), loreTypes, loreTypeIdentities: migrateTypeIdentities({ ...record, loreTypes }),
		loreTypeProperties: assignLoreTypeProperties(loreTypes, record.loreTypeProperties),
		loreAssociatedProperties: normalizeLoreAssociatedProperties(loreTypes, record.loreAssociatedProperties),
		timelineCategories: normalizeTimelineCategories(record.timelineCategories) };
	if (loreRoot) next.loreRoot = loreRoot;
	else delete next.loreRoot;
	if (planningRoot) next.planningRoot = planningRoot;
	else delete next.planningRoot;
	return [...series, next];
}

export function editSeriesRecord(
	series: SagaSeries[],
	seriesId: string,
	patch: Partial<Pick<SagaSeries, 'name' | SeriesFolderKind | 'loreTypes' | 'loreAssociatedProperties' | 'timelineCategories'>>,
): SagaSeries[] {
	const index = series.findIndex(record => record.id === seriesId);
	const current = series[index];
	if (index < 0 || !current) throw new Error('That Series no longer exists.');
	const next: SagaSeries = { ...current, ...patch, name: (patch.name ?? current.name).trim() };
	if (!next.name) throw new Error('Series name cannot be empty.');
	const loreRoot = normalizeConfiguredRoot(next.loreRoot);
	if (loreRoot) next.loreRoot = loreRoot;
	else delete next.loreRoot;
	const planningRoot = normalizeConfiguredRoot(next.planningRoot);
	if (planningRoot) next.planningRoot = planningRoot;
	else delete next.planningRoot;
	next.loreTypes = normalizeLoreTypes(next.loreTypes, []);
	if (patch.loreTypes) next.loreTypeIdentities = changeCatalogTypes(current, next.loreTypes).loreTypeIdentities;
	next.loreTypeProperties = assignLoreTypeProperties(next.loreTypes, next.loreTypeProperties);
	next.loreAssociatedProperties = normalizeLoreAssociatedProperties(next.loreTypes, next.loreAssociatedProperties);
	next.timelineCategories = normalizeTimelineCategories(next.timelineCategories);
	const result = [...series];
	result[index] = next;
	return result;
}

export function removeSeriesRecord(projects: SagaProject[], series: SagaSeries[], seriesId: string): SagaSeries[] {
	if (projects.some(project => project.seriesId === seriesId)) throw new Error('Detach or reassign every member project before removing this Series.');
	return series.filter(record => record.id !== seriesId);
}

export interface ProjectSeriesConfiguration {
	knowledgeClaims?: KnowledgeClaim[];
	relationshipClaims?: RelationshipClaim[];
	projects: SagaProject[];
	series: SagaSeries[];
}

export interface PlanningCanvasMove {
	kind: 'canvas' | 'project-folder' | 'maps-folder';
	projectId: string;
	from: string;
	to: string;
}

export interface PlanningConfigurationTransition extends ProjectSeriesConfiguration {
	knowledgeTransitions?: KnowledgeTransition[];
	relationshipTransitions?: RelationshipTransition[];
	moves: PlanningCanvasMove[];
	mapsTransitions?: MapsTransition[];
	historyTransitions?: HistoryOwnerTransition[];
}

function planningChildPath(root: string, name: string): string {
	return root === '/' ? name : `${configuredPathKey(root)}/${name}`;
}

/** Resolve Canvas and project-folder relocations before committing a Planning-root or Series-ownership change. */
export function planPlanningConfigurationTransition(
	before: ProjectSeriesConfiguration,
	proposed: ProjectSeriesConfiguration,
	pathKind?: (path: string) => VaultPathKind,
	childFolderNames?: (root: string) => readonly string[],
): PlanningConfigurationTransition {
	const knowledgeTransitions = planKnowledgeTransitions(before, proposed, pathKind, childFolderNames);
	if (Array.isArray(before.knowledgeClaims)) proposed = { ...proposed, knowledgeClaims: before.knowledgeClaims.map(c => knowledgeTransitions.find(t => t.before === c)?.after ?? c) };
	const relationshipTransitions = planRelationshipTransitions(before, proposed, pathKind, childFolderNames);
	if (Array.isArray(before.relationshipClaims)) proposed = { ...proposed, relationshipClaims: before.relationshipClaims.map(c => relationshipTransitions.find(t => t.before === c)?.after ?? c) };
	const beforeProjects = new Map(before.projects.map(project => [project.id, project]));
	const moves: PlanningCanvasMove[] = [];
	// Project-folder names this plan already gives out per destination root, so two moved members never collide.
	const claimed = new Map<string, Set<string>>();
	const projects = proposed.projects.map(proposedProject => {
		let project = proposedProject;
		const previous = beforeProjects.get(project.id);
		if (!previous) return project;
		const oldRoot = effectivePlanningRoot(previous, before.series);
		const newRoot = effectivePlanningRoot(project, proposed.series);
		if (oldRoot?.toLocaleLowerCase() === newRoot?.toLocaleLowerCase()) return project;
		if (childFolderNames) {
			const folder = oldRoot ? planProjectFolderMove(before, previous, proposed, oldRoot, newRoot, pathKind, childFolderNames, claimed) : null;
			project = { ...project };
			delete project.planningFolderName; delete project.legacyPlanningFolderName;
			if (folder?.name) project.planningFolderName = folder.name;
			if (folder?.move) {
				moves.push(folder.move);
				// The cover lives in the project folder's Images/ and moves with it.
				const coverImage = movedCoverImagePath(project.coverImage, folder.move.from, folder.move.to);
				if (coverImage !== project.coverImage) project.coverImage = coverImage;
			}
		}
		const from = normalizeConfiguredRoot(previous.planningCanvas);
		const registered = normalizeConfiguredRoot(project.planningCanvas);
		if (!from || !registered) return project;
		if (registered !== from) throw new Error('Change the Planning root and Canvas registration in separate steps.');
		if (!newRoot) throw new Error(`Choose a Planning root before moving ${project.name}'s registered Canvas.`);
		if (pathKind && newRoot !== '/' && pathKind(newRoot) !== 'folder') {
			throw new Error(`${newRoot} is missing or is not a folder.`);
		}
		if (pathKind && pathKind(from) !== 'file') throw new Error(`${from} is missing or is not a Canvas file.`);
		const name = configuredPathKey(from).split('/').pop();
		if (!name) throw new Error(`${from} is not a valid Canvas path.`);
		const to = planningChildPath(newRoot, name);
		if (configuredPathKey(to).toLocaleLowerCase() === configuredPathKey(from).toLocaleLowerCase()) return project;
		if (pathKind && pathKind(to) !== 'missing') throw new Error(`${to} already exists. Choose another Planning root or rename the Canvas first.`);
		moves.push({ kind: 'canvas', projectId: project.id, from, to });
		return { ...project, planningCanvas: to };
	});
	const mapsTransitions = planMapsTransitions(before, proposed, pathKind, childFolderNames);
	for (const transition of mapsTransitions) if (transition.from !== transition.to) moves.push({ kind: 'maps-folder', projectId: transition.fromOwner.id, from: transition.from, to: transition.to });
	const historyTransitions = planHistoryTransitions(before, proposed, pathKind, childFolderNames);
	const planned = { projects, series: proposed.series, moves, mapsTransitions, historyTransitions, ...(knowledgeTransitions.length ? { knowledgeTransitions, knowledgeClaims: proposed.knowledgeClaims } : {}),
		...(relationshipTransitions.length ? { relationshipTransitions, relationshipClaims: proposed.relationshipClaims } : {}) };
	const destinationKeys = moves.map(move => configuredPathKey(move.to).toLocaleLowerCase());
	destinationKeys.push(...knowledgeTransitions.map(t => t.after.folder.toLowerCase()), ...relationshipTransitions.map(t => t.after.folder.toLowerCase()), ...historyTransitions.map(t => t.to.toLowerCase()));
	if (new Set(destinationKeys).size !== destinationKeys.length) throw new Error('Multiple Planning files or project folders would move to the same path.');
	const kindAfterMoves = pathKind && ((path: string): VaultPathKind => {
		const moved = moves.find(move => configuredPathKey(move.to).toLocaleLowerCase() === configuredPathKey(path).toLocaleLowerCase());
		return moved ? moved.kind === 'canvas' ? 'file' : 'folder' : pathKind(path);
	});
	const issue = validateProjectRoots(projects, kindAfterMoves || undefined, proposed.series)[0];
	if (issue) throw new Error(issue.message);
	return planned;
}

/**
 * The association decides what moves; nothing is merged or adopted. The folder keeps its name unless the new root
 * already uses it (a child of any kind, another member's association, an owner folder, or another move of this
 * plan), in which case it gets the next free `Name (n)`. A legacy `<name>--<id>` folder is migrated by the move.
 * Without an existing folder no move is planned and the association is dropped: it only names a folder in its root.
 */
function planProjectFolderMove(
	before: ProjectSeriesConfiguration,
	previous: SagaProject,
	proposed: ProjectSeriesConfiguration,
	oldRoot: string,
	newRoot: string | undefined,
	pathKind: ((path: string) => VaultPathKind) | undefined,
	childFolderNames: (root: string) => readonly string[],
	claimed: Map<string, Set<string>>,
): { move: PlanningCanvasMove; name: string } | null {
	const resolution = resolveProjectFolder(childFolderNames(oldRoot), previous, planningFolderReservedNames(before, previous.id),
		name => pathKind?.(planningChildPath(oldRoot, name)) === 'file');
	if (resolution.status === 'ambiguous')
		throw new Error(`${previous.name} has more than one project folder in ${oldRoot} (${resolution.names.join(', ')}). Resolve the duplicate before changing its Planning root.`);
	if (resolution.status === 'invalid') throw new Error(`${resolution.message} Then change the Planning root.`);
	if (resolution.status === 'missing') return null;
	const from = planningChildPath(oldRoot, resolution.name);
	if (!newRoot) throw new Error(`Choose a Planning root before moving ${previous.name}'s project folder.`);
	if (pathKind && newRoot !== '/' && pathKind(newRoot) !== 'folder') throw new Error(`${newRoot} is missing or is not a folder.`);
	if (configuredPathContains(from, newRoot)) throw new Error(`${newRoot} is inside ${previous.name}'s project folder (${from}).`);
	const children = childFolderNames(newRoot);
	const legacy = children.find(candidate => isLegacyProjectFolderName(candidate, previous.id));
	if (legacy) throw new Error(`${newRoot} already contains a project folder for ${previous.name} (${legacy}). Saga never merges project folders.`);
	const rootKey = configuredPathKey(newRoot).toLocaleLowerCase();
	const planned = claimed.get(rootKey) ?? new Set<string>();
	claimed.set(rootKey, planned);
	const taken = new Set([...children, ...planningFolderReservedNames(proposed, previous.id)].map(name => name.toLocaleLowerCase()));
	const base = resolution.legacy ? legacyProjectFolderPrefix(resolution.name, previous.id) ?? projectFolderBaseName(previous.name) : resolution.name;
	const name = uniqueProjectFolderName(base, candidate => taken.has(candidate.toLocaleLowerCase()) || planned.has(candidate.toLocaleLowerCase())
		|| (!!pathKind && pathKind(planningChildPath(newRoot, candidate)) !== 'missing'));
	planned.add(name.toLocaleLowerCase());
	return { move: { kind: 'project-folder', projectId: previous.id, from, to: planningChildPath(newRoot, name) }, name };
}

function projectById(projects: SagaProject[], projectId: string): SagaProject {
	const project = projects.find(record => record.id === projectId);
	if (!project) throw new Error('That project no longer exists.');
	return project;
}

function seriesById(series: SagaSeries[], seriesId: string): SagaSeries {
	const record = series.find(candidate => candidate.id === seriesId);
	if (!record) throw new Error('That Series no longer exists.');
	return record;
}

export function createSeriesFromStandaloneProject(
	projects: SagaProject[],
	series: SagaSeries[],
	projectId: string,
	record: SagaSeries,
): ProjectSeriesConfiguration {
	const project = projectById(projects, projectId);
	if (project.seriesId) throw new Error('Only a standalone project can create a new Series from its lore root.');
	const loreRoot = normalizeConfiguredRoot(project.standaloneLoreRoot);
	if (!loreRoot) throw new Error('Configure a standalone lore root before creating a Series from this project.');
	const nextSeries = addSeriesRecord(series, { ...record, loreRoot,
		loreTypes: normalizeLoreTypes(project.loreTypes), loreTypeIdentities: migrateTypeIdentities({ ...project, loreTypes: normalizeLoreTypes(project.loreTypes) }), loreTypeProperties: { ...project.loreTypeProperties },
		mapsFolderName: project.mapsFolderName, loreHistoryFolderName: project.loreHistoryFolderName, loreAssociatedProperties: project.loreAssociatedProperties, timelineCategories: project.timelineCategories,
		// The catalog's identities and the Knowledge ledger move to the new Series, so its learner types follow them.
		...verbatimFields(project, ['knowledgeLearnerTypes']) });
	const nextProjects = projects.map(candidate => {
		if (candidate.id !== projectId) return candidate;
		const next = { ...candidate, seriesId: record.id };
		delete next.standaloneLoreRoot;
		delete next.seriesOrder;
		delete next.useSeriesCalendar;
		return next;
	});
	return { projects: normalizeSeriesProjectOrders(nextProjects), series: nextSeries };
}

export function joinProjectToSeries(
	projects: SagaProject[],
	series: SagaSeries[],
	projectId: string,
	seriesId: string,
): ProjectSeriesConfiguration {
	const normalized = normalizeSeriesProjectOrders(projects);
	projectById(normalized, projectId);
	seriesById(series, seriesId);
	const current = projectById(normalized, projectId);
	if (current.seriesId === seriesId) return { projects: normalized, series };
	const nextProjects = normalized.map(candidate => {
		if (candidate.id !== projectId) return candidate;
		const next = { ...candidate, seriesId };
		delete next.standaloneLoreRoot;
		delete next.seriesOrder;
		// An opt-in to the old Series never becomes an opt-in to another one.
		delete next.useSeriesCalendar;
		return next;
	});
	return { projects: normalizeSeriesProjectOrders(nextProjects), series };
}

export function leaveSeriesForStandalone(
	projects: SagaProject[],
	series: SagaSeries[],
	projectId: string,
	standaloneLoreRoot: string,
): ProjectSeriesConfiguration {
	const normalized = normalizeSeriesProjectOrders(projects);
	const project = projectById(normalized, projectId);
	if (!project.seriesId) throw new Error('That project is already standalone.');
	const root = normalizeConfiguredRoot(standaloneLoreRoot);
	if (!root) throw new Error('Choose a standalone lore root before leaving the Series.');
	return {
		projects: normalizeSeriesProjectOrders(normalized.map(candidate => {
			if (candidate.id !== projectId) return candidate;
			const next = { ...candidate, seriesId: null, standaloneLoreRoot: root };
			delete next.seriesOrder;
			delete next.useSeriesCalendar;
			return next;
		})),
		series,
	};
}

export function editProjectRecord(
	projects: SagaProject[],
	projectId: string,
	patch: Partial<Pick<SagaProject, 'name' | ProjectRootKind | 'planningCanvas' | 'loreTypes' | 'loreAssociatedProperties' | 'automaticLoreLinking' | 'loreLinkPreferences' | 'storyStructure' | 'adoptedStoryStructures' | 'timelineCategories' | 'coverImage' | 'bookDetails'>>,
): SagaProject[] {
	const index = projects.findIndex(project => project.id === projectId);
	const current = projects[index];
	if (index < 0 || !current) throw new Error('That project no longer exists.');
	const next: SagaProject = { ...current, ...patch, name: (patch.name ?? current.name).trim() };
	if (!next.name) throw new Error('Project name cannot be empty.');
	for (const kind of ['manuscriptRoot', 'standaloneLoreRoot', 'standalonePlanningRoot', 'planningCanvas'] as const) {
		const root = normalizeConfiguredRoot(next[kind]);
		if (root) next[kind] = root;
		else delete next[kind];
	}
	// Snapshot/Trash associations name folders in the manuscript parent's shared folders; another parent starts fresh.
	if (configuredRootParent(next.manuscriptRoot ?? '').toLocaleLowerCase() !== configuredRootParent(current.manuscriptRoot ?? '').toLocaleLowerCase()
		|| !next.manuscriptRoot) { delete next.snapshotFolderName; delete next.trashFolderName; }
	next.loreTypes = normalizeLoreTypes(next.loreTypes, []);
	if (patch.loreTypes) next.loreTypeIdentities = changeCatalogTypes(current, next.loreTypes).loreTypeIdentities;
	next.loreTypeProperties = assignLoreTypeProperties(next.loreTypes, next.loreTypeProperties);
	next.loreAssociatedProperties = normalizeLoreAssociatedProperties(next.loreTypes, next.loreAssociatedProperties);
	next.timelineCategories = normalizeTimelineCategories(next.timelineCategories);
	if (patch.adoptedStoryStructures) next.adoptedStoryStructures = readLibrary(patch.adoptedStoryStructures);
	if (!isStoryStructureId(next.storyStructure) && !next.adoptedStoryStructures?.some(s => s.id === next.storyStructure)) delete next.storyStructure;
	const coverImage = normalizeCoverImagePath(next.coverImage);
	if (coverImage) next.coverImage = coverImage;
	else delete next.coverImage;
	const bookDetails = normalizeBookDetails(next.bookDetails);
	if (bookDetails) next.bookDetails = bookDetails;
	else delete next.bookDetails;
	const result = [...projects];
	result[index] = next;
	return result;
}

export function removeProjectRecord(
	state: Pick<ProjectSettingsState, 'projects' | 'activeProjectId'>,
	projectId: string,
): Pick<ProjectSettingsState, 'projects' | 'activeProjectId'> {
	const projects = state.projects.filter(project => project.id !== projectId);
	return { projects: normalizeSeriesProjectOrders(projects), activeProjectId: state.activeProjectId === projectId ? null : state.activeProjectId };
}

export function selectActiveProject(projects: SagaProject[], projectId: string | null): string | null {
	if (projectId && !projects.some(project => project.id === projectId)) throw new Error('That project no longer exists.');
	return projectId;
}

export function activeManuscriptRoot(
	state: Pick<ProjectSettingsState, 'projects' | 'activeProjectId'> & Partial<Pick<ProjectSettingsState, 'series'>>,
	folderExists: (path: string) => boolean,
): string | null {
	const project = activeProject(state);
	const root = normalizeConfiguredRoot(project?.manuscriptRoot);
	if (!project || !root || !folderExists(root)) return null;
	if (validateProjectRoots(state.projects, undefined, state.series ?? []).some(issue => issue.projectId === project.id && issue.kind === 'manuscriptRoot')) return null;
	return root;
}

export function snapshotScopeForActiveProject(
	state: Pick<ProjectSettingsState, 'projects' | 'activeProjectId' | 'legacyProjectId'>,
	folderExists: (path: string) => boolean,
	childNames?: (parent: string) => readonly string[],
): SnapshotScope | null {
	const project = activeProject(state);
	const manuscriptRoot = activeManuscriptRoot(state, folderExists);
	if (!project || !manuscriptRoot) return null;
	const folder = resolveProjectOperationalFolder(state.projects, project.id, 'Snapshots', childNames);
	return {
		manuscriptRoot,
		projectId: project.id,
		projectName: project.name,
		folderName: folder?.status === 'ready' ? folder.name : projectFolderBaseName(project.name),
		ownedFolderNames: [...folder?.status === 'ready' && folder.associated ? [folder.name] : [], ...operationalFolderReservedNames(state.projects, project.id, 'Snapshots')],
		projectIds: state.projects.map(item => item.id),
		includeLegacyRootSnapshots: state.legacyProjectId === project.id,
		...(folder?.status === 'invalid' ? { issue: folder.message } : {}),
	};
}

export interface VaultRename {
	oldPath: string;
	newPath: string;
}

function migratePlanningPath(value: string | undefined, renames: VaultRename[]): string | undefined {
	const initial = normalizeConfiguredRoot(value);
	if (!initial || initial === '/') return initial;
	let path: string = initial;
	for (const rename of renames) {
		const oldPath = normalizeConfiguredRoot(rename.oldPath);
		const newPath = normalizeConfiguredRoot(rename.newPath);
		if (!oldPath || oldPath === '/' || !newPath || !configuredPathContains(oldPath, path)) continue;
		path = normalizeConfiguredRoot(`${configuredPathKey(newPath)}${configuredPathKey(path).slice(configuredPathKey(oldPath).length)}` || '/') ?? '/';
	}
	return path;
}

function migratedMapsName(root: string | undefined, name: string | undefined, renames: VaultRename[], defaultName = 'Maps'): string | undefined {
	if (!root) return name;
	const needsRepair = name?.startsWith('needs-repair:');
	const path = needsRepair ? name!.slice('needs-repair:'.length) : `${configuredPathKey(root) ? `${configuredPathKey(root)}/` : ''}${name ?? defaultName}`;
	const moved = migratePlanningPath(path, renames), parent = migratePlanningPath(root, renames);
	if (moved === path && !needsRepair) return name;
	const prefix = configuredPathKey(parent ?? '') ? `${configuredPathKey(parent!)}/` : '';
	return moved?.startsWith(prefix) ? moved.slice(prefix.length) : `needs-repair:${moved ?? path}`;
}

/**
 * A direct-child folder association through native renames: renamed in place (or with its parent) it keeps
 * pointing at the folder; moved anywhere else it becomes `needs-repair:<path>`, and moving it back reconnects it.
 */
function migratedChildFolderName(parent: string | undefined, name: string | undefined, renames: VaultRename[]): string | undefined {
	if (!parent || !name) return name;
	const repair = name.startsWith(FOLDER_NEEDS_REPAIR_PREFIX);
	const path = repair ? name.slice(FOLDER_NEEDS_REPAIR_PREFIX.length) : planningChildPath(parent, name);
	const moved = configuredPathKey(migratePlanningPath(path, renames) ?? path);
	if (moved === configuredPathKey(path) && !repair) return name;
	const movedParent = configuredPathKey(migratePlanningPath(parent, renames) ?? parent);
	return configuredRootParent(moved).toLocaleLowerCase() === movedParent.toLocaleLowerCase()
		? moved.slice(moved.lastIndexOf('/') + 1) : `${FOLDER_NEEDS_REPAIR_PREFIX}${moved}`;
}

/** Native vault renames move actual files; keep configured Planning/Lore roots and their Maps locator in sync. */
export function migrateConfiguredPlanningPaths(
	projects: SagaProject[],
	series: SagaSeries[],
	renames: VaultRename[],
): ProjectSeriesConfiguration {
	let projectsChanged = false;
	let seriesChanged = false;
	const nextProjects = projects.map(project => {
		const standalonePlanningRoot = migratePlanningPath(project.standalonePlanningRoot, renames);
		const standaloneLoreRoot = migratePlanningPath(project.standaloneLoreRoot, renames);
		const planningCanvas = migratePlanningPath(project.planningCanvas, renames);
		const mapsFolderName = migratedMapsName(project.standalonePlanningRoot, project.mapsFolderName, renames);
		const loreHistoryFolderName = migratedMapsName(project.standalonePlanningRoot, project.loreHistoryFolderName, renames, 'Lore history');
		// The project folder association follows File Explorer renames inside its effective Planning root.
		const planningFolderName = migratedChildFolderName(effectivePlanningRoot(project, series), project.planningFolderName, renames);
		const coverImage = renames.reduce((path, rename) => movedCoverImagePath(path, rename.oldPath, rename.newPath), project.coverImage);
		// Front and back matter notes follow renames of the notes and their folders.
		const bookDetails = renames.reduce((details, rename) => renamedBookDetails(details, rename.oldPath, rename.newPath), project.bookDetails);
		if (standalonePlanningRoot === project.standalonePlanningRoot && planningCanvas === project.planningCanvas
			&& standaloneLoreRoot === project.standaloneLoreRoot && coverImage === project.coverImage && mapsFolderName === project.mapsFolderName && loreHistoryFolderName === project.loreHistoryFolderName
			&& planningFolderName === project.planningFolderName && bookDetails === project.bookDetails) return project;
		projectsChanged = true;
		const next = { ...project, standalonePlanningRoot, standaloneLoreRoot, planningCanvas, coverImage, bookDetails, ...(mapsFolderName ? { mapsFolderName } : {}), ...(loreHistoryFolderName ? { loreHistoryFolderName } : {}), ...(planningFolderName ? { planningFolderName } : {}) };
		if (!standalonePlanningRoot) delete next.standalonePlanningRoot;
		if (!planningCanvas) delete next.planningCanvas;
		if (!coverImage) delete next.coverImage;
		if (!bookDetails) delete next.bookDetails;
		return next;
	});
	const nextSeries = series.map(record => {
		const planningRoot = migratePlanningPath(record.planningRoot, renames);
		const loreRoot = migratePlanningPath(record.loreRoot, renames);
		const mapsFolderName = migratedMapsName(record.planningRoot, record.mapsFolderName, renames);
		const loreHistoryFolderName = migratedMapsName(record.planningRoot, record.loreHistoryFolderName, renames, 'Lore history');
		if (planningRoot === record.planningRoot && loreRoot === record.loreRoot && mapsFolderName === record.mapsFolderName && loreHistoryFolderName === record.loreHistoryFolderName) return record;
		seriesChanged = true;
		const next = { ...record, planningRoot, loreRoot, ...(mapsFolderName ? { mapsFolderName } : {}), ...(loreHistoryFolderName ? { loreHistoryFolderName } : {}) };
		if (!planningRoot) delete next.planningRoot;
		return next;
	});
	return { projects: projectsChanged ? nextProjects : projects, series: seriesChanged ? nextSeries : series };
}

export function migrateConfiguredManuscriptRoots(projects: SagaProject[], renames: VaultRename[]): SagaProject[] {
	let changed = false;
	const next = projects.map(project => {
		const initial = normalizeConfiguredRoot(project.manuscriptRoot);
		if (!initial) return project;
		let root = initial;
		if (root !== '/') for (const rename of renames) {
			const oldPath = normalizeConfiguredRoot(rename.oldPath);
			const newPath = normalizeConfiguredRoot(rename.newPath);
			if (!oldPath || !newPath || !configuredPathContains(oldPath, root)) continue;
			root = `${configuredPathKey(newPath)}${configuredPathKey(root).slice(configuredPathKey(oldPath).length)}` || '/';
		}
		// Snapshot/Trash associations follow their own renames; a manuscript moved to another parent starts fresh.
		const folders: Partial<Pick<SagaProject, 'snapshotFolderName' | 'trashFolderName'>> = {};
		for (const kind of ['Snapshots', 'Trash'] as const) {
			const field = OPERATIONAL_FOLDER_FIELD[kind], parent = operationalParentPath(initial, kind);
			const name = migratedChildFolderName(parent, project[field], renames);
			const sameParent = configuredPathKey(migratePlanningPath(parent, renames) ?? parent).toLocaleLowerCase()
				=== configuredPathKey(operationalParentPath(root, kind)).toLocaleLowerCase();
			if (name && sameParent) folders[field] = name;
		}
		if (root === project.manuscriptRoot && folders.snapshotFolderName === project.snapshotFolderName
			&& folders.trashFolderName === project.trashFolderName) return project;
		changed = true;
		const migrated: SagaProject = { ...project, manuscriptRoot: root, ...folders };
		for (const field of ['snapshotFolderName', 'trashFolderName'] as const) if (!folders[field]) delete migrated[field];
		return migrated;
	});
	return changed ? next : projects;
}

/** Preflight an in-vault rename that would move one or more configured manuscript roots. */
export function configuredManuscriptRenameIssue(
	projects: SagaProject[],
	series: SagaSeries[],
	oldPath: string,
	newPath: string,
): RootValidationIssue | null {
	const migrated = migrateConfiguredManuscriptRoots(projects, [{ oldPath, newPath }]);
	if (migrated === projects) return null;
	return validateProjectRoots(migrated, undefined, series)[0] ?? null;
}

export function hasOtherManuscriptLeaf<T>(leaves: T[], closingLeaf: T): boolean {
	return leaves.some(leaf => leaf !== closingLeaf);
}

export interface ProjectSwitchHooks {
	flush: (root: string) => Promise<void>;
	cancelBinderDrag: () => void;
	clearWorkingSet: () => void;
	clearTransientSelections: () => void;
	setTarget: (root: string) => void;
	refreshConsumers: () => void;
}

/** Orders the save/release boundary and only clears the old project after persistence succeeds. */
export async function transitionActiveProjectWorkingSet(
	currentRoot: string | null,
	commitConfiguration: () => Promise<void>,
	resolveNextRoot: () => string | null,
	hooks: ProjectSwitchHooks,
): Promise<void> {
	hooks.cancelBinderDrag();
	if (currentRoot) await hooks.flush(currentRoot);
	await commitConfiguration();
	hooks.clearWorkingSet();
	hooks.clearTransientSelections();
	hooks.setTarget(resolveNextRoot() ?? '');
	hooks.refreshConsumers();
}
