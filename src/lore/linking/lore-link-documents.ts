import { MarkdownView, TFile } from 'obsidian';
import type { App } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { splitFrontmatter } from '../../analysis/analysis-cache';
import type { SceneDocument, SceneDocuments } from '../../manuscript/scene-documents';
import { applyLinkEdits, type LinkEdit } from './lore-link-matcher';
import { quoteLinkedYamlValues, validateLinkedFrontmatter } from './lore-link-yaml';
import { resetManuscriptHistory } from '../../manuscript/editor/structural-history';

export interface FullDocumentSnapshot {
	readonly file: TFile; readonly path: string; readonly content: string; readonly stored: string;
	readonly views: readonly MarkdownView[]; readonly scene?: SceneDocument; readonly revision?: number;
	readonly editors: readonly EditorView[];
}

export class StaleLinkSnapshotError extends Error {}

const editorText = (text: string): string => text.replace(/\r\n?/gu, '\n');

/**
 * Convert a position from a CodeMirror document back into the exact full-document
 * snapshot. This is deliberately a one-shot validation, not a durable range map.
 */
export function snapshotOffsetForEditorPosition(source: string, segmentOffset: number,
	editorSource: string, position: number): number | null {
	if (segmentOffset < 0 || segmentOffset > source.length || position < 0 || position > editorSource.length) return null;
	const segment = source.slice(segmentOffset);
	if (editorText(segment) !== editorSource) return null;
	let raw = 0, editor = 0;
	while (raw < segment.length && editor < position) {
		if (segment[raw] === '\r') {
			raw += segment[raw + 1] === '\n' ? 2 : 1;
			editor++;
		} else {
			raw++;
			editor++;
		}
	}
	return editor === position ? segmentOffset + raw : null;
}

/** Convert one freshly validated full-document range into a mounted editor range. */
export function editorRangeForSnapshotOffsets(source: string, segmentOffset: number,
	editorSource: string, from: number, to: number): { from: number; to: number } | null {
	if (segmentOffset < 0 || segmentOffset > source.length || from < segmentOffset || to < from || to > source.length
		|| editorText(source.slice(segmentOffset)) !== editorSource) return null;
	return {
		from: editorText(source.slice(segmentOffset, from)).length,
		to: editorText(source.slice(segmentOffset, to)).length,
	};
}

/** Translate full-document offsets once through CodeMirror's normalized body line endings. */
function sceneChanges(source: string, bodyOffset: number, edits: readonly LinkEdit[]): { from: number; to: number; insert: string }[] {
	let rawOffset = bodyOffset, editorOffset = 0;
	return edits.filter(edit => edit.from >= bodyOffset).map(edit => {
		editorOffset += editorText(source.slice(rawOffset, edit.from)).length;
		const from = editorOffset;
		editorOffset += editorText(source.slice(edit.from, edit.to)).length;
		rawOffset = edit.to;
		return { from, to: editorOffset, insert: edit.text };
	});
}

