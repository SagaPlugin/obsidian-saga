<!-- src/components/minimaleditor.svelte -->
<script lang="typescript">
    import { onMount, onDestroy, getContext } from 'svelte';
    import { App, TFile } from 'obsidian';
    
    import { EditorView, keymap, drawSelection, dropCursor, Decoration, DecorationSet, ViewPlugin, ViewUpdate } from '@codemirror/view';
    import { EditorSelection, EditorState, Annotation, RangeSet, Transaction } from '@codemirror/state';
    import { recoveryOf } from '../snapshots/review/recovery-provenance';
    import { cursorLineDown, cursorLineUp, historyKeymap } from '@codemirror/commands';
    import { manuscriptHistory } from '../manuscript/editor/structural-history';
    import { manuscriptLinkBoundaryIntent, manuscriptLinkDecorations, manuscriptLinks, removePendingEmptyLinks } from '../manuscript/editor/manuscript-links';
    import { removePendingInertMarkers } from '../manuscript/editor/link-exclusion-markers';
    import { harperManuscriptExtension } from '../manuscript/editor/harper-compatibility';
    import { htmlMarkupRanges, manuscriptHtmlExtension } from '../manuscript/editor/manuscript-html';
    import { highlightSyntax } from '../shared/markdown-highlight';
    import { syntaxHighlighting, defaultHighlightStyle, syntaxTree } from '@codemirror/language';
    import { markdown, markdownLanguage } from '@codemirror/lang-markdown';
    import { languages } from '@codemirror/language-data';
    import { activeNotePathStore, clearStackSceneFailure, markStackSceneFailed, updateStackTextBuffer } from '../core/store';

    import type SagaPlugin from '../main';
    import type { SceneDocument } from '../manuscript/scene-documents';
    import type {
        BoundaryNavigationDirection,
        SceneNavigationIntent,
        SceneNavigationTarget,
        SceneRange,
    } from '../manuscript/manuscript-navigation';
    import type { Text } from '@codemirror/state';
    import {
        boundaryNavigationIntent,
        destinationPosition,
        horizontalBoundaryNavigationIntent,
    } from '../manuscript/manuscript-navigation';
    import { writingAnalysisExtension } from '../manuscript/editor/engine';
    import { exitFormattedSection } from '../manuscript/editor/formatting-actions';
    import { historyMarkerEditorExtension } from '../lore/history/ui/lore-history-marker-editor';
    import { refreshHemingwayLayoutEffect } from '../manuscript/editor/hemingway-mode';
    import { manuscriptEditorTheme, manuscriptWhitespaceExtension } from '../manuscript/editor/manuscript-whitespace';
    import { manuscriptVerticalNavigation } from '../manuscript/editor/manuscript-vertical-navigation';
    import {
        findHighlightTransaction,
        manuscriptFindExtension,
        revealFindMatch,
        revealStackRange,
        type ManuscriptFindTarget,
        type ManuscriptFindTargetHandle,
    } from '../manuscript/manuscript-find';
    const plugin = getContext<SagaPlugin>('saga-plugin');
    const externalChange = Annotation.define<boolean>();
    let documentSession: SceneDocument | undefined;
    let unsubscribeDocument: (() => void) | undefined;
    let unregisterNavigationTarget: (() => void) | undefined;
    let findHandle: ManuscriptFindTargetHandle | undefined;
    let destroyed = false;
    const loadController = new AbortController();

    let { 
        app,
        filePath,
        requestBoundaryNavigation,
        registerNavigationTarget,
        registerFindTarget,
        cancelPendingNavigation,
        selectionChanged,
        isLastScene,
    }: { 
        app: App;
        filePath: string;
        requestBoundaryNavigation: (
            sourcePath: string,
            direction: BoundaryNavigationDirection,
            intent: SceneNavigationIntent,
        ) => boolean;
        registerNavigationTarget: (path: string, target: SceneNavigationTarget) => () => void;
        registerFindTarget: (path: string, target: ManuscriptFindTarget) => ManuscriptFindTargetHandle;
        cancelPendingNavigation: (sourcePath: string) => void;
        selectionChanged: (path: string, read: (() => string) | null) => void;
        isLastScene: boolean;
    } = $props();

    let editorElement!: HTMLDivElement; // Bound by Svelte before onMount runs.
    let view: EditorView | null = null;
    let fileInstance: TFile | null = null;
    let hasSelectedText = false;

    /** Selected text of every non-empty range, read when the status bar renders. */
    function selectedText(): string {
        if (!view) return '';
        const state = view.state;
        return state.selection.ranges.filter(range => !range.empty).map(range => state.sliceDoc(range.from, range.to)).join('\n');
    }

    /** Report only while text is selected, and once when it stops; plain caret movement and typing stay free. */
    function reportSelection(state: EditorState): void {
        const selected = state.selection.ranges.some(range => !range.empty);
        if (!selected && !hasSelectedText) return;
        hasSelectedText = selected;
        selectionChanged(filePath, selected ? selectedText : null);
    }

    $effect(() => {
        isLastScene;
        view?.dispatch({ effects: refreshHemingwayLayoutEffect.of() });
    });

    function getFile(): TFile | null {
        if (!fileInstance || fileInstance.path !== filePath) {
            const abstractFile = app.vault.getAbstractFileByPath(filePath);
            if (abstractFile instanceof TFile) {
                fileInstance = abstractFile;
            } else {
                fileInstance = null;
            }
        }
        return fileInstance;
    }

    function applyNavigation(intent: SceneNavigationIntent): boolean {
        if (!view || destroyed) return false;
        if ('goalColumn' in intent) {
            const navigation = view.plugin(manuscriptVerticalNavigation);
            if (!navigation) return false;
            navigation.apply(intent);
            return true;
        }
        const position = destinationPosition(view.state.doc, intent);
        const selection = EditorSelection.cursor(position);
        view.focus();
        view.dispatch({
            selection,
            effects: EditorView.scrollIntoView(selection, { y: 'nearest' }),
        });
        return true;
    }

    function revealRange(resolve: (doc: Text) => SceneRange | null): boolean {
        if (!view || destroyed) return false;
        const range = resolve(view.state.doc);
        if (!range) return false;
        const target = view;
        target.focus();
        target.dispatch({ selection: EditorSelection.single(range.from, range.to) });
        const main = () => target.state.selection.main;
        revealStackRange(target, editorElement.closest<HTMLElement>('.scrivenings-scrollable-stack'), range,
            () => main().from === range.from && main().to === range.to);
        return true;
    }

    function navigateAcrossBoundary(targetView: EditorView, direction: BoundaryNavigationDirection): boolean {
        const intent = direction === 'up' || direction === 'down'
            ? boundaryNavigationIntent(targetView, direction)
            : horizontalBoundaryNavigationIntent(targetView, direction) ?? manuscriptLinkBoundaryIntent(targetView, direction);
        if (intent && requestBoundaryNavigation(filePath, direction, intent)) return true;
        // Use CodeMirror's pixel goal throughout a plain single-caret vertical
        // sequence. Browser movement discards it after a clamped short row.
        const selection = targetView.state.selection;
        return selection.ranges.length === 1 && selection.main.empty
            && (direction === 'up' ? cursorLineUp(targetView) : direction === 'down' ? cursorLineDown(targetView) : false);
    }

    const boundaryNavigationKeymap = keymap.of([
        {
            key: 'ArrowUp',
            run: (targetView: EditorView) => navigateAcrossBoundary(targetView, 'up'),
        },
        {
            key: 'ArrowDown',
            run: (targetView: EditorView) => navigateAcrossBoundary(targetView, 'down'),
        },
        {
            key: 'ArrowLeft',
            run: (targetView: EditorView) => navigateAcrossBoundary(targetView, 'left'),
        },
        {
            key: 'ArrowRight',
            run: (targetView: EditorView) => navigateAcrossBoundary(targetView, 'right'),
        }
    ]);

    onMount(() => {
        void initializeEditor().catch(error => {
            unregisterNavigationTarget?.();
            unregisterNavigationTarget = undefined;
            findHandle?.dispose();
            findHandle = undefined;
            // Release this editor's hold on the session exactly once; one with other subscribers or unsaved text stays open.
            if (unsubscribeDocument) unsubscribeDocument();
            else if (documentSession) documentSession.subscribe(() => {})();
            unsubscribeDocument = undefined;
            documentSession = undefined;
            view?.destroy();
            view = null;
            // A superseded editor (destroyed or cancelled) reports nothing. A failed one publishes no text, never
            // an empty buffer: the scene reads as unavailable to analysis, metrics and Find, and its row offers Retry.
            if (!destroyed && (!(error instanceof Error) || error.name !== 'AbortError')) {
                markStackSceneFailed(filePath, error instanceof Error && error.message ? error.message : String(error));
                console.error('Saga: could not open scene', error);
            }
        });
    });

    async function initializeEditor() {
        const file = getFile();
        if (!file) throw new Error('There is no note at this path.');
        documentSession = await plugin.documents.open(file, loadController.signal);
        if (destroyed) {
            const release = documentSession.subscribe(() => {});
            release();
            return;
        }
        const bodyContent = documentSession.text;

        updateStackTextBuffer(filePath, bodyContent);

        const updateListener = EditorView.updateListener.of((update) => {
            if (update.selectionSet || update.docChanged) cancelPendingNavigation(filePath);
            if (update.docChanged) findHandle?.docChanged(update.changes);
            if (update.selectionSet) findHandle?.selectionChanged();
            if (update.selectionSet || update.docChanged) reportSelection(update.state);
            if (update.docChanged) {
                const currentText = update.state.doc.toString();
                
                updateStackTextBuffer(filePath, currentText);
                
                // An explicit snapshot recovery (or its undo/redo) is passed on as such, so other stacks of this scene
                // map it through their history without making it an undoable entry of their own (docs/architecture.md › Stack review, Recovery).
                if (!update.transactions.some(transaction => transaction.annotation(externalChange)))
                    documentSession?.edit(currentText, update.transactions.some(transaction => recoveryOf(transaction)) ? 'recovery' : undefined);
            }
            
            if (update.focusChanged && view?.hasFocus) {
                activeNotePathStore.set(filePath);
            } else if (update.focusChanged) {
                cancelPendingNavigation(filePath);
            }
        });

        // NATIVE SYNTAX DECORATION: Collapse punctuation nodes cleanly
        const hiddenMark = Decoration.mark({
            attributes: { style: "display:none!important;font-size:0px!important;position:absolute!important;visibility:hidden!important;" }
        });

        const highlightMark = Decoration.mark({ class: 'saga-manuscript-highlight' });

        // src/components/minimaleditor.svelte -> Inside onMount()
        const syntaxHiderPlugin = ViewPlugin.fromClass(class {
            decorations: DecorationSet;
            constructor(view: EditorView) { this.decorations = this.getDeco(view); }
            update(update: ViewUpdate) { 
                // Force updates if doc changed, viewport shifted, or selection/cursor moved
                if (update.docChanged || update.viewportChanged || update.selectionSet) {
                    this.decorations = this.getDeco(update.view); 
                }
            }
            
            getDeco(view: EditorView) {
                const builder: any[] = [];
                const currentTree = syntaxTree(view.state);
                
                // Track all active cursor positions (ranges) to calculate proximity
                const selectionRanges = view.state.selection.ranges;

                // Helper to check if a specific span of text is touching a cursor caret
                const isCursorNear = (from: number, to: number) => {
                    return selectionRanges.some(range => {
                        // Returns true if the cursor is inside the token, or exactly 1 character away
                        return (range.head >= from - 1 && range.head <= to + 1);
                    });
                };

                // Standard hidden marker styling used ONLY when the cursor is away
                const hiddenMark = Decoration.mark({
                    attributes: { style: "display:none!important;font-size:0px!important;position:absolute!important;visibility:hidden!important;" }
                });

                for (const { from, to } of view.visibleRanges) {
                    currentTree.iterate({
                        from,
                        to,
                        enter(node: any) {
                            const type = node.type.name;
                            
                            // 1. Handle standard Emphasis elements (*italic* or _italic_)
                            if (type === "Emphasis") {
                                const txt = view.state.doc.sliceString(node.from, node.to);
                                const marker = txt.startsWith('_') ? '_' : '*';
                                if (txt.length > marker.length * 2) {
                                    // Only hide if the cursor isn't actively working nearby
                                    if (!isCursorNear(node.from, node.to)) {
                                        builder.push(hiddenMark.range(node.from, node.from + marker.length));
                                        builder.push(hiddenMark.range(node.to - marker.length, node.to));
                                    }
                                }
                            }
                            
                            // 2. Handle Strong Emphasis elements (**bold** or __bold__)
                            else if (type === "StrongEmphasis") {
                                const txt = view.state.doc.sliceString(node.from, node.to);
                                // Strong emphasis owns exactly two; in ***word* more** the third belongs to the emphasis inside it.
                                const marker = txt.startsWith('__') ? '__' : '**';
                                if (txt.length > marker.length * 2) {
                                    if (!isCursorNear(node.from, node.to)) {
                                        builder.push(hiddenMark.range(node.from, node.from + marker.length));
                                        builder.push(hiddenMark.range(node.to - marker.length, node.to));
                                    }
                                }
                            }
                            
                            // 3. Handle Obsidian Strikethrough (~~strikethrough~~)
                            else if (type === "Strikethrough") {
                                if (node.to - node.from > 4) {
                                    if (!isCursorNear(node.from, node.to)) {
                                        builder.push(hiddenMark.range(node.from, node.from + 2));
                                        builder.push(hiddenMark.range(node.to - 2, node.to));
                                    }
                                }
                            }

                            // 4. Show Obsidian highlights (==highlight==)
                            else if (type === "Highlight") {
                                builder.push(highlightMark.range(node.from, node.to));
                                if (!isCursorNear(node.from, node.to)) {
                                    builder.push(hiddenMark.range(node.from, node.from + 2));
                                    builder.push(hiddenMark.range(node.to - 2, node.to));
                                }
                            }
                        }
                    });


                }
                
                builder.sort((a, b) => a.from - b.from);
                return Decoration.set(builder, true);
            }
        }, { decorations: v => v.decorations });

        const state = EditorState.create({
            doc: bodyContent,
            extensions: [
                manuscriptWhitespaceExtension(),
                manuscriptVerticalNavigation,
                harperManuscriptExtension,
                writingAnalysisExtension(plugin, true, filePath, () => isLastScene),
                historyMarkerEditorExtension(transaction => transaction.annotation(externalChange) === true),
                manuscriptHistory,
                drawSelection(),
                dropCursor(),
                boundaryNavigationKeymap,
                keymap.of([{ key: 'Tab', run: exitFormattedSection }]),
                keymap.of(historyKeymap),
                updateListener,
                EditorView.lineWrapping,
                markdown({ base: markdownLanguage, codeLanguages: languages, extensions: highlightSyntax }),
                syntaxHighlighting(defaultHighlightStyle),
                syntaxHiderPlugin,
                manuscriptLinks,
                manuscriptHtmlExtension(app, () => filePath),
                manuscriptFindExtension(),
                manuscriptEditorTheme
            ]
        });

        // The editor's own window (a pop-out included), never the main-window fallback CodeMirror would otherwise use.
        view = new EditorView({ state, parent: editorElement, root: editorElement.ownerDocument });
        unregisterNavigationTarget = registerNavigationTarget(filePath, { applyNavigation, revealRange });
        const findView = view;
        findHandle = registerFindTarget(filePath, {
            doc: () => findView.state.doc,
            selection: () => ({ from: findView.state.selection.main.from, to: findView.state.selection.main.to }),
            hidden: () => RangeSet.join([findView.state.field(manuscriptLinkDecorations), htmlMarkupRanges(findView.state)]),
            highlight: (ranges, reveal) => {
                if (destroyed) return;
                findView.dispatch(findHighlightTransaction(ranges));
                if (reveal) revealFindMatch(findView, editorElement.closest<HTMLElement>('.scrivenings-scrollable-stack'), reveal);
            },
            focus: selection => {
                if (destroyed) return;
                findView.focus();
                if (!selection) return;
                const range = EditorSelection.single(selection.from, selection.to);
                findView.dispatch({ selection: range, effects: EditorView.scrollIntoView(range.main, { y: 'nearest' }) });
            },
            // Replacement dispatches through this exact editor, so comments, history, Writing History and saving apply.
            editor: () => destroyed ? null : findView,
        });
        unsubscribeDocument = documentSession.subscribe((text, origin) => {
            if (!view || destroyed) return;
            const previous = view.state.doc.toString();
            if (previous === text) return;
            // A minimal replacement lets CodeMirror map the selection through external edits.
            let from = 0;
            while (from < previous.length && from < text.length && previous[from] === text[from]) from++;
            let oldEnd = previous.length, newEnd = text.length;
            while (oldEnd > from && newEnd > from && previous[oldEnd - 1] === text[newEnd - 1]) { oldEnd--; newEnd--; }
            view.dispatch({ changes: { from, to: oldEnd, insert: text.slice(from, newEnd) },
                annotations: origin === 'recovery' ? [externalChange.of(true), Transaction.addToHistory.of(false)] : externalChange.of(true) });
        });
        clearStackSceneFailure(filePath);
        if (view.hasFocus) {
            activeNotePathStore.set(filePath);
        }
    }

    onDestroy(() => {
        // A destroyed editor stays idle, so its emptied links and inert kept-unlinked markers are removed now, while its
        // scene session still receives the edit, rather than left as invisible markup.
        if (view && !destroyed) { removePendingEmptyLinks(view); removePendingInertMarkers(view); }
        destroyed = true;
        if (hasSelectedText) selectionChanged(filePath, null);
        loadController.abort();
        unregisterNavigationTarget?.();
        findHandle?.dispose();
        findHandle = undefined;
        unsubscribeDocument?.();
        if (view) view.destroy();
    });
