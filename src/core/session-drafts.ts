/**
 * Refused or failed-save text, kept for the current plugin session (UI/UX D-10). Plot, Beat Sheet, Event details and
 * Lore Details share one registry, keyed by project, target and field, so a draft survives panel swaps, closes and
 * retargets and is offered again only for its own target. Nothing here writes: a panel restores the draft and the
 * author chooses **Save my text** (an explicit, guarded retry through the panel's own write path) or **Use saved text**.
 * History's vault-persisted drafts are separate. Nothing is persisted; the plugin clears this on unload.
 */

/** Where a draft belongs. `id` is a vault path (scene, Event, Lore note) or `<canvas path>#<node id>` for a Canvas card. */
export interface DraftTarget {
	projectId: string;
	kind: 'scene' | 'canvas' | 'event' | 'lore' | 'knowledge' | 'relationship';
	id: string;
	field: string;
}

export interface SessionDraft extends DraftTarget {
	/** The author's text, including edits made after the refusal. */
	value: string;
	/** The saved value the refused write was made against. */
	base: string;
	/** Why the last write was refused. */
	message: string;
	/** Changes with every refusal and edit; a late save result resolves only the revision it wrote. */
	revision: number;
	/** The file the draft was written for, when the target is a note: a replaced note at the same path is another target. */
	file?: object;
	/** Extra identity a panel uses to find a draft whose card is missing or contested (Beat Sheet: structure and beat). */
	context?: Readonly<Record<string, string>>;
}

/** The recovery actions' names, shared by every participating panel (R-13). */
export const DRAFT_SAVE_LABEL = 'Save my text';
export const DRAFT_USE_SAVED_LABEL = 'Use saved text';
export const DRAFT_DISCARD_LABEL = 'Discard';

export function draftKey(target: DraftTarget): string {
	return JSON.stringify([target.projectId, target.kind, target.id, target.field]);
}

export class SessionDrafts {
	private readonly drafts = new Map<string, SessionDraft>();
	private readonly listeners = new Set<() => void>();
	private revisions = 0;

	get size(): number { return this.drafts.size; }

	/** The unresolved draft of exactly this project, target and field. Another project's drafts stay dormant. */
	get(target: DraftTarget): SessionDraft | undefined { return this.drafts.get(draftKey(target)); }

	/** Drafts of one project matching a predicate (a missing or contested card has no node to key by). */
	find(projectId: string, match: (draft: SessionDraft) => boolean): SessionDraft[] {
		return [...this.drafts.values()].filter(draft => draft.projectId === projectId && match(draft));
	}

	/**
	 * Records a refused write. `attempt` is the revision a retry wrote; when the draft changed since, its newer text is
	 * kept and only the reason is updated. Returns the draft's revision.
	 */
	refuse(target: DraftTarget, value: string, base: string, message: string,
		options: { attempt?: number; file?: object; context?: Readonly<Record<string, string>> } = {}): number {
		const key = draftKey(target), existing = this.drafts.get(key);
		const stale = existing && options.attempt !== undefined && existing.revision !== options.attempt;
		const draft: SessionDraft = {
			projectId: target.projectId, kind: target.kind, id: target.id, field: target.field,
			value: stale ? existing.value : value, base: stale ? existing.base : base, message,
			revision: stale ? existing.revision : ++this.revisions,
			file: options.file ?? existing?.file, context: options.context ?? existing?.context,
		};
		this.drafts.set(key, draft);
		this.emit();
		return draft.revision;
	}

	/** The author edits a kept draft before choosing; nothing is written. Returns the new revision, or null without a draft. */
	edit(target: DraftTarget, value: string): number | null {
		const draft = this.drafts.get(draftKey(target));
		if (!draft) return null;
		if (draft.value !== value) { draft.value = value; draft.revision = ++this.revisions; }
		return draft.revision;
	}

	/** A save of `revision` succeeded: the draft is resolved only if it has not changed since that save began. */
	resolve(target: DraftTarget, revision: number): boolean {
		const key = draftKey(target), draft = this.drafts.get(key);
		if (!draft || draft.revision !== revision) return false;
		this.drafts.delete(key);
		this.emit();
		return true;
	}

	/** **Use saved text** or **Discard**. */
	discard(target: DraftTarget): void {
		if (this.drafts.delete(draftKey(target))) this.emit();
	}

	/** A vault rename moves drafts of the renamed note or folder (and of a renamed Canvas) with it. */
	rename(oldPath: string, newPath: string): void {
		const moved: SessionDraft[] = [];
		for (const [key, draft] of this.drafts) {
			const separator = draft.kind === 'canvas' ? draft.id.lastIndexOf('#') : -1;
			const path = separator < 0 ? draft.id : draft.id.slice(0, separator);
			if (path !== oldPath && !path.startsWith(`${oldPath}/`)) continue;
			this.drafts.delete(key);
			moved.push({ ...draft, id: `${newPath}${path.slice(oldPath.length)}${separator < 0 ? '' : draft.id.slice(separator)}` });
		}
		for (const draft of moved) this.drafts.set(draftKey(draft), draft);
		if (moved.length) this.emit();
	}

	/** Called with no arguments after a draft appears, is resolved or discarded (not on edits). */
	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	/** Plugin unload releases session recovery. */
	clear(): void {
		this.drafts.clear();
		this.listeners.clear();
	}

	private emit(): void { for (const listener of [...this.listeners]) listener(); }
}
