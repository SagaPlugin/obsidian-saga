/**
 * Manifest v1 of a protected snapshot package (`.saga/snapshots/<project id>/<capture uuid>/manifest.json`).
 * Pure: parsing never repairs, guesses or adopts; anything contradictory is reported as an issue.
 */

export const SNAPSHOT_MANIFEST_FORMAT = 'saga-snapshot';
export const SNAPSHOT_MANIFEST_VERSION = 1;

/** `scene`: one Markdown note; `file`: one other file (packages from before `file` may say `scene` for any file). */
export type SnapshotPackageScope = 'scene' | 'file' | 'folder' | 'manuscript';
export type SnapshotEntryKind = 'file' | 'folder';
export type SnapshotSceneIdRecord =
	| { kind: 'valid'; id: string }
	| { kind: 'missing' }
	| { kind: 'malformed'; message: string };

/** One copied entry, relative to the payload root (`''` is the payload itself). */
export interface SnapshotInventoryEntry {
	path: string;
	kind: SnapshotEntryKind;
	/** Files only: exact byte length and lower-case SHA-256 hex digest. */
	size?: number;
	sha256?: string;
}

/** A captured Markdown note in captured (Binder) order, relative to the payload root. */
export interface SnapshotSceneRecord {
	path: string;
	id: SnapshotSceneIdRecord;
}

