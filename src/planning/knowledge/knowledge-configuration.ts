import type { SagaSettings, StoredComment } from '../../core/settings';
import { requireKnowledge } from './knowledge-model';

type OwnerFields = Pick<SagaSettings, 'projects' | 'series' | 'activeProjectId' | 'knowledgeClaims' | 'relationshipClaims'>;
type Settings = OwnerFields & { comments?: StoredComment[] };
type CommentChange = { id: string; projectId: string | null } | { id: string; index: number; row: StoredComment | null };
export interface KnowledgeMoveSettings extends OwnerFields { commentChanges: CommentChange[] }

/** Settings reconstruction can reorder object keys. Array order carries meaning. */
export function configurationKey(serialized: string) {
	return JSON.stringify(JSON.parse(serialized), (_key, value: unknown): unknown => {
		if (!value || typeof value !== 'object' || Array.isArray(value)) return value;
		const fields = value as Record<string, unknown>;
		return Object.fromEntries(Object.keys(fields).sort().map(key => [key, fields[key]]));
	});
}

export function moveSettingsParticipant(settings: Settings, changes: readonly CommentChange[]): KnowledgeMoveSettings {
	const { projects, series, activeProjectId, knowledgeClaims, relationshipClaims } = settings;
	const rows = new Map(changes.length ? settings.comments?.map(row => [row.id, row]) : []);
	const commentChanges = changes.map(change => {
		const row = rows.get(change.id);
		if ('index' in change) return { ...change, row: row ?? null };
		requireKnowledge(row, 'A comment affected by the Knowledge owner move is missing.');
		return { id: change.id, projectId: row.projectId ?? null };
	});
	// Relationship claims join the projection only when they exist, so earlier Knowledge journals keep their exact bytes.
	return { projects, series, activeProjectId, knowledgeClaims, ...relationshipClaims !== undefined ? { relationshipClaims } : {}, commentChanges };
}

/** Existing owner journals contain whole settings snapshots. Translate only their I/O
 * comparisons, leaving the authenticated proposal, tree evidence and receipt intact. */
export function moveSettingsVersions(before: string, after: string) {
	const previous = JSON.parse(before) as Settings & Partial<KnowledgeMoveSettings>;
	const next = JSON.parse(after) as Settings & Partial<KnowledgeMoveSettings>;
	if (Array.isArray(previous.commentChanges) && Array.isArray(next.commentChanges)) return { before, after };
	return planMoveSettings(previous, next);
}

export function planMoveSettings(previous: Settings, next: Settings) {
	const changes: CommentChange[] = [];
	const oldRows = previous.comments ?? [], newRows = new Map(next.comments?.map(row => [row.id, row]));
	for (const [index, row] of oldRows.entries()) {
		const updated = newRows.get(row.id);
		if (!updated) changes.push({ id: row.id, row, index });
		else if (row.projectId !== updated.projectId) changes.push({ id: row.id, projectId: row.projectId ?? null });
	}
	const snapshot = (settings: Settings) => configurationKey(JSON.stringify(moveSettingsParticipant(settings, changes)));
	return { before: snapshot(previous), after: snapshot(next) };
}

export function applyMoveSettings(target: Settings, value: KnowledgeMoveSettings) {
	target.projects = value.projects;
	target.series = value.series;
	target.activeProjectId = value.activeProjectId;
	if (value.knowledgeClaims) target.knowledgeClaims = value.knowledgeClaims;
	else delete target.knowledgeClaims;
	// Claims never appear or disappear in a move; a projection without them leaves them alone.
	if (value.relationshipClaims !== undefined) target.relationshipClaims = value.relationshipClaims;
	if (!value.commentChanges.length) return;
	const rows = [...target.comments ?? []];
	for (const change of value.commentChanges) {
		const index = rows.findIndex(row => row.id === change.id);
		if ('index' in change) {
			if (index >= 0) rows.splice(index, 1);
			if (change.row) rows.splice(index >= 0 ? index : change.index, 0, change.row);
		} else if (index >= 0) {
			const updated = { ...rows[index]! };
			if (change.projectId === null) delete updated.projectId;
			else updated.projectId = change.projectId;
			rows[index] = updated;
		}
	}
	target.comments = rows;
}
