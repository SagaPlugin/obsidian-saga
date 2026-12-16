// One occurrence reveal for every Editorial and Echo Finder result. It targets the analysed surface only:
// the active stack view stacking the scene, or the same eligible native editor. Before selecting, it
// re-projects the live document and verifies that the expected visible text is still at the recorded
// offsets, so a stale result never selects different text.
import { MarkdownView, Notice, type WorkspaceLeaf } from 'obsidian';
import type { Text } from '@codemirror/state';
import type SagaPlugin from '../main';
import type { Occurrence } from './editorial-analysis';
import type { SceneRange, StackRevealResult } from '../manuscript/manuscript-navigation';
import { normalizeVisibleText } from '../shared/markdown-visible-text';
import { stripBinderOrderPrefix } from '../binder/binder-items';
import { timelineChapterFolder } from '../timeline/events/timeline-event';

export type OccurrenceRevealResult = 'revealed' | 'changed' | 'loading' | 'unavailable';

interface StackRevealView { revealRange(path: string, resolve: (doc: Text) => SceneRange | null): StackRevealResult; }
const isStackView = (view: unknown): view is StackRevealView => !!view && typeof (view as Partial<StackRevealView>).revealRange === 'function';

/** The source range of `occurrence` in `document`, or null when its visible text is no longer there. */
export function resolveOccurrence(document: string, occurrence: Pick<Occurrence, 'from' | 'to' | 'text'>, bodyOnly: boolean): SceneRange | null {
	const visible = normalizeVisibleText(document, { bodyOnly });
	if (visible.text.slice(occurrence.from, occurrence.to) !== occurrence.text) return null;
	const ranges = visible.sourceRanges(occurrence.from, occurrence.to);
	return ranges.length ? { from: ranges[0]!.from, to: ranges[ranges.length - 1]!.to } : null;
}

export function revealOccurrenceOn(leaf: WorkspaceLeaf | null, occurrence: Occurrence, manuscript: boolean): OccurrenceRevealResult {
	const view = leaf?.view;
	if (manuscript) {
		if (!isStackView(view)) return 'unavailable';
		const result = view.revealRange(occurrence.path, doc => resolveOccurrence(doc.toString(), occurrence, true));
		return result === 'revealed' ? 'revealed' : result === 'missing' ? 'changed' : result === 'unavailable' ? 'loading' : 'unavailable';
	}
	if (!(view instanceof MarkdownView) || view.file?.path !== occurrence.path) return 'unavailable';
	const editor = view.editor;
	const range = resolveOccurrence(editor.getValue(), occurrence, false);
	if (!range) return 'changed';
	const from = editor.offsetToPos(range.from), to = editor.offsetToPos(range.to);
	editor.setSelection(from, to);
	editor.scrollIntoView({ from, to }, true);
	editor.focus();
	return 'revealed';
}

/** Reveal on the analysed surface and explain anything that prevented it; a changed result refreshes analysis. */
export function revealOccurrence(plugin: SagaPlugin, occurrence: Occurrence): OccurrenceRevealResult {
	const analysis = plugin.analysis;
	if (!analysis.currentPaths().includes(occurrence.path)) {
		new Notice('That text is no longer on the active writing surface.');
		analysis.schedule();
		return 'unavailable';
	}
	const result = revealOccurrenceOn(analysis.activeLeaf, occurrence, analysis.isManuscript);
	if (result === 'changed') { new Notice('That text has changed. The results are refreshing.'); analysis.refresh(); }
	else if (result === 'loading') new Notice('That scene is still loading.');
	else if (result === 'unavailable') new Notice('The active writing surface cannot show that text.');
	return result;
}

/** `Chapter › Scene` for an occurrence, by the manuscript's Folder ↔ Chapter rule (as Comments label it). */
export function occurrenceLocation(manuscriptRoot: string | null, path: string): string {
	const name = (value: string): string => {
		const base = value.slice(value.lastIndexOf('/') + 1).replace(/\.md$/iu, '');
		return stripBinderOrderPrefix(base) || base;
	};
	const folder = manuscriptRoot === null ? null : timelineChapterFolder(manuscriptRoot, path);
	return folder === null ? name(path) : `${name(folder)} › ${name(path)}`;
}