export interface SnapshotManifestV1 {
	format: typeof SNAPSHOT_MANIFEST_FORMAT;
	version: typeof SNAPSHOT_MANIFEST_VERSION;
	captureId: string;
	projectId: string;
	/** ISO instant and the local calendar date of the capture. */
	capturedAt: string;
	localDate: string;
	label: string;
	description?: string;
	scope: SnapshotPackageScope;
	/** The manuscript root at capture, for display only; ownership comes from `projectId`. */
	manuscriptRoot: string;
	/** The captured item relative to that root (`''` is the root itself). */
	origin: string;
	payload: { name: string; kind: SnapshotEntryKind };
	/** Ordered: payload root first, then Binder numeric-aware full-path order. */
	entries: SnapshotInventoryEntry[];
	scenes: SnapshotSceneRecord[];
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const SCENE_ID = /^scene-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const PROJECT_ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/u;
const DIGEST = /^[0-9a-f]{64}$/u;
const LOCAL_DATE = /^\d{4}-\d{2}-\d{2}$/u;

export function isCaptureId(value: unknown): value is string { return typeof value === 'string' && UUID.test(value); }
export function isStoreProjectId(value: unknown): value is string { return typeof value === 'string' && PROJECT_ID.test(value); }

/** One path segment as Saga writes it: no separators, traversal, drive marks, control characters or trailing dot/space. */
export function isSafeSegment(name: string): boolean {
	if (!name || name === '.' || name === '..' || name.length > 255) return false;
	if (/[\\/:*?"<>|]/u.test(name)) return false;
	if (Array.from(name).some(character => character.charCodeAt(0) < 32)) return false;
	return !/[. ]$/u.test(name);
}

/** Relative path of safe segments joined by `/`; `''` allowed only where the caller allows the root. */
export function isSafeRelativePath(path: string, allowRoot = false): boolean {
	if (path === '') return allowRoot;
	return path.split('/').every(isSafeSegment);
}

/** Case- and normalization-insensitive key, so case collisions on Windows/macOS are detected. */
export function collisionKey(path: string): string { return path.normalize('NFC').toLocaleLowerCase(); }

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);

export type ManifestParse = { manifest: SnapshotManifestV1 } | { issue: string };

/**
 * Parses and checks a committed manifest against the package's location. `expected` is what the store path says:
 * the owner's project ID and the package's capture UUID; both must agree with the manifest.
 */
export function parseSnapshotManifest(text: string, expected: { projectId: string; captureId: string }): ManifestParse {
	let value: unknown;
	try { value = JSON.parse(text) as unknown; } catch { return { issue: 'The manifest is not valid JSON.' }; }
	if (!isRecord(value)) return { issue: 'The manifest is not an object.' };
	if (value.format !== SNAPSHOT_MANIFEST_FORMAT) return { issue: 'The manifest is not a Saga snapshot manifest.' };
	if (value.version !== SNAPSHOT_MANIFEST_VERSION) return { issue: `Unsupported snapshot manifest version ${String(value.version)}.` };
	const issue = manifestIssue(value as unknown as SnapshotManifestV1);
	if (issue) return { issue };
	const manifest = value as unknown as SnapshotManifestV1;
	if (manifest.projectId !== expected.projectId) return { issue: 'The manifest belongs to another project.' };
	if (manifest.captureId !== expected.captureId) return { issue: 'The manifest capture ID does not match its folder.' };
	return { manifest };
}

/** Structural validity of a manifest, independent of its location. Returns the first issue, or null. */
export function manifestIssue(manifest: SnapshotManifestV1): string | null {
	const m = manifest as unknown as Record<string, unknown>;
	if (!isCaptureId(m.captureId)) return 'The capture ID is invalid.';
	if (!isStoreProjectId(m.projectId)) return 'The project ID is invalid.';
	if (typeof m.capturedAt !== 'string' || Number.isNaN(Date.parse(m.capturedAt))) return 'The capture time is invalid.';
	if (typeof m.localDate !== 'string' || !LOCAL_DATE.test(m.localDate)) return 'The capture date is invalid.';
	if (typeof m.label !== 'string') return 'The label is invalid.';
	if (m.description !== undefined && typeof m.description !== 'string') return 'The description is invalid.';
	if (m.scope !== 'scene' && m.scope !== 'file' && m.scope !== 'folder' && m.scope !== 'manuscript') return 'The scope is invalid.';
	if (typeof m.manuscriptRoot !== 'string') return 'The manuscript root is invalid.';
	if (typeof m.origin !== 'string' || !isSafeRelativePath(m.origin, true)) return 'The origin is invalid.';
	if (!isRecord(m.payload) || typeof m.payload.name !== 'string' || !isSafeSegment(m.payload.name)
		|| (m.payload.kind !== 'file' && m.payload.kind !== 'folder')) return 'The payload is invalid.';
	const payloadKind = m.payload.kind, payloadName = m.payload.name;
	if ((m.scope === 'scene' || m.scope === 'file') !== (payloadKind === 'file')) return 'The scope does not match the payload kind.';
	if (m.scope === 'file' && /\.md$/iu.test(payloadName)) return 'A Markdown note is captured as a scene, not a file.';
	if (m.scope === 'manuscript' && m.origin !== '') return 'A whole-manuscript snapshot must originate at the root.';
	if (m.scope !== 'manuscript' && m.origin === '') return 'Only a whole-manuscript snapshot originates at the root.';
	if (!Array.isArray(m.entries) || !m.entries.length) return 'The inventory is empty.';
	const kinds = new Map<string, SnapshotEntryKind>(), keys = new Set<string>();
	for (const [index, raw] of (m.entries as unknown[]).entries()) {
		if (!isRecord(raw) || typeof raw.path !== 'string' || (raw.kind !== 'file' && raw.kind !== 'folder')) return 'An inventory entry is invalid.';
		if (index === 0 ? raw.path !== '' : !isSafeRelativePath(raw.path)) return `Inventory path ${raw.path} is invalid.`;
		const key = collisionKey(raw.path);
		if (keys.has(key)) return `Inventory path ${raw.path} is duplicated.`;
		keys.add(key);
		if (index === 0 && raw.kind !== payloadKind) return 'The inventory root does not match the payload kind.';
		if (index > 0) {
			const parent = raw.path.includes('/') ? raw.path.slice(0, raw.path.lastIndexOf('/')) : '';
			if (kinds.get(parent) !== 'folder') return `Inventory path ${raw.path} has no folder parent.`;
		}
		if (raw.kind === 'file') {
			if (!Number.isSafeInteger(raw.size) || (raw.size as number) < 0 || typeof raw.sha256 !== 'string' || !DIGEST.test(raw.sha256))
				return `Inventory file ${raw.path} has no valid size and digest.`;
		} else if (raw.size !== undefined || raw.sha256 !== undefined) return `Inventory folder ${raw.path} has file data.`;
		kinds.set(raw.path, raw.kind);
	}
	if (!Array.isArray(m.scenes)) return 'The scene list is invalid.';
	const scenePaths = new Set<string>();
	for (const raw of m.scenes as unknown[]) {
		if (!isRecord(raw) || typeof raw.path !== 'string' || kinds.get(raw.path) !== 'file' || !/\.md$/iu.test(raw.path || payloadName))
			return 'A scene record does not name a captured Markdown file.';
		if (scenePaths.has(raw.path)) return `Scene ${raw.path} is listed twice.`;
		scenePaths.add(raw.path);
		const id = raw.id;
		if (!isRecord(id)) return `Scene ${raw.path} has no ID inspection.`;
		if (id.kind === 'valid' ? typeof id.id !== 'string' || !SCENE_ID.test(id.id)
			: id.kind === 'malformed' ? typeof id.message !== 'string' : id.kind !== 'missing') return `Scene ${raw.path} has an invalid ID record.`;
	}
	const markdown = [...kinds].filter(([path, kind]) => kind === 'file' && /\.md$/iu.test(path || payloadName)).length;
	if (markdown !== scenePaths.size) return 'The scene list does not cover every captured Markdown file.';
	return null;
}

/** Scene IDs occurring more than once in one capture: a conflict even when each scalar is valid. */
export function duplicateSceneIds(scenes: readonly SnapshotSceneRecord[]): Set<string> {
	const seen = new Set<string>(), duplicates = new Set<string>();
	for (const scene of scenes) {
		if (scene.id.kind !== 'valid') continue;
		if (seen.has(scene.id.id)) duplicates.add(scene.id.id); else seen.add(scene.id.id);
	}
	return duplicates;
}

/** Root-relative path of a payload entry: the origin plus the entry path (a file payload's root is the origin). */
export function rootRelativePath(manifest: Pick<SnapshotManifestV1, 'origin'>, entryPath: string): string {
	if (!entryPath) return manifest.origin;
	return manifest.origin ? `${manifest.origin}/${entryPath}` : entryPath;
}

export function serializeSnapshotManifest(manifest: SnapshotManifestV1): string {
	return JSON.stringify(manifest, null, '\t') + '\n';
}
