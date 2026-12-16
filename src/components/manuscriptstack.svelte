<!-- src/components/manuscriptstack.svelte -->
<!-- src/components/manuscriptstack.svelte -->
<script lang="typescript">
    import { App, Notice, TFile } from 'obsidian';
    import { getContext, onMount } from 'svelte';
    import { get } from 'svelte/store';
    import {
        activeNotePathStore,
        clearStackSceneFailure,
        currentlySelectedNodes,
        stackSceneFailures,
        stackTextBuffers,
        subscribeStackTextBufferEvents,
    } from '../core/store';
    import { ManuscriptMetrics, activeWordCountLabel } from '../manuscript/manuscript-metrics';
    import {
        ManuscriptNavigationCoordinator,
        type BoundaryNavigationDirection,
        type SceneNavigationIntent,
        type SceneNavigationTarget,
        type SceneRange,
        type StackRevealResult,
    } from '../manuscript/manuscript-navigation';
    import type { Text } from '@codemirror/state';
    import { manuscriptWhitespaceDestination } from '../manuscript/editor/manuscript-whitespace';
    import {
        ManuscriptFindSession,
        type ManuscriptFindTarget,
        type ManuscriptFindTargetHandle,
    } from '../manuscript/manuscript-find';
    import { WorkerRegexSearch } from '../manuscript/replace/regex-search-runner';
    import MinimalEditor from './minimaleditor.svelte';
    import { requestWindowFrame } from '../shared/window-frame';

    const app = getContext('obsidian-app') as App;
    const metrics = new ManuscriptMetrics();

    let activePaths = $state<string[]>([]);
    let focusedPath = '';
    let loadedScenes = $state(0);
    let unavailableScenes = $state(0);
    /** Scenes whose editor failed to start, with the reason; each keeps its ordered slot with Retry and Open note. */
    let failures = $state<ReadonlyMap<string, string>>(new Map());
    /** Per-scene editor generation: Retry remounts only that scene's editor through the ordinary lifecycle. */
    let attempts = $state<Record<string, number>>({});
    let cancelMetricFrame: (() => void) | null = null;
    const navigation = new ManuscriptNavigationCoordinator(() => activePaths, path => failures.has(path));
    const find = new ManuscriptFindSession(
        () => activePaths,
        () => focusedPath,
        path => activeNotePathStore.set(path),
        // Regular expressions run only in a terminable worker, created when the first one is searched.
        new WorkerRegexSearch(),
        path => failures.has(path),
    );

    /** Open this exact scene again: clear its failure and give it a fresh editor; every other editor is untouched. */
    function retryScene(path: string): void {
        if (!activePaths.includes(path) || !failures.has(path)) return;
        clearStackSceneFailure(path);
        attempts = { ...attempts, [path]: (attempts[path] ?? 0) + 1 };
    }

    /** Open the failed scene's own note (this path, never a same-named one) in a new tab. */
    function openSceneNote(path: string): void {
        const file = app.vault.getAbstractFileByPath(path);
        if (!(file instanceof TFile)) { new Notice('There is no note at this path any more.'); return; }
        void app.workspace.getLeaf('tab').openFile(file).catch((error: unknown) => {
            new Notice(`Could not open ${path}: ${error instanceof Error ? error.message : String(error)}`);
        });
    }

    /** Reveal a range of a stacked scene (comment navigation); see `ManuscriptNavigationCoordinator.reveal`. */
    export function revealRange(path: string, resolve: (doc: Text) => SceneRange | null): StackRevealResult {
        return activePaths.includes(path) ? navigation.reveal(path, resolve) : 'unstacked';
    }

    /** The view hands this to its Find bar when Obsidian's Find command runs. */
    export function getFindSession(): ManuscriptFindSession {
        return find;
    }

    let folderBoundaries = $derived(
        activePaths.map((path, index) => {
            if (index === activePaths.length - 1) return false;
            
            const nextPath = activePaths[index + 1] || '';
            
            // Split paths by slash and drop the actual filename segment at the end
            const currentSegments = path.split('/').filter(Boolean).slice(0, -1);
            const nextSegments = nextPath.split('/').filter(Boolean).slice(0, -1);
            
            // Re-join segments cleanly into a standard normalized string for exact comparison
            const currentFolderNormalized = currentSegments.join('/');
            const nextFolderNormalized = nextSegments.join('/');
            
            return currentFolderNormalized !== nextFolderNormalized;
        })
    );

    function samePaths(left: string[], right: string[]): boolean {
        return left.length === right.length && left.every((path, index) => path === right[index]);
    }

    function queueMetricRender(): void {
        if (cancelMetricFrame !== null) return;
        // The writer's window, so the loading count advances in a pop-out while the main window is minimized.
        cancelMetricFrame = requestWindowFrame(() => {
            cancelMetricFrame = null;
            renderMetrics();
        });
    }

    function renderMetrics(): void {
        const snapshot = metrics.snapshot(focusedPath);
        loadedScenes = snapshot.loadedScenes;
        unavailableScenes = snapshot.unavailableScenes;
        const statusBarEl = (window as any).scriveningsStatusBarEl;
        if (!statusBarEl) return;
        let singleNoteString = '';
        if (snapshot.activePath) {
            const fileName = snapshot.activePath.split('/').pop()?.replace(/\.md$/, '') || 'Active Scene';
            // An unavailable active scene has no count; never show it as an empty one.
            singleNoteString = failures.has(snapshot.activePath)
                ? `Unavailable ("${fileName}") | `
                : `${activeWordCountLabel(snapshot.active.words, snapshot.selectedWords)} words, ${snapshot.active.characters.toLocaleString()} characters ("${fileName}") | `;
        }
        const missing = snapshot.unavailableScenes
            ? `, ${snapshot.unavailableScenes.toLocaleString()} ${snapshot.unavailableScenes === 1 ? 'scene' : 'scenes'} unavailable` : '';
        statusBarEl.setText(`${singleNoteString}${snapshot.combined.words.toLocaleString()} words, ${snapshot.combined.characters.toLocaleString()} characters (Combined Manuscript${missing})`);
    }

    onMount(() => {
        const unsubscribeSelection = currentlySelectedNodes.subscribe((list: string[]) => {
            const next = list ?? [];
            if (samePaths(activePaths, next)) return;
            activePaths = [...next];
            navigation.selectionChanged();
            find.selectionChanged();
            metrics.setPaths(activePaths, get(stackTextBuffers));
            if (!activePaths.includes(focusedPath)) activeNotePathStore.set(activePaths[0] ?? '');
            queueMetricRender();
        });
        const unsubscribeBuffers = subscribeStackTextBufferEvents(event => {
            if (event.type === 'replace') metrics.setPaths(activePaths, event.buffers);
            else if (event.type === 'remove') { if (!metrics.remove(event.path)) return; }
            else if (!metrics.update(event.path, event.text)) return;
            queueMetricRender();
        });
        const unsubscribeFailures = stackSceneFailures.subscribe(next => {
            if (next === failures) return;
            failures = next;
            // A pending boundary move into a scene that just failed is dropped rather than left waiting.
            navigation.selectionChanged();
            metrics.setUnavailable(new Set(next.keys()));
            find.availabilityChanged();
            queueMetricRender();
        });
        const unsubscribeFocus = activeNotePathStore.subscribe(path => {
            focusedPath = path;
            navigation.activePathChanged(path);
            queueMetricRender();
        });

        return () => {
            unsubscribeSelection();
            unsubscribeBuffers();
            unsubscribeFailures();
            unsubscribeFocus();
            cancelMetricFrame?.();
            cancelMetricFrame = null;
            navigation.dispose();
            find.dispose();
        };
    });

    function requestBoundaryNavigation(
        sourcePath: string,
        direction: BoundaryNavigationDirection,
        intent: SceneNavigationIntent,
    ): boolean {
        return navigation.request(sourcePath, direction, intent);
    }

    function registerNavigationTarget(path: string, target: SceneNavigationTarget): () => void {
        return navigation.registerTarget(path, target);
    }

    function registerFindTarget(path: string, target: ManuscriptFindTarget): ManuscriptFindTargetHandle {
        return find.registerTarget(path, target);
    }

    /** An editor reports when its selection becomes, stays or stops being non-empty. */
    function selectionChanged(path: string, read: (() => string) | null): void {
        if (metrics.setSelection(path, read)) queueMetricRender();
    }

    function cancelPendingNavigation(sourcePath: string): void {
        navigation.cancelPendingFromSource(sourcePath);
    }

    function handleStackWhitespaceMouseDown(event: MouseEvent): void {
        if (event.button !== 0 || event.shiftKey || event.altKey || event.ctrlKey || event.metaKey) return;
        const target = event.target as Element | null;
        const stack = event.currentTarget as HTMLElement | null;
        if (!target || !stack || target.closest('.cm-editor, .scrivenings-dashed-divider, .scrivenings-loading-state, .saga-stack-scene-failure, button, input, textarea, select, a, [contenteditable="true"]')) return;
        const stackRect = stack.getBoundingClientRect();
        const scrollbarWidth = Math.max(0, stack.offsetWidth - stack.clientWidth);
        if (scrollbarWidth && event.clientX >= stackRect.right - scrollbarWidth) return;
        const rows = Array.from(stack.querySelectorAll<HTMLElement>(':scope > .scrivenings-editor-row'));
        const scenes = rows.flatMap((row, index) => {
            const path = activePaths[index];
            if (!path) return [];
            const bounds = row.getBoundingClientRect();
            return [{ path, top: bounds.top, bottom: bounds.bottom }];
        });
        const dividers = Array.from(stack.querySelectorAll<HTMLElement>(':scope > .scrivenings-dashed-divider'))
            .map(divider => {
                const bounds = divider.getBoundingClientRect();
                return { top: bounds.top, bottom: bounds.bottom };
            });
        const destination = manuscriptWhitespaceDestination(event.clientY, scenes, dividers);
        if (!destination || !navigation.activate(destination.path, {
            edge: destination.edge,
            column: destination.edge === 'first' ? 0 : 'end',
        })) return;
        event.preventDefault();
    }

    const EditorProxy = (MinimalEditor as any).default || MinimalEditor;
