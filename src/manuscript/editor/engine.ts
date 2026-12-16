import { Extension, StateEffect, Range, StateField, EditorState } from '@codemirror/state';
import { EditorView, Decoration, DecorationSet, ViewPlugin, ViewUpdate, hoverTooltip, type Tooltip } from '@codemirror/view';
import type SagaPlugin from '../../main';
import { editorInfoField, Menu, Notice, TFile } from 'obsidian';
import { dialogueRanges, filterWordRanges, paragraphRanges, passiveRanges, sentenceRanges, showVsTellRanges, wordWatcherRanges } from '../../analysis/analysis-rules';
import { adverbAtPosition, isIgnoredAdverb, persistAdverbException } from './writing-surface-actions';
import { manuscriptWritingSelectionTarget } from './writing-selection';
import { hemingwayModeExtension } from './hemingway-mode';
import { typedEllipsisExtension } from './typed-ellipsis';
import { normalizeVisibleText, type VisibleText } from '../../shared/markdown-visible-text';
import { writingActivityExtension } from '../../writing-history/writing-history-tracker';
import { addInsertTemplateMenuItem } from './manuscript-templates';
import { replacementExtension } from '../replace/replace-provenance';
import { recoveryProvenanceExtension } from '../../snapshots/review/recovery-provenance';
import { reviewMenuProviders } from '../../snapshots/review/review-editor';

export const forceRefreshEffect = StateEffect.define<void>();

class WritingAnalysisPlugin {
	decorations: DecorationSet;
	plugin: SagaPlugin;
	private unregister: () => void;
	private visibleDocument?: EditorState['doc'];
	private visible?: VisibleText;

	constructor(view: EditorView, plugin: SagaPlugin, private manuscript = false, private scenePath?: string) {
        this.plugin = plugin;
		this.unregister = plugin.analysis.registerEditor(view, manuscript, scenePath);
		const path = manuscript ? scenePath : view.state.field(editorInfoField, false)?.file?.path;
		this.unregisterComment = path ? (plugin.comments?.registerEditor(view, path) ?? (() => {})) : () => {};
		this.decorations = Decoration.none;
		this.computeDecorations(view);
	}

	private unregisterComment: () => void;
	destroy() { this.unregister(); this.unregisterComment(); this.visible = undefined; this.visibleDocument = undefined; }

	update(update: ViewUpdate) {
		const path = this.manuscript ? this.scenePath : update.view.state.field(editorInfoField, false)?.file?.path;
		if (path) this.plugin.comments?.updateEditor(update.view, path, update);
		if (path && (update.docChanged || update.selectionSet || update.focusChanged || update.viewportChanged))
			this.plugin.loreLinker?.editorActivity(path, update.docChanged);
		const isEchoRefresh = update.transactions.some(tr => tr.effects.some(e => e.is(forceRefreshEffect)));
		if (update.docChanged || update.viewportChanged || isEchoRefresh) {
			this.computeDecorations(update.view);
		}
	}