/** Native view data, SceneDocuments, and closed files share one snapshot/edit boundary. */
export class LoreLinkDocuments {
	constructor(private app: App, private documents: SceneDocuments,
		private manuscriptEditors: (path: string) => EditorView[],
		private mutate: (path: string, action: () => void) => void = (_path, action) => action()) {}
	private nativeViews(file: TFile): MarkdownView[] {
		return this.app.workspace.getLeavesOfType('markdown').flatMap(leaf => leaf.view instanceof MarkdownView
			&& leaf.view.file === file ? [leaf.view] : []);
	}
	async snapshot(file: TFile): Promise<FullDocumentSnapshot> {
		if (this.documents.isLocked(file.path) || this.documents.isLoading(file)) throw new StaleLinkSnapshotError('The scene is busy.');
		const path = file.path, stored = await this.app.vault.read(file);
		const scene = this.documents.get(file), views = this.nativeViews(file), editors = this.manuscriptEditors(path);
		if (scene && views.length) throw new Error('This note is open in both native and manuscript editors; close one representation before linking.');
		const content = scene ? scene.fullContent(stored) : views[0]?.getViewData() ?? stored;
		if (views.some(view => view.getViewData() !== content)) throw new Error('Open views contain conflicting unsaved text.');
		if (editors.some(editor => editor.state.readOnly)) throw new StaleLinkSnapshotError('The scene is showing snapshot text. Return to the current text first.');
		if (scene && editors.some(editor => editor.state.doc.toString() !== editorText(scene.text))) throw new StaleLinkSnapshotError('The manuscript editors are still synchronizing.');
		if (file.path !== path) throw new Error('The note moved during the snapshot.');
		return { file, path, stored, content, scene, revision: scene?.version, views, editors };
	}
	private current(snapshot: FullDocumentSnapshot, canProceed: () => boolean): boolean {
		if (!canProceed() || snapshot.file.path !== snapshot.path || this.app.vault.getAbstractFileByPath(snapshot.path) !== snapshot.file
			|| this.documents.isLocked(snapshot.path) || this.documents.isLoading(snapshot.file)
			|| this.documents.get(snapshot.file) !== snapshot.scene) return false;
		const views = this.nativeViews(snapshot.file), editors = this.manuscriptEditors(snapshot.path);
		return views.length === snapshot.views.length && views.every(view => snapshot.views.includes(view) && view.getViewData() === snapshot.content)
			&& editors.length === snapshot.editors.length && editors.every(editor => snapshot.editors.includes(editor)
				&& !editor.state.readOnly && editor.state.doc.toString() === editorText(snapshot.scene?.text ?? ''))
			&& (!snapshot.scene || snapshot.scene.version === snapshot.revision);
	}
	async validate(snapshot: FullDocumentSnapshot, canProceed: () => boolean): Promise<boolean> {
		const stored = await this.app.vault.read(snapshot.file);
		return stored === snapshot.stored && this.current(snapshot, canProceed);
	}
	/** Structural edits own their own durable inverse (Saga's journal, never Ctrl+Z). The source session distributes
	 * the exact body through its normal external-change subscription; only the affected editors' histories restart.
	 * A closed native note keeps Obsidian's own rule: its cached undo history returns only at an identical length.
	 */
	async applyStructural(snapshot: FullDocumentSnapshot, content: string, canProceed: () => boolean) {
		if (editorText(snapshot.stored) !== editorText(snapshot.content) || !await this.validate(snapshot, canProceed))
			throw new StaleLinkSnapshotError('The scene has unsaved or conflicting changes: ' + snapshot.path);
		if (snapshot.scene) {
			await snapshot.scene.editFullDocument(snapshot.stored, snapshot.content, snapshot.revision!, content,
				body => this.mutate(snapshot.path, () => snapshot.scene!.edit(body)), () => this.current(snapshot, canProceed));
			for (const editor of snapshot.editors) resetManuscriptHistory(editor);
		} else {
			await this.app.vault.process(snapshot.file, stored => {
				if (stored !== snapshot.stored || !this.current(snapshot, canProceed)) throw new Error('The reviewed scene changed before saving: ' + snapshot.path);
				return content;
			});
			const current = this.nativeViews(snapshot.file);
			if (!canProceed() || current.length !== snapshot.views.length || current.some(view => !snapshot.views.includes(view)))
				throw new Error('The native scene views changed during restructuring.');
			for (const view of current) {
				const value = editorText(view.getViewData());
				if (value !== editorText(snapshot.content) && value !== editorText(content)) throw new Error('New typing in ' + snapshot.path + ' needs review.');
				// `clear` starts the native editor on new history, so Ctrl+Z cannot reach the pre-restructuring text.
				this.mutate(snapshot.path, () => view.setViewData(content, true));
				if (editorText(view.getViewData()) !== editorText(content)) throw new Error('The native editor did not accept the structural document.');
			}
		}
		const verified = await this.snapshot(snapshot.file);
		if (!canProceed() || verified.stored !== content || editorText(verified.content) !== editorText(content))
			throw new Error('The structural document did not verify at ' + snapshot.path);
	}
	/** Safe property-only edit used by Planning; keeps the existing buffer authority. */
	async applyMetadata(snapshot: FullDocumentSnapshot, content: string, canProceed: () => boolean): Promise<void> {
		if (!await this.validate(snapshot, canProceed)) throw new StaleLinkSnapshotError('The scene changed before its property edit.');
		if (splitFrontmatter(content).body !== splitFrontmatter(snapshot.content).body)
			throw new Error('A property edit cannot change scene prose.');
		if (snapshot.scene) {
			await snapshot.scene.editFullDocument(snapshot.stored, snapshot.content, snapshot.revision!, content,
				() => {}, () => this.current(snapshot, canProceed));
		} else if (snapshot.views.length) {
			for (const view of snapshot.views) {
				view.setViewData(content, false);
				if (editorText(view.getViewData()) !== editorText(content)) throw new Error('The native view rejected the property edit.');
			}
			for (const view of snapshot.views) await view.save();
		} else {
			await this.app.vault.process(snapshot.file, current => {
				if (current !== snapshot.stored || !this.current(snapshot, canProceed)) throw new StaleLinkSnapshotError('The scene changed before saving.');
				return content;
			});
		}
	}
	async apply(snapshot: FullDocumentSnapshot, edits: readonly LinkEdit[], canProceed: () => boolean): Promise<void> {
		edits = quoteLinkedYamlValues(snapshot.content, edits);
		const content = applyLinkEdits(snapshot.content, edits);
		validateLinkedFrontmatter(snapshot.content, content);
		if (!await this.validate(snapshot, canProceed)) throw new StaleLinkSnapshotError('The full-document snapshot is stale.');
		if (snapshot.scene) {
			const bodyOffset = splitFrontmatter(snapshot.content).frontmatter.length;
			await snapshot.scene.editFullDocument(snapshot.stored, snapshot.content, snapshot.revision!, content, body => {
				const editor = snapshot.editors[0];
				if (!editor) { snapshot.scene!.edit(body); return; }
				// Explicit linker edits must bypass manuscriptLinks' ordinary prose-input
				// target preservation while remaining normal undoable transactions.
				this.mutate(snapshot.path, () => editor.dispatch({ changes: sceneChanges(snapshot.content, bodyOffset, edits), userEvent: 'saga.link' }));
			}, () => this.current(snapshot, canProceed));
		} else if (snapshot.views.length) {
			const frontmatterEnd = splitFrontmatter(snapshot.content).frontmatter.length;
			for (const view of snapshot.views) {
				// Properties owns hidden YAML. Body-only changes use native editor transactions.
				this.mutate(snapshot.path, () => { if (view.getMode() === 'source' && edits.every(edit => edit.from >= frontmatterEnd)
					&& view.editor.getValue() === snapshot.content) {
					view.editor.transaction({ changes: edits.map(edit => ({ from: view.editor.offsetToPos(edit.from),
						to: view.editor.offsetToPos(edit.to), text: edit.text })) });
				} else view.setViewData(content, false); });
				if (view.getViewData().replace(/\r\n/gu, '\n') !== content.replace(/\r\n/gu, '\n')) throw new Error('The native view did not accept the link edit.');
			}
			for (const view of snapshot.views) await view.save();
			if (snapshot.views.some(view => view.getViewData().replace(/\r\n/gu, '\n') !== content.replace(/\r\n/gu, '\n')))
				throw new StaleLinkSnapshotError('The native note changed while saving the link edit.');
		} else {
			await this.app.vault.process(snapshot.file, current => {
				if (current !== snapshot.stored || !this.current(snapshot, canProceed)) throw new Error('The file changed before the link edit.');
				return content;
			});
		}
	}
}
