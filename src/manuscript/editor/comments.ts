import type { Text } from '@codemirror/state';
import type { EditorView, ViewUpdate } from '@codemirror/view';
import { MarkdownView, TFile } from 'obsidian';
import type SagaPlugin from '../../main';
import type { StoredComment } from '../../core/settings';
import { configuredPathContains, normalizeConfiguredRoot, type SagaProject } from '../../core/projects';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { timelineChapterFolder } from '../../timeline/events/timeline-event';

/** Smallest and largest persisted comment-body height, in CSS pixels. */
const MIN_BODY_HEIGHT = 32;
const MAX_BODY_HEIGHT = 2000;

/** The optional per-comment colors; a comment without one keeps the theme accent. */
export const COMMENT_COLORS = ['red', 'orange', 'yellow', 'green', 'blue', 'purple'] as const;
export type CommentColor = typeof COMMENT_COLORS[number];

export const isCommentColor = (value: unknown): value is CommentColor => (COMMENT_COLORS as readonly unknown[]).includes(value);

/** CSS class carrying a comment's color to its highlight and card, or '' for the default appearance. */
export function commentColorClass(comment: StoredComment): string {
	return isCommentColor(comment.color) ? `saga-comment-color-${comment.color}` : '';
}

/** `missing-file`: the comment's note no longer exists; `missing-text`: its anchored text is gone; `loading`: the scene's editor is not mounted yet. */
export type CommentRevealResult = 'revealed' | 'missing-comment' | 'missing-file' | 'missing-text' | 'loading';

export interface CommentLocation {
	/** The scene's Chapter folder name, or null for a scene outside a Chapter folder. */
	chapter: string | null;
	scene: string;
}

export interface CommentRange { from: number; to: number }

/**
 * `anchored`: the anchor resolves in its note; `loading`: the note's text is not available yet, so nothing is
 * claimed about the anchor; `missing-text`: the anchored text is gone or ambiguous; `missing-note`: the note is gone.
 */
export type CommentAnchorState = 'anchored' | 'loading' | 'missing-text' | 'missing-note';

export interface CommentEntry {
	comment: StoredComment;
	state: CommentAnchorState;
	range: CommentRange | null;
}

/** A note's text, read lazily so the common exact-offset check never builds the whole document string. */
interface AnchorDocument {
	readonly length: number;
	slice(from: number, to: number): string;
	full(): string;
}

function anchorDocument(source: string | Text): AnchorDocument {
	if (typeof source === 'string') return { length: source.length, slice: (from, to) => source.slice(from, to), full: () => source };
	let full: string | undefined;
	return {
		length: source.length,
		slice: (from, to) => source.sliceString(Math.min(from, source.length), Math.min(to, source.length)),
		full: () => full ??= source.toString(),
	};
}

/**
 * Where a comment's anchor is in `document`: its stored offsets when they still hold its text, otherwise the
 * text's only occurrence. Text that is absent, or present more than once away from the stored offsets, is
 * unavailable rather than guessed; so is a legacy anchor whose text was emptied. An anchor an edit removed
 * (`detached`) is never searched for: `updateEditor` returns it when an edit at its place brings the text back.
 */
function resolveAnchor(comment: StoredComment, document: AnchorDocument): CommentRange | null {
	const length = comment.text.length;
	if (!length) return null;
	if (comment.from >= 0 && comment.to - comment.from === length && document.slice(comment.from, comment.to) === comment.text) {
		return { from: comment.from, to: comment.to };
	}
	if (comment.detached) return null;
	const full = document.full();
	const first = full.indexOf(comment.text);
	if (first < 0 || full.indexOf(comment.text, first + 1) >= 0) return null;
	return { from: first, to: first + length };
}

/**
 * An edit that removed an anchor may be a replacement that still holds its text: an external file change reaches
 * an editor as one replaced region. The anchor stays only when that region holds the text exactly once. The same
 * test returns a removed anchor when an edit at its place (an undo) brings the text back.
 */