	computeDecorations(view: EditorView) {
		const file = view.state.field(editorInfoField, false)?.file;
		if (!this.manuscript && (!file || !this.plugin.analysis.includesPath(file.path))) {
			this.decorations = Decoration.none;
			return;
		}

		const states = this.plugin.states;
		const settings = this.plugin.settings;
		const viewport = view.viewport;
		const hasActiveEchoWord = !!(this.plugin && this.plugin.activeEchoHighlightWord);
		const commentPath = this.manuscript ? this.scenePath : file?.path;
		const comments = commentPath ? (this.plugin.comments?.highlights(commentPath, view.state.doc) ?? []) : [];

		if (!states.sentenceLength && !states.paragraphLength && !states.dialogueHighlight &&
			!states.wordWatcher && !states.passiveHighlight && !states.filterWords && !states.showVsTell &&
			!hasActiveEchoWord && !comments.length) {
			this.visible = undefined;
			this.visibleDocument = undefined;
			this.decorations = Decoration.none;
			return;
		}

		const builder: Range<Decoration>[] = [];
		for (const range of comments) {
			if (range.to <= viewport.from || range.from >= viewport.to) continue;
			builder.push(Decoration.mark({ class: range.className })
				.range(Math.max(range.from, viewport.from), Math.min(range.to, viewport.to)));
		}
		const hasAnalysis = states.sentenceLength || states.paragraphLength || states.dialogueHighlight
			|| states.wordWatcher || states.passiveHighlight || states.filterWords || states.showVsTell || hasActiveEchoWord;
		if (!hasAnalysis) {
			this.visible = undefined; this.visibleDocument = undefined;
			this.decorations = Decoration.set(builder, true); return;
		}
		if (!this.visible || this.visibleDocument !== view.state.doc) {
			this.visibleDocument = view.state.doc;
			this.visible = normalizeVisibleText(view.state.doc.toString(), { bodyOnly: this.manuscript });
		}
		const visible = this.visible;
		const { from, to } = visible.visibleRange(viewport.from, viewport.to);
		const text = visible.text.slice(from, to), docLength = visible.text.length;
		const analysisBuilder: Range<Decoration>[] = [];

		if (this.plugin && this.plugin.activeEchoHighlightWord) {
			const targetWord = this.plugin.activeEchoHighlightWord.toLowerCase();
			const escapeRegExp = (str: string) => str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
			const echoRegex = new RegExp(`(?<![\\p{L}\\p{N}\\p{M}])${escapeRegExp(targetWord)}(?![\\p{L}\\p{N}\\p{M}])`, 'giu');
			let match;

			while ((match = echoRegex.exec(text)) !== null) {
				const startPos = from + match.index;
				const endPos = startPos + match[0].length;
				if (startPos < 0 || endPos > docLength || startPos >= endPos) continue;

				analysisBuilder.push(Decoration.mark({ class: 'analysis-active-echo-viewport-highlight' }).range(startPos, endPos));
			}
		}

		// Detection lives in the shared pure rules; decorations keep their classes, attributes and order.
		if (states.dialogueHighlight) {
			let lastIdx = 0;
			for (const range of dialogueRanges(text)) {
				analysisBuilder.push(Decoration.mark({ class: 'analysis-dialogue-highlight' }).range(from + range.from, from + range.to));
				if (range.from > lastIdx && text.substring(lastIdx, range.from).trim().length > 0) {
					analysisBuilder.push(Decoration.mark({ class: 'analysis-description-dim' }).range(from + lastIdx, from + range.from));
				}
				lastIdx = range.to;
			}
			if (lastIdx < text.length && text.substring(lastIdx).trim().length > 0) {
				analysisBuilder.push(Decoration.mark({ class: 'analysis-description-dim' }).range(from + lastIdx, from + text.length));
			}
		}

		if (states.passiveHighlight) {
			for (const range of passiveRanges(text)) {
				analysisBuilder.push(Decoration.mark({ class: 'analysis-passive-highlight' }).range(from + range.from, from + range.to));
			}
		}

		// Sentence and paragraph length stay suppressed (but enabled) while Dialogue highlight is on.
		if (states.sentenceLength && !states.dialogueHighlight) {
			for (const range of sentenceRanges(text)) {
				const className = range.words <= settings.sentenceShortMax ? 'analysis-sentence-short'
					: range.words <= settings.sentenceMedMax ? 'analysis-sentence-medium' : 'analysis-sentence-long';
				analysisBuilder.push(Decoration.mark({ class: className }).range(from + range.from, from + range.to));
			}
		}

		if (states.paragraphLength && !states.dialogueHighlight) {
			for (const range of paragraphRanges(text)) {
				const className = range.words <= settings.paragraphShortMax ? 'analysis-paragraph-short'
					: range.words <= settings.paragraphMedMax ? 'analysis-paragraph-medium' : 'analysis-paragraph-long';
				analysisBuilder.push(Decoration.mark({ class: className }).range(from + range.from, from + range.to));
			}
		}

		if (states.wordWatcher) {
			for (const range of wordWatcherRanges(text, settings)) {
				analysisBuilder.push(Decoration.mark({ class: range.kind === 'forbidden' ? 'analysis-word-forbidden' : 'analysis-word-adverb' })
					.range(from + range.from, from + range.to));
			}
		}

		if (states.filterWords) {
			for (const range of filterWordRanges(text, settings)) {
				analysisBuilder.push(Decoration.mark({ class: 'analysis-filter-word' }).range(from + range.from, from + range.to));
			}
		}

		if (states.showVsTell) {
			for (const range of showVsTellRanges(text, settings)) {
				analysisBuilder.push(Decoration.mark({
					class: 'analysis-show-tell',
					attributes: { 'data-tell-type': range.type, 'data-tell-label': range.label },
				}).range(from + range.from, from + range.to));
			}
		}

		for (const range of analysisBuilder) {
			for (const source of visible.sourceRanges(range.from, range.to)) builder.push(range.value.range(source.from, source.to));
		}
		builder.sort((a, b) => a.from - b.from);
		this.decorations = Decoration.set(builder);
	}
}