</script>

<!-- src/components/manuscriptstack.svelte -> Template Area -->
<div class="scrivenings-stack-container">
    {#if !activePaths || activePaths.length === 0}
        <div class="scrivenings-empty-state">
            <p>No scenes selected. Click a folder inside the Binder panel sidebar to open a multi-scene manuscript stack.</p>
        </div>
    {:else}
        {#if loadedScenes + unavailableScenes < activePaths.length}
            <div class="scrivenings-loading-state" role="status" aria-live="polite">
                Loading manuscript… {loadedScenes.toLocaleString()} / {activePaths.length.toLocaleString()} scenes{#if unavailableScenes} · {unavailableScenes.toLocaleString()} could not be opened{/if}
            </div>
        {:else if unavailableScenes}
            <!-- The strip stays while a scene is unavailable, so completion is never shown for a partial manuscript. -->
            <div class="scrivenings-loading-state is-incomplete" role="status" aria-live="polite">
                {loadedScenes.toLocaleString()} of {activePaths.length.toLocaleString()} scenes open · {unavailableScenes.toLocaleString()} could not be opened
            </div>
        {/if}
        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="scrivenings-scrollable-stack" onmousedown={handleStackWhitespaceMouseDown}>
            {#each activePaths as path, index (path)}
                <div class="scrivenings-editor-row" class:is-unavailable={failures.has(path)}>
                    {#if failures.has(path)}
                        <div class="saga-stack-scene-failure" role="group" aria-label={`Unavailable scene: ${path}`}>
                            <div class="saga-stack-scene-failure-title">This scene could not be opened</div>
                            <div class="saga-stack-scene-failure-path">{path}</div>
                            <div class="saga-stack-scene-failure-reason">{failures.get(path)}</div>
                            <div class="saga-stack-scene-failure-actions">
                                <button type="button" onclick={() => retryScene(path)}>Retry</button>
                                <button type="button" onclick={() => openSceneNote(path)}>Open note</button>
                            </div>
                        </div>
                    {/if}
                    {#key attempts[path] ?? 0}
                        <EditorProxy
                            {app}
                            filePath={path}
                            {requestBoundaryNavigation}
                            {registerNavigationTarget}
                            {registerFindTarget}
                            {cancelPendingNavigation}
                            {selectionChanged}
                            isLastScene={index === activePaths.length - 1}
                        />
                    {/key}
                </div>
                
                {#if index < activePaths.length - 1}
                    <!-- 
                      DYNAMIC DIVIDER HOOK:
                      Combines a conditional Svelte class definition with an explicit layout fallback
                    -->
                    <div 
                        class="scrivenings-dashed-divider" 
                        class:is-folder-boundary={folderBoundaries[index]}
                        style={folderBoundaries[index] ? 'height: 4px !important; opacity: 0.95 !important;' : ''}
                        aria-hidden="true"
                    ></div>
                {/if}
            {/each}
        </div>
    {/if}
</div>

<style>
    :global(.scrivenings-stack-container) {
        width: 100% !important;
        height: 100% !important;
        display: flex !important;
        flex-direction: column !important;
        overflow: hidden !important;
        flex: 1 !important;
        background-color: var(--background-primary) !important;
    }

    :global(.scrivenings-scrollable-stack) {
        flex: 1 !important;
        width: 100% !important;
        height: 100% !important;
        overflow-x: hidden !important;
        overflow-y: auto !important; 
        box-sizing: border-box;
        padding: var(--file-margins, 2rem 2rem) !important;
    }

    :global(.scrivenings-loading-state) {
        flex: 0 0 auto;
        padding: 0.5rem 1rem;
        color: var(--text-muted);
        background: var(--background-secondary);
        border-bottom: 1px solid var(--background-modifier-border);
        font-family: var(--font-interface);
        font-size: var(--font-ui-small);
        text-align: center;
    }

    :global(.scrivenings-editor-row) {
        display: block;
        width: 100% !important;
        box-sizing: border-box !important;
    }

    /* A failed scene keeps its ordered slot: readable, with its exact path and its own recovery actions. */
    :global(.saga-stack-scene-failure) {
        max-width: var(--saga-manuscript-width, 1050px);
        margin: 0 auto;
        padding: var(--size-4-3) var(--size-4-4);
        border: 1px solid var(--background-modifier-border);
        border-left: 3px solid var(--text-error);
        border-radius: var(--radius-m);
        background: var(--background-secondary);
        font-family: var(--font-interface);
        font-size: var(--font-ui-small);
        color: var(--text-normal);
        box-sizing: border-box;
    }
    :global(.saga-stack-scene-failure-title) { font-weight: var(--font-semibold); }
    :global(.saga-stack-scene-failure-path),
    :global(.saga-stack-scene-failure-reason) {
        margin-top: var(--size-4-1);
        color: var(--text-muted);
        overflow-wrap: anywhere;
    }
    :global(.saga-stack-scene-failure-path) { font-family: var(--font-monospace); font-size: var(--font-ui-smaller); }
    :global(.saga-stack-scene-failure-actions) {
        display: flex;
        flex-wrap: wrap;
        gap: var(--size-4-2);
        margin-top: var(--size-4-2);
    }

    :global(.scrivenings-dashed-divider) {
        display: block;
        height: 1px;
        max-width: var(--saga-manuscript-width, 1050px) !important;
        margin: 3rem auto !important;
        border: none !important;
        background-image: linear-gradient(to right, var(--background-modifier-border) 70%, transparent 30%) !important;
        background-size: 16px 1px;
        background-repeat: repeat-x;
        opacity: 0.5;
    }

    /* Enhanced style profile activated exclusively at structural folder boundaries */
    :global(.scrivenings-dashed-divider.is-folder-boundary) {
        height: 4px !important; 
        opacity: 0.95 !important;
        background: linear-gradient(to right, var(--text-accent, var(--interactive-accent)) 60%, transparent 40%) !important;
        background-size: 12px 4px !important;
        background-repeat: repeat-x !important;
    }

    :global(.scrivenings-empty-state) {
        display: flex;
        align-items: center;
        justify-content: center;
        flex: 1;
        padding: 2rem;
        color: var(--text-muted);
        text-align: center;
        font-family: var(--font-interface);
        font-size: 0.9rem;
    }
</style>
