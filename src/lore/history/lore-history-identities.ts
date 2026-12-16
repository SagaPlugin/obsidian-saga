import { inspectSceneId, validSceneId } from '../../planning/scenes/planning-scene-identity';
import { inspectHistoryAssociation } from './storage/lore-history-storage';
import { HISTORY_EVENT_PROPERTY, requireHistory } from './lore-history-model';

export interface HistoryIdentitySource { path: string; content: string; }
/** The caller supplies the established scoped Event/manuscript source, never a full-vault search. */
export function inspectHistoryAnchorIdentities(kind: 'event' | 'scene', sources: readonly HistoryIdentitySource[]): Map<string, string> {
	const identities = new Map<string, string>();
	for (const source of sources) {
		const scene = kind === 'scene' ? inspectSceneId(source.content) : null;
		requireHistory(!scene || scene.kind !== 'malformed', `Malformed Scene identity: ${source.path}.`);
		const id = kind === 'event' ? inspectHistoryAssociation(source.content, HISTORY_EVENT_PROPERTY) : scene?.id;
		if (!id) continue;
		requireHistory(kind !== 'scene' || validSceneId(id), 'Invalid Scene identity.');
		requireHistory(!identities.has(id), `Copied ${kind} ID: ${identities.get(id)} and ${source.path}.`);
		identities.set(id, source.path);
	}
	return identities;
}