function keptInReplacement(update: ViewUpdate, range: CommentRange, text: string): CommentRange | null {
	let kept: CommentRange | null = null;
	update.changes.iterChangedRanges((fromA, toA, fromB, toB) => {
		if (fromA > range.from || toA < range.to || toB - fromB < text.length) return;
		const inserted = update.state.doc.sliceString(fromB, toB);
		const first = inserted.indexOf(text);
		if (first >= 0 && inserted.indexOf(text, first + 1) < 0) kept = { from: fromB + first, to: fromB + first + text.length };
	});
	return kept;
}

const displayName = (path: string): string => {
	const name = path.slice(path.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
	return stripBinderOrderPrefix(name) || name;
};

/** The project whose manuscript root holds `path`. Configured manuscript roots never overlap, so there is at most one. */
export function commentProjectOf(projects: readonly SagaProject[], path: string): string | undefined {
	return projects.find(project => {
		const root = normalizeConfiguredRoot(project.manuscriptRoot);
		return !!root && configuredPathContains(root, path);
	})?.id;
}

/**
 * Attach older comments to the project whose manuscript holds their note, once at load; comments elsewhere stay
 * unattached and visible everywhere as before. Identical undated imported comments (the same note, range, text and
 * body) collapse to one: an earlier import could re-attach a removed book's comment to a re-imported note.
 */
export function migrateCommentProjects(comments: StoredComment[], projects: readonly SagaProject[]): boolean {
	let changed = false;
	for (const comment of comments) {
		if (comment.projectId !== undefined) continue;
		const projectId = commentProjectOf(projects, comment.path);
		if (projectId) { comment.projectId = projectId; changed = true; }
	}
	const seen = new Set<string>();
	for (let index = 0; index < comments.length; index++) {
		const comment = comments[index]!;
		if (comment.createdAt !== 0) continue;
		const key = JSON.stringify([comment.projectId, comment.path, comment.from, comment.to, comment.text, comment.body, comment.resolved, comment.color, comment.detached]);
		if (!seen.has(key)) { seen.add(key); continue; }
		comments.splice(index--, 1); changed = true;
	}
	return changed;
}

export class CommentContext {
	private listeners = new Set<() => void>();
	private activeSelection: { path: string; from: number; to: number; text: string } | null = null;
	private activeId: string | null = null;
	/** A newly created comment whose body the Comments panel focuses once. */
	private focusRequest: string | null = null;
	/** A comment opened from the manuscript whose card the Comments panel brings into view once. */
	private showRequest: string | null = null;
	/** A native editor's context-menu hit, read by Obsidian's `editor-menu` event that follows it. */
	private nativePointer: { path: string; ids: string[]; capturedAt: number } | null = null;
	private saveTimer: number | undefined;

	constructor(private plugin: SagaPlugin) {}

	commentsFor(path: string): StoredComment[] {
		return this.plugin.settings.comments.filter(comment => comment.path === path && this.belongs(comment));
	}

	/**
	 * A comment attached to a project shows only while that project's manuscript holds its note. Another book that
	 * reuses the folder, or a note moved outside it, never shows it. Unattached comments show wherever their note is.
	 */
	private belongs(comment: StoredComment): boolean {
		return comment.projectId === undefined || commentProjectOf(this.plugin.settings.projects, comment.path) === comment.projectId;
	}

	/** Comments attached to a project, for the removal confirmation. */
	projectCommentCount(projectId: string): number {
		return this.plugin.settings.comments.reduce((count, comment) => count + Number(comment.projectId === projectId), 0);
	}

	/** Comments that would show on a note created at a path inside `root` of this project now: those of deleted notes. */
	commentsUnder(root: string, projectId: string): StoredComment[] {
		return this.plugin.settings.comments.filter(comment => configuredPathContains(root, comment.path)
			&& (comment.projectId === undefined || comment.projectId === projectId));
	}

	/** Remove these comments and save at once. Returns what was removed, for the caller's record. */
	async removeComments(ids: ReadonlySet<string>): Promise<StoredComment[]> {
		const removed = this.plugin.settings.comments.filter(comment => ids.has(comment.id));
		if (!removed.length) return [];
		this.plugin.settings.comments = this.plugin.settings.comments.filter(comment => !ids.has(comment.id));
		if (this.activeId && ids.has(this.activeId)) this.activeId = null;
		await this.flush();
		this.emit();
		this.plugin.refreshEditor();
		return removed;
	}

	/** After settings without a removed project's comments were saved: drop stale selection state and redraw. */
	projectRemoved(): void {
		if (this.activeId && !this.find(this.activeId)) this.activeId = null;
		this.emit();
		this.plugin.refreshEditor();
	}

	/**
	 * The comments of the active note or stacked manuscript in manuscript order: by the scene's position in the
	 * stack, then by the anchor's position in its scene. A comment whose anchor is unavailable keeps its last
	 * known position; comments whose note was deleted follow at the end while a manuscript is stacked.
	 */
	panelEntries(): CommentEntry[] {
		const paths = this.plugin.analysis.currentPaths();
		const order = new Map(paths.map((path, index) => [path, index]));
		const documents = new Map<string, AnchorDocument | null>();
		const documentFor = (path: string): AnchorDocument | null => {
			let document = documents.get(path);
			if (document === undefined) {
				const text = this.plugin.analysis.documentText(path);
				document = text === null ? null : anchorDocument(text);
				documents.set(path, document);
			}
			return document;
		};
		const showMissingNotes = this.plugin.analysis.isManuscript && paths.length > 0;
		const entries: (CommentEntry & { scene: number; position: number })[] = [];
		for (const comment of this.plugin.settings.comments) {
			if (!this.belongs(comment)) continue;
			const scene = order.get(comment.path);
			if (scene === undefined) {
				if (showMissingNotes && this.plugin.isPathInActiveManuscript(comment.path)
					&& !this.plugin.app.vault.getAbstractFileByPath(comment.path)) {
					entries.push({ comment, state: 'missing-note', range: null, scene: paths.length, position: comment.from });
				}
				continue;
			}
			const document = documentFor(comment.path);
			const range = document ? resolveAnchor(comment, document) : null;
			entries.push({
				comment, range, scene, position: range?.from ?? comment.from,
				state: !document ? 'loading' : range ? 'anchored' : 'missing-text',
			});
		}
		entries.sort((a, b) => a.scene - b.scene
			|| (a.scene === paths.length ? a.comment.path.localeCompare(b.comment.path) : 0)
			|| a.position - b.position || a.comment.createdAt - b.comment.createdAt);
		return entries.map(({ comment, state, range }) => ({ comment, state, range }));
	}

	/** Chapter and Scene names, the Chapter being the scene's folder by the manuscript's Folder ↔ Chapter rule. */
	location(comment: StoredComment): CommentLocation {
		const root = this.plugin.getActiveManuscriptRoot();
		const folder = root === null ? null : timelineChapterFolder(root, comment.path);
		return { chapter: folder === null ? null : displayName(folder), scene: displayName(comment.path) };
	}

	/** Whether comment highlights are drawn in the manuscript at all (presentation only). */
	get highlightsVisible(): boolean { return this.plugin.settings.commentHighlights !== false; }

	setHighlightsVisible(visible: boolean): void {
		if (this.highlightsVisible === visible) return;
		this.plugin.settings.commentHighlights = visible;
		this.persist();
		this.emit();
		this.plugin.refreshEditor();
	}

	/**
	 * The classes of a comment's manuscript highlight, or null when it is not drawn: highlights are hidden, or the
	 * comment is resolved and not the selected one. The hover preview follows the same rule.
	 */
	highlightClass(comment: StoredComment): string | null {
		if (!this.highlightsVisible) return null;
		const selected = comment.id === this.activeId;
		if (comment.resolved && !selected) return null;
		const color = commentColorClass(comment);
		return `scene-comment-highlight${selected ? ' scene-comment-highlight-active' : ''}${color ? ` ${color}` : ''}`;
	}

	/** Highlighted comments whose anchor, resolved against `document`, covers `position` (CodeMirror hover side: -1 before, 1 after). */
	commentsAt(path: string, document: string | Text, position: number, side: -1 | 1): { comment: StoredComment; from: number; to: number }[] {
		const hits: { comment: StoredComment; from: number; to: number }[] = [];
		const source = anchorDocument(document);
		for (const comment of this.commentsFor(path)) {
			if (this.highlightClass(comment) === null) continue;
			const range = resolveAnchor(comment, source);
			if (!range) continue;
			const afterStart = position > range.from || (position === range.from && side > 0);
			const beforeEnd = position < range.to || (position === range.to && side < 0);
			if (afterStart && beforeEnd) hits.push({ comment, ...range });
		}
		return hits;
	}

	/**
	 * Every comment of `path` whose anchor contains `position`, edges included: the context menu's "Open comment".
	 * Unlike `commentsAt` this ignores highlight visibility, so resolved comments and hidden highlights still open.
	 */
	commentsCovering(path: string, document: string | Text, position: number): StoredComment[] {
		const comments = this.commentsFor(path);
		if (!comments.length) return [];
		const source = anchorDocument(document);
		return comments.filter(comment => {
			const range = resolveAnchor(comment, source);
			return !!range && position >= range.from && position <= range.to;
		});
	}

	/** Remember a native editor's right-click hit for the `editor-menu` event Obsidian fires next. */
	captureNativePointer(path: string, comments: StoredComment[]): void {
		this.nativePointer = comments.length ? { path, ids: comments.map(comment => comment.id), capturedAt: Date.now() } : null;
	}

	/** The comments under the right-click that opened a native editor's menu for `path`; read once. */
	takeNativePointer(path: string): StoredComment[] {
		const pointer = this.nativePointer;
		this.nativePointer = null;
		if (!pointer || pointer.path !== path || Date.now() - pointer.capturedAt > 1500) return [];
		return this.plugin.settings.comments.filter(comment => pointer.ids.includes(comment.id) && comment.path === path && this.belongs(comment));
	}

	/** Select a comment and ask the Comments panel to bring its card into view. */
	show(id: string): void {
		if (!this.find(id)) return;
		this.activeId = id;
		this.showRequest = id;
		this.emit();
		this.plugin.refreshEditor();
	}

	get pendingShowId(): string | null { return this.showRequest; }

	consumeShowRequest(id: string): boolean {
		if (this.showRequest !== id) return false;
		this.showRequest = null;
		return true;
	}

	/** The drawn highlights of `path` in `document`, resolved once against a shared lazily read document. */
	/** Every resolvable comment anchor in this note's live text, whether or not highlights are shown (replacement safety). */
	anchoredRanges(path: string, document: string | Text): CommentRange[] {
		const comments = this.commentsFor(path);
		if (!comments.length) return [];
		const source = anchorDocument(document);
		return comments.flatMap(comment => { const range = resolveAnchor(comment, source); return range ? [range] : []; });
	}

	highlights(path: string, document: Text): { from: number; to: number; className: string }[] {
		const comments = this.commentsFor(path);
		if (!comments.length || !this.highlightsVisible) return [];
		const source = anchorDocument(document);
		const marks: { from: number; to: number; className: string }[] = [];
		for (const comment of comments) {
			const className = this.highlightClass(comment);
			const range = className === null ? null : resolveAnchor(comment, source);
			if (className !== null && range) marks.push({ ...range, className });
		}
		return marks;
	}

	get selectedId(): string | null { return this.activeId; }
	/** The newly created comment waiting for its body to be focused, if any. */
	get pendingFocusId(): string | null { return this.focusRequest; }

	/** True once for a newly created comment, so its body is focused for writing without stealing focus later. */
	consumeFocusRequest(id: string): boolean {
		if (this.focusRequest !== id) return false;
		this.focusRequest = null;
		return true;
	}
	get canAdd(): boolean { return !!this.activeSelection && this.activeSelection.to > this.activeSelection.from; }

	/** A journaled restructuring replaced `settings.comments` as one record. */
	settingsReplaced(): void {
		this.emit();
		this.plugin.refreshEditor();
	}

	migratePaths(newPath: string, oldPath: string): void {
		if (!oldPath || oldPath === newPath) return;
		let changed = false;
		for (const comment of this.plugin.settings.comments) {
			if (comment.path !== oldPath && !comment.path.startsWith(`${oldPath}/`)) continue;
			const before = commentProjectOf(this.plugin.settings.projects, comment.path);
			comment.path = `${newPath}${comment.path.slice(oldPath.length)}`;
			// A note moved into another book's manuscript takes the comments it showed along; another book's hidden
			// comments stay hidden. A root rename is not a move: until the root setting follows, the new path has no
			// owner and the attachment stays.
			const owner = commentProjectOf(this.plugin.settings.projects, comment.path);
			if (owner && before && comment.projectId === before && owner !== before) comment.projectId = owner;
			changed = true;
		}
		if (this.activeSelection?.path === oldPath || this.activeSelection?.path.startsWith(`${oldPath}/`)) {
			this.activeSelection.path = `${newPath}${this.activeSelection.path.slice(oldPath.length)}`;
			changed = true;
		}
		if (!changed) return;
		this.persist();
		this.emit();
		this.plugin.refreshEditor();
	}

	subscribe(listener: () => void): () => void {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}

	registerEditor(view: EditorView, path: string): () => void {
		this.captureSelection(view, path);
		return () => {
			if (this.activeSelection?.path === path) this.activeSelection = null;
		};
	}

	/**
	 * Carries each anchor of `path` through an edit. An anchor follows edits inside and around its text; when the
	 * edit removes the text, the comment keeps its original quote and a nominal range at the same place, so an
	 * undo restores it and anything else leaves it unavailable until it is reattached.
	 */
	updateEditor(view: EditorView, path: string, update: ViewUpdate): void {
		// A manuscript restructuring writes this scene's comments exactly in its journaled plan.
		if (update.docChanged && !this.plugin.restructuringSession.owns(path)) {
			let changed = false;
			const affected = this.commentsFor(path);
			const before = affected.length ? anchorDocument(update.startState.doc) : null;
			for (const comment of affected) {
				if (!before || !comment.text) continue;
				const range = resolveAnchor(comment, before);
				let from: number, to: number, text = comment.text, detached = !!comment.detached;
				if (range) {
					from = update.changes.mapPos(range.from, 1);
					to = update.changes.mapPos(range.to, -1);
					detached = false;
					if (to > from) text = view.state.doc.sliceString(from, to);
					else {
						const kept = keptInReplacement(update, range, text);
						if (kept) ({ from, to } = kept);
						else { from = update.changes.mapPos(range.from, -1); to = from + text.length; detached = true; }
					}
				} else {
					const point = Math.max(0, Math.min(comment.from, before.length));
					// Only an anchor an edit removed has a known place to return to (an undo of that edit).
					const kept = detached ? keptInReplacement(update, { from: point, to: point }, text) : null;
					if (kept) { ({ from, to } = kept); detached = false; }
					else { from = update.changes.mapPos(point, -1); to = from + text.length; }
				}
				if (from === comment.from && to === comment.to && text === comment.text && detached === !!comment.detached) continue;
				comment.from = from;
				comment.to = to;
				comment.text = text;
				if (detached) comment.detached = true;
				else delete comment.detached;
				changed = true;
			}
			if (changed) this.persist();
		}
		if (update.selectionSet || update.focusChanged) this.captureSelection(view, path);
	}

	captureSelection(view: EditorView, path: string): void {
		if (!view.hasFocus) return;
		const { from, to } = view.state.selection.main;
		this.setActiveSelection(from === to ? null : { path, from, to, text: view.state.doc.sliceString(from, to) });
	}

	captureSelectionFromEditor(path: string, from: number, to: number, text: string): void {
		this.setActiveSelection(from === to ? null : { path, from, to, text });
	}

	/** Subscribers hear only whether a selection exists, not every caret move inside one. */
	private setActiveSelection(selection: { path: string; from: number; to: number; text: string } | null): void {
		const had = this.canAdd;
		this.activeSelection = selection;
		if (had !== this.canAdd) this.emit();
	}

	async createFromSelection(): Promise<boolean> {
		const selection = this.activeSelection;
		if (!selection || !selection.text.trim()) return false;
		const projectId = commentProjectOf(this.plugin.settings.projects, selection.path);
		const comment: StoredComment = {
			id: crypto.randomUUID(), path: selection.path, from: selection.from, to: selection.to,
			text: selection.text, body: '', createdAt: Date.now(), expanded: true, ...(projectId ? { projectId } : {})
		};
		this.plugin.settings.comments.push(comment);
		this.activeId = comment.id;
		this.focusRequest = comment.id;
		await this.plugin.saveCommentData();
		this.emit();
		this.plugin.refreshEditor();
		return true;
	}

	/**
	 * Comments imported with notes that already exist on disk, anchored to their exact text. Written at once. A source
	 * without timestamps leaves `createdAt` 0, which is never shown as a date.
	 */
	async addImported(projectId: string, comments: readonly { path: string; from: number; to: number; text: string; body: string }[]): Promise<number> {
		const added: StoredComment[] = comments.filter(comment => comment.text && comment.to - comment.from === comment.text.length)
			.map(comment => ({ id: crypto.randomUUID(), path: comment.path, from: comment.from, to: comment.to, text: comment.text, body: comment.body, createdAt: 0, projectId }));
		if (!added.length) return 0;
		this.plugin.settings.comments.push(...added);
		await this.flush();
		this.emit();
		this.plugin.refreshEditor();
		return added.length;
	}

	/**
	 * Move an existing comment's anchor to the current manuscript selection, keeping its body and metadata. The
	 * selection is the user's explicit choice; nothing is reattached without one.
	 */
	async reattachToSelection(id: string): Promise<boolean> {
		const selection = this.activeSelection;
		const comment = this.find(id);
		if (!comment || !selection || !selection.text.trim()) return false;
		comment.path = selection.path;
		comment.from = selection.from;
		comment.to = selection.to;
		comment.text = selection.text;
		delete comment.detached;
		this.activeId = id;
		await this.flush();
		this.emit();
		this.plugin.refreshEditor();
		return true;
	}

	/** Resolving keeps the comment and its anchor; a resolved comment is deselected so its highlight goes at once. */
	setResolved(id: string, resolved: boolean): void {
		const comment = this.find(id);
		if (!comment || !!comment.resolved === resolved) return;
		if (resolved) comment.resolved = true;
		else delete comment.resolved;
		if (resolved && this.activeId === id) this.activeId = null;
		this.persist();
		this.emit();
		this.plugin.refreshEditor();
	}

	setColor(id: string, color: CommentColor | null): void {
		const comment = this.find(id);
		if (!comment || (comment.color ?? null) === color) return;
		if (color) comment.color = color;
		else delete comment.color;
		this.persist();
		this.emit();
		this.plugin.refreshEditor();
	}

	/** Cards are collapsed by default; an expanded card is remembered with its comment. */
	setExpanded(id: string, expanded: boolean): void {
		const comment = this.find(id);
		if (!comment || !!comment.expanded === expanded) return;
		if (expanded) comment.expanded = true;
		else delete comment.expanded;
		this.persist();
		this.emit();
	}

	select(id: string | null): void {
		this.activeId = id;
		this.emit();
		this.plugin.refreshEditor();
	}

	clearTransient(): void {
		if (!this.activeSelection && !this.activeId) return;
		this.activeSelection = null;
		this.activeId = null;
		this.focusRequest = null;
		this.showRequest = null;
		this.nativePointer = null;
		this.emit();
		this.plugin.refreshEditor();
	}

	updateBody(id: string, body: string): void {
		const comment = this.find(id);
		if (!comment || comment.body === body) return;
		comment.body = body;
		this.persist();
	}

	/** Store the body and write any pending comment change now (explicit save from the panel). */
	async commitBody(id: string, body: string): Promise<void> {
		this.updateBody(id, body);
		if (this.saveTimer === undefined) return;
		await this.flush();
	}

	/** Persist a user-resized comment-body height; ignores collapsed (hidden) measurements. */
	setBodyHeight(id: string, height: number): void {
		const comment = this.find(id);
		if (!comment || !Number.isFinite(height) || height <= 0) return;
		const next = Math.round(Math.min(MAX_BODY_HEIGHT, Math.max(MIN_BODY_HEIGHT, height)));
		if (comment.bodyHeight === next) return;
		comment.bodyHeight = next;
		this.persist();
	}

	/** Select a comment and reveal its anchored text: in a Manuscript view stacking its scene, else in a Markdown editor. */
	async reveal(id: string): Promise<CommentRevealResult> {
		const comment = this.find(id);
		if (!comment) return 'missing-comment';
		if (this.activeId !== id) this.select(id);
		const stacked = this.plugin.revealManuscriptRange(comment.path, (doc: Text) => this.rangeInDocument(comment, doc.toString()));
		if (stacked === 'revealed') return 'revealed';
		if (stacked === 'missing') return 'missing-text';
		if (stacked === 'unavailable') return 'loading';
		const file = this.plugin.app.vault.getAbstractFileByPath(comment.path);
		if (!(file instanceof TFile)) return 'missing-file';
		const workspace = this.plugin.app.workspace;
		let leaf = workspace.getLeavesOfType('markdown').find(item => item.view instanceof MarkdownView && item.view.file?.path === comment.path);
		if (!leaf) {
			leaf = workspace.getLeaf('tab');
			await leaf.openFile(file);
		}
		const view = leaf.view;
		if (!(view instanceof MarkdownView)) return 'missing-text';
		const editor = view.editor;
		const range = this.rangeInDocument(comment, editor.getValue());
		if (!range) return 'missing-text';
		workspace.setActiveLeaf(leaf, { focus: true });
		const from = editor.offsetToPos(range.from), to = editor.offsetToPos(range.to);
		editor.setSelection(from, to);
		editor.scrollIntoView({ from, to }, true);
		editor.focus();
		return 'revealed';
	}

	async removeSelected(): Promise<boolean> {
		if (!this.activeId) return false;
		const index = this.plugin.settings.comments.findIndex(comment => comment.id === this.activeId);
		if (index < 0) return false;
		this.plugin.settings.comments.splice(index, 1);
		this.activeId = null;
		await this.plugin.saveCommentData();
		this.emit();
		this.plugin.refreshEditor();
		return true;
	}

	/** Resolves an anchor in any editor representation of its note; null when it is unavailable (see `resolveAnchor`). */
	rangeInDocument(comment: StoredComment, document: string | Text): CommentRange | null {
		return resolveAnchor(comment, anchorDocument(document));
	}

	dispose(): void {
		const savePending = this.saveTimer !== undefined;
		window.clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		if (savePending) void this.plugin.saveCommentData();
		this.listeners.clear();
		this.activeSelection = null;
		this.nativePointer = null;
	}

	private find(id: string): StoredComment | undefined {
		return this.plugin.settings.comments.find(item => item.id === id);
	}

	/** Write now, replacing any pending debounced save. */
	private async flush(): Promise<void> {
		window.clearTimeout(this.saveTimer);
		this.saveTimer = undefined;
		await this.plugin.saveCommentData();
	}

	private persist(): void {
		window.clearTimeout(this.saveTimer);
		this.saveTimer = window.setTimeout(() => {
			this.saveTimer = undefined;
			void this.plugin.saveCommentData();
		}, 400);
	}
	private emit(): void { for (const listener of this.listeners) listener(); }
}