/** Hover delay before a read-only comment preview opens over commented text. */
const COMMENT_PREVIEW_DELAY = 500;

/**
 * Read-only preview of the comments anchored under the pointer. CodeMirror's hover tooltip owns the delay,
 * cancels a pending preview when the pointer leaves, and never takes editor focus.
 */
function commentPreviewExtension(plugin: SagaPlugin, manuscript: boolean, scenePath?: string): Extension {
	return hoverTooltip((view, position, side): Tooltip | null => {
		const path = manuscript ? scenePath : view.state.field(editorInfoField, false)?.file?.path;
		if (!path || !plugin.comments?.commentsFor(path).length) return null;
		if (!manuscript && !plugin.analysis.includesPath(path)) return null;
		const hits = plugin.comments.commentsAt(path, view.state.doc, position, side);
		if (!hits.length) return null;
		return {
			pos: Math.min(...hits.map(hit => hit.from)),
			end: Math.max(...hits.map(hit => hit.to)),
			above: true,
			create: () => {
				const dom = createDiv({ cls: 'saga-comment-preview' });
				for (const { comment } of hits) {
					const body = dom.createDiv({ cls: 'saga-comment-preview-body', text: comment.body || 'No comment text yet.' });
					if (!comment.body) body.addClass('is-empty');
				}
				return { dom };
			},
		};
	}, { hoverTime: COMMENT_PREVIEW_DELAY, hideOnChange: true });
}