</script>

<div class="scrivenings-minimal-editor-wrapper">
    <div class="scrivenings-cm6-container cm-sizer" bind:this={editorElement}></div>
</div>

<style>
    :global(.scrivenings-minimal-editor-wrapper) { 
        display: flex; 
        flex-direction: column; 
        width: 100% !important; 
        background-color: transparent !important; 
    }
    
    :global(.scrivenings-cm6-container) { 
        font-family: var(--font-text) !important; 
        font-size: inherit !important; 
        line-height: var(--line-height-normal) !important; 
        color: var(--text-normal) !important; 
        background-color: transparent !important; 
        width: 100% !important; 
    }

    /* FIXED: Targeting the precise internal child elements Obsidian utilizes to draw line vectors */
    :global(.scrivenings-minimal-editor-wrapper .cm-underline) { 
        text-decoration: none !important;
        border-bottom: none !important;
        box-shadow: none !important;
        display: inline !important; /* Prevents drawing standalone underlining blocks */
    }

    :global(.scrivenings-minimal-editor-wrapper .cm-link),
    :global(.scrivenings-minimal-editor-wrapper .cm-hmd-internal-link) { 
        text-decoration: none !important;
        border-bottom: none !important;
        box-shadow: none !important;
        --link-decoration: none !important;
        --link-decoration-hover: none !important;
    }

    /* Enforce parent wrapping on all global modifications to safeguard Obsidian's core windows */
    :global(.scrivenings-minimal-editor-wrapper .cm-editor) { 
        height: auto !important; 
        width: 100% !important; 
        background-color: transparent !important; 
    }
    
    :global(.scrivenings-minimal-editor-wrapper .cm-scroller) { 
        height: auto !important; 
        overflow: visible !important; 
        width: 100% !important; 
        display: block !important; 
    }
    
    :global(.scrivenings-minimal-editor-wrapper .cm-content) { 
        white-space: pre-wrap !important; 
        word-break: break-word !important; 
        padding: 0 !important; 
        color: var(--text-normal) !important; 
        width: 100% !important; 
    }
    
    :global(.scrivenings-minimal-editor-wrapper .cm-line) { 
        padding: 0 !important; 
        color: var(--text-normal) !important; 
        width: 100% !important; 
    }
    
    :global(.scrivenings-minimal-editor-wrapper .cm-editor.cm-focused .cm-cursor) { 
        border-left: 2px solid var(--interactive-accent, #2f81f7) !important; 
        animation: scrivenings-caret-blink 1.2s steps(1) infinite !important; 
    }
    
    @keyframes scrivenings-caret-blink { 
        0%, 100% { border-left-color: var(--interactive-accent, #2f81f7) !important; } 
        50% { border-left-color: transparent !important; } 
    }
</style>
