import type { HistorySurfaceSession } from '../ui/lore-history-controller';
import type { HistorySurfaceDrafts, HistorySurfaceDraft } from './lore-history-drafts';
import { historyDraftValue, type HistoryValueDraft } from '../ui/lore-history-controls';
import { requireHistory, type HistoryItem } from '../lore-history-model';

export interface HistoryValuePayload { stateId: string; itemId: string; expectedValueId: string; value: HistoryValueDraft; }
/** Bounded historical-editor write path for the overlay. Unrelated source changes rebase only an unchanged addressed cell.
 * Resolves to a warning when the value was saved but its retained draft could not be removed. */
export async function commitHistoryValueDraft(session: HistorySurfaceSession, drafts: HistorySurfaceDrafts, draft: HistorySurfaceDraft, item: HistoryItem, payload: HistoryValuePayload): Promise<string | null> {
	if (session.stale) await session.refresh(false);
	const document = session.document, state = document?.states.find(state => state.id === payload.stateId);
	requireHistory(document && document.historyId === draft.historyId && state?.values[item.id] === payload.expectedValueId, 'This saved value changed. Review it beside your retained draft before saving.');
	draft.source = session.source; draft.revision = document.revision; draft.payload = JSON.stringify(payload);
	await drafts.write(session.owner, draft);
	const prepared = await session.prepare({ kind: 'edit', stateId: payload.stateId, itemId: item.id, expectedValueId: payload.expectedValueId, value: historyDraftValue(item, payload.value) });
	await prepared.commit(); return drafts.removeAfterCommit(session.owner, draft);
}
