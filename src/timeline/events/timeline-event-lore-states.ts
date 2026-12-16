import { TFile, type App } from 'obsidian';
import type { LoreCandidate } from '../../lore/lore-index';
import { HISTORY_PROPERTY } from '../../lore/history/lore-history-model';
import type { HistoryOwnerScope } from '../../lore/history/storage/lore-history-owner';
import type { HistorySnapshot } from '../../lore/history/storage/lore-history-storage';

/** A Character or Location Lore note with a History state assigned to the shown Event. */
export interface EventLoreStateNote { path: string; title: string; type: 'character' | 'location' }
export interface EventLoreStates { notes: EventLoreStateNote[]; unreadable: number; error: string | null }

const anchorKey = (projectId: string, eventId: string) => `${projectId}\n${eventId}`;

/**
 * Which Lore notes have a state anchored to one Event (project + `saga-timeline-event-id`), for Timeline Event
 * Details. It reads companions only through the validated `LoreHistoryStorage.read`, like Project statistics, and
 * keeps per companion just the Event anchors it holds, re-read only when that companion's stat changed. A note
 * whose history can't be read is counted, never guessed. Holds no write authority and no subscriptions.
 */
export class TimelineEventLoreStateIndex {
	private anchors = new Map<string, { mtime: number; size: number; keys: ReadonlySet<string> }>();
	constructor(private app: App, private read: (owner: HistoryOwnerScope, id: string) => Promise<HistorySnapshot>) {}

	clear(): void { this.anchors.clear(); }

	async collect(owner: HistoryOwnerScope, candidates: { character: readonly LoreCandidate[]; location: readonly LoreCandidate[] },
		projectId: string, eventId: string | null): Promise<EventLoreStates> {
		const result: EventLoreStates = { notes: [], unreadable: 0, error: null };
		const seen = new Set<string>(), ids = new Set<string>();
		const wanted = eventId ? anchorKey(projectId, eventId) : null;
		for (const type of ['character', 'location'] as const) {
			const found: EventLoreStateNote[] = [];
			for (const candidate of candidates[type]) {
				if (seen.has(candidate.path)) continue;
				const file = this.app.vault.getAbstractFileByPath(candidate.path);
				const raw: unknown = file instanceof TFile ? this.app.metadataCache.getFileCache(file)?.frontmatter?.[HISTORY_PROPERTY] : undefined;
				if (typeof raw !== 'string' || !raw.trim()) continue;
				const id = raw.trim();
				ids.add(id);
				seen.add(candidate.path);
				// Without an Event identity no state can be anchored to it; the ids above still keep their cache entries.
				if (!wanted) continue;
				const keys = await this.keys(owner, id, result);
				if (keys?.has(wanted)) found.push({ path: candidate.path, title: candidate.title, type });
			}
			found.sort((a, b) => a.title.localeCompare(b.title) || a.path.localeCompare(b.path));
			result.notes.push(...found);
		}
		for (const id of [...this.anchors.keys()]) if (!ids.has(id)) this.anchors.delete(id);
		return result;
	}

	private async keys(owner: HistoryOwnerScope, id: string, result: EventLoreStates): Promise<ReadonlySet<string> | null> {
		const companion = this.app.vault.getAbstractFileByPath(`${owner.folder}/${id}.json`);
		if (!(companion instanceof TFile)) { this.anchors.delete(id); result.unreadable++; return null; }
		const cached = this.anchors.get(id);
		if (cached && cached.mtime === companion.stat.mtime && cached.size === companion.stat.size) return cached.keys;
		const stat = { mtime: companion.stat.mtime, size: companion.stat.size };
		try {
			const snapshot = await this.read(owner, id);
			const keys = new Set(snapshot.document.states.flatMap(state => state.anchor.kind === 'event' ? [anchorKey(state.anchor.projectId, state.anchor.eventId)] : []));
			this.anchors.set(id, { ...stat, keys });
			return keys;
		} catch (error) {
			this.anchors.delete(id); result.unreadable++;
			result.error ??= error instanceof Error ? error.message : String(error);
			return null;
		}
	}
}