export function writingAnalysisExtension(plugin: SagaPlugin, manuscript = false, scenePath?: string,
	isLastManuscriptScene: () => boolean = () => true): Extension {
    const locked = (state: EditorState) => {
        const path = scenePath ?? state.field(editorInfoField, false)?.file?.path;
        return path ? plugin.documents.isLocked(path) || (manuscript && !(plugin.app.vault.getAbstractFileByPath(path) instanceof TFile)) : false;
    };
    const snapshotLock = StateField.define<boolean>({
        create: locked,
        update: (_value, transaction) => locked(transaction.state),
        provide: field => [EditorState.readOnly.from(field), EditorView.editable.from(field, value => !value)]
    });
    return [
		ViewPlugin.define(view => new WritingAnalysisPlugin(view, plugin, manuscript, scenePath), {
            decorations: instance => instance.decorations
        }),
		hemingwayModeExtension(plugin, manuscript, scenePath, isLastManuscriptScene),
		typedEllipsisExtension(path => manuscript || plugin.isPathInActiveManuscript(path), manuscript, scenePath),
		commentPreviewExtension(plugin, manuscript, scenePath),
        snapshotLock,
		writingActivityExtension(() => plugin.writingHistory, manuscript, scenePath),
		// Replacement provenance through undo/redo and Undo batch tracking (Find and Replace).
		replacementExtension(),
		recoveryProvenanceExtension(),
		EditorView.domEventHandlers({
			contextmenu(event, view) {
				const path = manuscript ? scenePath : view.state.field(editorInfoField, false)?.file?.path;
				const position = view.posAtCoords({ x: event.clientX, y: event.clientY });
				const linkCapture = path ? plugin.internalLinks?.capturePointer(view, path, manuscript, position) : null;
				const commentHits = path && position !== null ? plugin.comments.commentsCovering(path, view.state.doc, position) : [];
				// Native editors contribute through Obsidian's editor-menu event after this hit-test.
				if (!manuscript) {
					if (path) plugin.comments.captureNativePointer(path, commentHits);
					return false;
				}
				const menu = new Menu();
				// Snapshot review's difference under the pointer comes first while review is on.
				let hasItems = reviewMenuProviders.get(view)?.(menu, position) ?? false;
				if (commentHits.length) {
					hasItems = true;
					plugin.addOpenCommentMenuItems(menu, commentHits);
				}
				if (linkCapture) {
					hasItems = true;
					plugin.addLinkContextMenuItems(menu, linkCapture);
				}
				if (scenePath && !view.state.readOnly && plugin.isPathInActiveManuscript(scenePath)) {
					hasItems = true;
					plugin.addRestructuringMenuItems(menu, () => {
						if (view.state.selection.ranges.length !== 1) throw new Error('Use a single cursor or selection to split.');
						const main = view.state.selection.main;
						return { path: scenePath, surface: 'stack', text: view.state.doc.toString(), position: main.empty ? position ?? main.head : main.from };
					});
				}
				const selection = view.state.selection.main;
				const selectionText = view.state.doc.sliceString(selection.from, selection.to);
				if (selectionText.trim() && scenePath) {
					const sceneFile = plugin.app.vault.getAbstractFileByPath(scenePath);
					if (sceneFile instanceof TFile) {
						const target = manuscriptWritingSelectionTarget(view, () => plugin.analysis.ownsEditor(view, true, scenePath));
						plugin.addLoreMenuItem(menu, sceneFile, selectionText, 'manuscript-stack-view', target);
						plugin.addTimelineEventMenuItem(menu, sceneFile, selectionText, 'manuscript-stack-view', target);
					}
					hasItems = true;
					menu.addItem(item => item.setTitle('Add comment').setIcon('message-square').onClick(async () => {
						plugin.comments.captureSelectionFromEditor(scenePath, selection.from, selection.to, selectionText);
						if (await plugin.comments.createFromSelection()) await plugin.openCommentsPanel();
					}));
					plugin.addLookupMenuItems(menu, selectionText);
				}
				if (scenePath && addInsertTemplateMenuItem(menu, plugin.app, view, scenePath, position)) hasItems = true;
				const promiseScene = scenePath ? plugin.app.vault.getAbstractFileByPath(scenePath) : null;
				if (promiseScene instanceof TFile && plugin.addPromiseMenuItems(menu, promiseScene,
					() => plugin.analysis.ownsEditor(view, true, scenePath), () => view.focus())) hasItems = true;
				if (plugin.states.wordWatcher) {
					const pos = view.posAtCoords({ x: event.clientX, y: event.clientY });
					let word: string | null = null;
					if (pos !== null) {
						const line = view.state.doc.lineAt(pos);
						word = adverbAtPosition(line.text, pos - line.from);
					}
					word ??= adverbAtPosition('', 0, selectionText);
					if (word && !isIgnoredAdverb(word, plugin.settings.adverbExceptions, plugin.settings.forbiddenWords)) {
						hasItems = true;
						menu.addItem(item => item.setTitle(`Ignore adverb: "${word}"`).setIcon('eye-off').onClick(async () => {
							if (await persistAdverbException(plugin, word)) {
								new Notice(`"${word}" added to adverb exceptions.`);
							}
						}));
					}
				}
				if (!hasItems) return false;
				menu.showAtMouseEvent(event);
				event.preventDefault();
				return true;
			}
		})
    ];
}
