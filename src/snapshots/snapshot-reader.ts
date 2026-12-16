import { TFile } from 'obsidian';
import type { App } from 'obsidian';
import { inspectSceneId } from '../planning/scenes/planning-scene-identity';
import { splitFrontmatter } from '../shared/markdown-visible-text';
import { rootRelativePath } from './snapshot-manifest';
import { sha256Hex, type SnapshotPackage, type SnapshotStore } from './snapshot-store';

/**
 * Historical scene text for comparison (docs/architecture.md › Comparison foundation). Bytes are decoded strictly (never repaired); the original
 * UTF-16 offsets and line endings are kept, and YAML is split from the body with Saga's shared boundary. Reading
 * performs no live or archive writes. An unavailable body is distinct from a verified empty body.
 */
export type HistoricalText =
	| { status: 'unavailable'; reason: string }
	| {
		/** `verified`: package bytes match the capture. `changed`: copy-only drift. `stored`: a legacy copy as stored. */
		status: 'verified' | 'changed' | 'stored';
		raw: string;
		frontmatter: string;
		body: string;
		/** UTF-16 offset of the body in `raw`. */
		bodyOffset: number;
		/** An unclosed frontmatter boundary: the body is readable but never a write source. */
		readOnly: boolean;
		/** Root-relative path at capture, for display. */
		relative: string;
	};

const decode = (bytes: ArrayBuffer): string | null => {
	try { return new TextDecoder('utf-8', { fatal: true }).decode(bytes); } catch { return null; }
};

function split(raw: string) {
	const { frontmatter, body } = splitFrontmatter(raw);
	const readOnly = !frontmatter && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(raw);
	return { frontmatter, body, bodyOffset: frontmatter.length, readOnly };
}

/**
 * Reads one captured scene from a validated package. A digest mismatch is `changed` (readable, copy-only); a
 * scene ID that no longer matches its manifest record with intact bytes contradicts the inventory: unavailable.
 */
export async function readPackageScene(store: SnapshotStore, pkg: SnapshotPackage, relative: string): Promise<HistoricalText> {
	const manifest = pkg.manifest;
	if (pkg.status === 'unavailable' || !manifest) return { status: 'unavailable', reason: pkg.issue ?? 'The snapshot is unavailable.' };
	const record = manifest.scenes.find(scene => scene.path === relative);
	if (!record) return { status: 'unavailable', reason: 'The snapshot did not capture this scene.' };
	let read: { bytes: ArrayBuffer; changed: boolean };
	try { read = await store.readEntry(pkg, relative); }
	catch { return { status: 'unavailable', reason: 'The captured scene cannot be read.' }; }
	const raw = decode(read.bytes);
	if (raw === null) return { status: 'unavailable', reason: 'The captured scene is not valid UTF-8.' };
	if (!read.changed) {
		const id = inspectSceneId(raw);
		const same = id.kind === record.id.kind && (id.kind !== 'valid' || record.id.kind === 'valid' && id.id === record.id.id);
		if (!same) return { status: 'unavailable', reason: 'The captured scene ID does not match the snapshot record.' };
	}
	return { status: read.changed ? 'changed' : 'verified', raw, ...split(raw), relative: rootRelativePath(manifest, relative) };
}

/**
 * An ephemeral reference to a legacy in-vault copy, bound to the discovered object and owner. It is invalid once
 * the object is replaced, moved or its content differs from what was inspected. No record or folder claim.
 */
export interface LegacySnapshotReference {
	file: TFile;
	path: string;
	projectId: string;
	/** Root-relative path the copy stands for, when the caller could establish it. */
	relative: string;
	/** SHA-256 of the inspected bytes, set on first read. */
	digest?: string;
}

export async function readLegacyScene(app: App, reference: LegacySnapshotReference): Promise<HistoricalText> {
	const current = app.vault.getAbstractFileByPath(reference.path);
	if (!(current instanceof TFile) || current !== reference.file) return { status: 'unavailable', reason: 'The older snapshot was moved or replaced.' };
	const bytes = await app.vault.readBinary(current);
	const digest = await sha256Hex(bytes);
	if (reference.digest && reference.digest !== digest) return { status: 'unavailable', reason: 'The older snapshot changed since it was opened.' };
	reference.digest = digest;
	const raw = decode(bytes);
	if (raw === null) return { status: 'unavailable', reason: 'The older snapshot is not valid UTF-8.' };
	return { status: 'stored', raw, ...split(raw), relative: reference.relative };
}
