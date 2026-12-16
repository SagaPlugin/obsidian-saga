<script lang="typescript">
    import { onMount, onDestroy, getContext } from 'svelte'; 
    import { App, TFolder, TFile, type TAbstractFile, Menu, Modal, TextComponent, ButtonComponent, Setting, Notice, Platform, setIcon, setTooltip } from 'obsidian';
    import { folderCache, targetFolderPath, currentlySelectedNodes, selectedFolderPathStore, manuscriptManager, activeNotePathStore, updateFolderCacheForEvents, collectBinderScenes, binderLensScenes, narrativeLensStore, normalizedPath, type FolderCacheEvent, type NarrativeLensState } from '../core/store';
    import { narrativeLensSceneCount, narrativeLensVisibleRows } from '../binder/narrative-lens';
    import NarrativeLens from './narrativelens.svelte';
    import { activeChapterFolderPath, migrateBinderSelection, nextBinderSelection, orderBinderPaths, planBinderGroupMove, selectionModeForClick, topLevelBinderPaths } from '../binder/binder-selection';

    import type SagaPlugin from '../main';
    import { binderDropPosition, binderEdgeScrollSpeed, migrateCollapsedFolderPaths, onlyCollapsedFolderPaths, passedBinderDragThreshold } from '../binder/binder-drag';
    import { planBinderReorder } from '../binder/binder-items';
    import { openBinderRename } from '../binder/binder-rename';
    import { openBinderStatusMenu } from '../binder/binder-status-menu';
    import { openBinderCreate } from '../binder/binder-create';
    import { moveFolderToProjectTrash, moveSceneToProjectTrash } from '../planning/scenes/planning-scene-files';
    import { changeManuscriptStructure } from '../manuscript/manuscript-structure';
    import { quickHtmlDocument, resolveExportFolder } from '../manuscript/html-export';
    import { addFolderPathInput } from '../shared/folder-path-suggest';
    import { confirmAction } from '../shared/confirm-action';
    import { CreateSnapshotModal, RestoreSnapshotModal } from '../snapshots/snapshot-modals';
    import { containsPath, operationalFolderPaths } from '../snapshots/snapshot-paths';
    import { isDomInstance } from '../shared/dom-instance';
    import { binderSeriesProjects, PROJECT_CONFIGURATION_CHANGED_EVENT, type SagaProject } from '../core/projects';
    import { binderStatsLabel, binderStructureCounts, SceneWordCounter, splitCutWords } from '../binder/binder-project-stats';
    import { cutAncestor, cutPredicate, manuscriptCutAction, MANUSCRIPT_EXCLUSION_CHANGED, type ManuscriptExclusions } from '../manuscript/manuscript-exclusion';

    const app = getContext('obsidian-app') as App;
    const plugin = getContext<SagaPlugin>('saga-plugin');
    let snapshotBusy = $state(false);
    let pendingSnapshotRefresh = false;
    
    let activePath = $state('');
    let activeList = $state<string[]>([]);
    let cachedNodes = $state<any[]>([]);
    let seriesProjects = $state<SagaProject[]>([]);
    let activeProjectId = $state<string | null>(plugin.settings.activeProjectId);
    
    let selectedFolderPath = $state('');
    let activeNotePath = $state('');
    // The active Scene's folder, marked only while the stacked manuscript spans several folders.
    let activeChapterPath = $derived(activeChapterFolderPath(activeNotePath, activeList, activePath));

    // Transient Binder multi-selection. Only explicitly clicked rows; the manuscript
    // receives the derived Scene union through manuscriptManager.selectPaths.
    let binderSelection = $state<string[]>([]);
    let selectionAnchor: string | null = null;
    let manuscriptFollowsSelection = false;
    let multiSelected = $derived(new Set(binderSelection.length > 1 ? binderSelection : []));

    let draggingNodePath = $state<string | null>(null);
    // Top-level items of a multi-selection drag; empty for an ordinary single-item drag.
    let draggingGroupPaths = $state<string[]>([]);
    let dragOverNodePath = $state<string | null>(null);
    let binderTreeElement: HTMLDivElement;
    let dragScrollFrame: number | null = null;
    let dragScrollSpeed = 0;
    let dragTargetFrame: number | null = null;
    let dragPreviewElement: HTMLElement | null = null;
    let pointerListenersActive = false;
    /** The window a pointer gesture started in: a popped-out Binder has its own events, document and frames. */
    let dragWindow: Window = window;
    let hoveredTooltipRow: HTMLElement | null = null;
    let suppressNextClick = false;
    let suppressClickTimer: number | null = null;
    let pointerDrag: {
        path: string;
        pointerId: number;
        startX: number;
        startY: number;
        clientX: number;
        clientY: number;
        source: HTMLElement;
        cancelled: boolean;
    } | null = null;
    let structuralMutationDepth = 0;
    let beginStructuralMutation = () => { structuralMutationDepth++; };
    let endStructuralMutation = () => { structuralMutationDepth = Math.max(0, structuralMutationDepth - 1); };

    let dropPosition = $state<'top' | 'inside' | 'bottom'>('top');

    // Narrative lens: the applied filter lives in the shared store (owned by plugin.narrativeLens); the dialog is view state.
    let lens = $state<NarrativeLensState | null>(null);
    let lensOpen = $state(false);
    let lensButton = $state<HTMLButtonElement | null>(null);
    // Referenced in the script: TypeScript preprocessing (no verbatimModuleSyntax) drops imports used only in markup.
    const LensDialog = NarrativeLens;
    /** Rows a lens leaves visible (matching, revealed and stacked scenes with their folders); null without a lens. */
    let lensVisible = $derived.by(() => {
        const root = normalizedPath(activePath);
        if (!lens || !root || lens.root !== root) return null;
        return narrativeLensVisibleRows(cachedNodes, root, [...lens.matched, ...lens.revealed, ...activeList]);
    });
    let lensMatchedCount = $derived(lens && lensVisible ? narrativeLensSceneCount(cachedNodes, lens.matched) : 0);
    let sceneTotal = $derived(cachedNodes.reduce((count, node) => count + (node.isFolder ? 0 : 1), 0));
    /** Hover text of the lens pill and button: the count, then every condition and how they combine. */
    let lensSummary = $derived(lens && lensVisible
        ? `${lensMatchedCount} of ${sceneTotal} ${sceneTotal === 1 ? 'scene' : 'scenes'}: ${lens.chips.map(chip => chip.label).join(' · ')}${lens.chips.length > 1 ? ` (${lens.match === 'all' ? 'all' : 'any'} of)` : ''}`
        : '');

    function isNodeHiddenByLens(path: string): boolean {
        return lensVisible !== null && !lensVisible.has(path);
    }

    function isOutsideLens(path: string, isFolder: boolean): boolean {
        return lensVisible !== null && !isFolder && !(lens?.matched.has(path) ?? true);
    }

    function closeLens(focus: boolean): void {
        lensOpen = false;
        if (focus) lensButton?.focus();
    }

    // Project header: name and cover follow project configuration; counts derive from the Binder cache.
    let projectName = $state('');
    let coverSrc = $state<string | null>(null);
    let projectWords = $state<number | null>(null);
    /** Words of cut scenes, shown only in the word total's tooltip. */
    let cutWords = $state(0);
    const sceneWordCounter = new SceneWordCounter();
    let wordCountTimer: number | null = null;
    let wordCountGeneration = 0;
    // Direct cut marks (manuscript content exclusion); an item inside a marked folder is cut with it.
    let cutMarks = $state<ManuscriptExclusions>({ ...plugin.settings.excludedManuscriptPaths });
    let isCutPath = $derived(cutPredicate(cutMarks));
    let projectStats = $derived(binderStatsLabel(binderStructureCounts(cachedNodes, isCutPath), projectWords));

    /** The cut marker's tooltip: the item's own mark, or the marked folder it is cut with; null when active. */
    function cutTooltip(path: string): string | null {
        if (!path || path === activePath) return null;
        if (cutMarks[path] === true) return 'Cut from the manuscript';
        const ancestor = cutAncestor(cutMarks, path);
        return ancestor ? `Cut with ${ancestor.slice(ancestor.lastIndexOf('/') + 1).replace(/^\d+_+/, '')}` : null;
    }

    function refreshSeriesProjects(): void {
        seriesProjects = binderSeriesProjects(plugin.settings);
        activeProjectId = plugin.settings.activeProjectId;
        refreshProjectHeader();
    }

    function refreshProjectHeader(): void {
        const project = plugin.getActiveProject();
        projectName = project?.name ?? '';
        const cover = project ? plugin.getProjectCoverFile(project.id) : null;
        coverSrc = cover ? app.vault.getResourcePath(cover) : null;
    }

    function scheduleWordCount(delay = 600): void {
        if (wordCountTimer !== null) window.clearTimeout(wordCountTimer);
        wordCountTimer = window.setTimeout(() => { wordCountTimer = null; void countProjectWords(); }, delay);
    }

    /** Recounts from disk; unchanged Scenes come from the mtime/size cache, so a save re-reads one note. */
    async function countProjectWords(): Promise<void> {
        const generation = ++wordCountGeneration;
        const sources = cachedNodes.flatMap(node => {
            const file = node.isFolder ? null : app.vault.getAbstractFileByPath(node.path);
            return file instanceof TFile
                ? [{ path: file.path, mtime: file.stat.mtime, size: file.stat.size, read: () => app.vault.cachedRead(file) }]
                : [];
        });
        try {
            const counts = await sceneWordCounter.counts(sources, () => generation === wordCountGeneration);
            if (counts !== null && generation === wordCountGeneration) {
                // The manuscript total counts active scenes only; cut words appear in its tooltip.
                const split = splitCutWords(counts, isCutPath);
                projectWords = split.active;
                cutWords = split.cut;
            }
        } catch (error) {
            console.error('[Saga] Could not count project words for the Binder header.', error);
        }
    }

    interface BinderRowLayout {
        depth: number;
        topLevel: boolean;
        last: boolean;
        stripe: boolean;
        /** Top-level rows and folders at any depth, except a parent's first child, start with an inset divider. */
        divider: boolean;
        /** Depths of ancestors (self excluded) whose sibling list continues below this row. */
        guides: number[];
    }

    /** Depth, indent guides and scene striping for every cached row, derived in one pass. */
    let rowLayouts = $derived.by(() => {
        const baseDepth = activePath.split('/').filter(Boolean).length;
        const parentOf = (path: string) => path.slice(0, Math.max(0, path.lastIndexOf('/')));
        const lastChild = new Map<string, string>();
        const childIndex = new Map<string, number>();
        const siblingCounts = new Map<string, number>();
        // Guides, dividers and stripes follow the rows a lens leaves visible.
        const visible = lensVisible;
        const layoutNodes = visible ? cachedNodes.filter(node => visible.has(node.path)) : cachedNodes;
        for (const node of layoutNodes) {
            const parent = parentOf(node.path);
            lastChild.set(parent, node.path);
            const index = siblingCounts.get(parent) ?? 0;
            childIndex.set(node.path, index);
            siblingCounts.set(parent, index + 1);
        }
        const layouts = new Map<string, BinderRowLayout>();
        for (const node of layoutNodes) {
            const segments = node.path.split('/').filter(Boolean);
            const depth = Math.max(1, segments.length - baseDepth);
            const guides: number[] = [];
            for (let level = 2; level < depth; level++) {
                const ancestor = segments.slice(0, baseDepth + level).join('/');
                if (lastChild.get(parentOf(ancestor)) !== ancestor) guides.push(level);
            }
            const index = childIndex.get(node.path) ?? 0;
            layouts.set(node.path, {
                depth,
                topLevel: depth === 1,
                last: lastChild.get(parentOf(node.path)) === node.path,
                stripe: index % 2 === 1,
                divider: index > 0 && (depth === 1 || node.isFolder),
                guides,
            });
        }
        return layouts;
    });

    function activateSeriesProject(projectId: string): void {
        void plugin.activateBinderSeriesProject(projectId).catch(error => {
            new Notice(error instanceof Error && error.message ? error.message : 'Could not switch projects.');
        });
    }

    let collapsedFolders = $state<Record<string, boolean>>({ ...plugin.settings.collapsedFolders });
	let displayedStatusIds = $state<Record<string, string[]>>({ ...plugin.settings.itemStatuses });

	function statusesFor(path: string) {
		const ids = displayedStatusIds[path] ?? [];
		return plugin.settings.statusDefinitions.filter(status => ids.includes(status.id));
	}

	function lucideIcon(element: HTMLElement, icon: string) {
		element.empty();
		setIcon(element, icon as any);
		return { update(nextIcon: string) { element.empty(); setIcon(element, nextIcon as any); } };
	}

    function collapseIcon(element: HTMLElement, collapsed: boolean) {
        const render = (isCollapsed: boolean) => {
            element.empty();
            setIcon(element, isCollapsed ? 'chevron-right' : 'chevron-down');
        };
        render(collapsed);
        return { update: render };
    }

    function dismissBinderTitleTooltip(element = hoveredTooltipRow): void {
        if (!element) return;
        if (hoveredTooltipRow === element) hoveredTooltipRow = null;
        element.dispatchEvent(new MouseEvent('mouseleave'));
    }

    function binderTitleTooltip(element: HTMLElement, title: string) {
        const enter = () => { hoveredTooltipRow = element; };
        const leave = () => { if (hoveredTooltipRow === element) hoveredTooltipRow = null; };
        element.addEventListener('mouseenter', enter);
        element.addEventListener('mouseleave', leave);
        setTooltip(element, title, { placement: 'top', delay: 500 });
        return {
            update(nextTitle: string) { setTooltip(element, nextTitle, { placement: 'top', delay: 500 }); },
            destroy() {
                dismissBinderTitleTooltip(element);
                element.removeEventListener('mouseenter', enter);
                element.removeEventListener('mouseleave', leave);
                setTooltip(element, '');
            },
        };
    }

	/**
	 * Status choices for one item or for every explicitly selected Binder item.
	 * A folder's status never propagates to its descendants. For several items a
	 * status is checked only when all of them carry it; choosing it then removes
	 * it from all, otherwise adds it to all. Persistence is one save per choice.
	 */
	function addStatusMenuItem(menu: Menu, paths: string[], event: MouseEvent) {
		const showStatusMenu = () => openBinderStatusMenu(plugin, paths, statusMenu => statusMenu.showAtMouseEvent(event));
		menu.addItem(item => item.setTitle(paths.length > 1 ? `Status (${paths.length} items)` : 'Status').setIcon('tag').onClick(showStatusMenu));
	}

	/**
	 * Cut items from the manuscript in place, or return them (manuscript content exclusion). Applies to the given
	 * top-level items, never the manuscript root: Return when every item is directly cut, otherwise Cut. An item
	 * cut only through its folder offers Cut, which marks it on its own.
	 */
	function addCutMenuItem(menu: Menu, paths: string[]) {
		const items = paths.filter(path => path && path !== '/' && path !== activePath);
		if (!items.length) return;
		const action = manuscriptCutAction(cutMarks, items);
		const count = items.length > 1 ? `${items.length} items ` : '';
		menu.addItem(item => item.setTitle(action === 'return' ? `Return ${count}to manuscript` : `Cut ${count}from manuscript`)
			.setIcon(action === 'return' ? 'rotate-ccw' : 'scissors')
			.onClick(() => {
				void plugin.setManuscriptCut(items, action === 'cut')
					.catch(error => new Notice(error instanceof Error ? error.message : 'Could not save the manuscript cut.'));
			}));
	}

    let rootFolderName = $derived.by(() => {
        if (!activePath) return 'Draft Root';
        const parts = activePath.split('/').filter(Boolean);
        return parts.pop() || 'Draft Root';
    });


    async function handleNodeClick(path: string, isFolder: boolean, event?: MouseEvent): Promise<boolean> {
        if (suppressNextClick) {
            suppressNextClick = false;
            event?.preventDefault();
            event?.stopPropagation();
            return false;
        }
        if (snapshotBusy) return false;
        if (event) {
            event.stopPropagation();
        }

        const mode = event ? selectionModeForClick(event, Platform.isMacOS) : 'replace';
        if (mode !== 'replace') return applyBinderSelection(path, mode);
        setBinderSelection([path], path);

        const { workspace } = app;

        // SCENE FILE CLICK LOGIC OVERHAUL
        if (!isFolder) {
            // 1. Check if the scene is currently rendered inside an active Manuscript Stack view
            if (activeList.includes(path)) {
                // Set this path as the active focused path globally so the status bar updates
                activeNotePathStore.set(path);

                // NEW: Find the manuscript stack tab leaf and bring it to the foreground first
                const stackLeaf = workspace.getLeavesOfType('manuscript-stack-view')[0];
                if (stackLeaf) {
                    workspace.revealLeaf(stackLeaf);
                }
                // The stack may be in a pop-out window: search its own leaf and paint in its own window.
                const stackContainer = stackLeaf?.view.containerEl;
                const stackWindow = stackContainer?.ownerDocument.defaultView ?? window;

                // Use requestAnimationFrame to let Obsidian paint the tab switch before scrolling
                stackWindow.requestAnimationFrame(() => {
                    const stackViewEl = stackContainer?.querySelector('.scrivenings-scrollable-stack');
                    if (stackViewEl) {
                        const editorContainers = stackViewEl.querySelectorAll('.scrivenings-editor-row');
                        const fileIndex = activeList.indexOf(path);
                        
                        if (fileIndex !== -1 && editorContainers[fileIndex]) {
                            editorContainers[fileIndex].scrollIntoView({ behavior: 'smooth', block: 'start' });
                            
                            // Shift direct typing focus into that CodeMirror canvas line area
                            const cmContent = editorContainers[fileIndex].querySelector('.cm-content') as HTMLDivElement | null;
                            if (cmContent) cmContent.focus();
                        }
                    }
                });
                
                return true;
            }

            // 2. Check if this file is already open in ANY existing workspace tab leaf across the vault
            let openLeaf: any = null;
            workspace.iterateAllLeaves((leaf) => {
                if (leaf.view && (leaf.view as any).file && (leaf.view as any).file.path === path) {
                    openLeaf = leaf;
                }
            });

            if (openLeaf) {
                // Hop over directly to that existing tab leaf layout instead of duplicating it
                workspace.revealLeaf(openLeaf);
                return true;
            }

            // 3. Fallback: Open the file right in the CURRENT active tab leaf workspace spot without making a new one
            const file = app.vault.getAbstractFileByPath(path);
            if (file) {
                // FIXED: Use getLeaf(false) to safely target the active workspace view tab
                let currentLeaf = workspace.getLeaf(false);
                // A popped-out Binder is an ordinary tab there, so "current tab" would be the Binder itself.
                // Open where the docked Binder would: the main window's most recent tab.
                if (currentLeaf && binderTreeElement && currentLeaf.getContainer() !== workspace.rootSplit
                    && currentLeaf.view.containerEl.contains(binderTreeElement)) {
                    currentLeaf = workspace.getMostRecentLeaf(workspace.rootSplit) ?? workspace.getLeaf('tab');
                }
                if (currentLeaf) {
                    await currentLeaf.openFile(file as any);
                    return true;
                }
            }
            return false;
        }

        // Selection commits immediately; editors continue loading automatically in the manuscript view.
        await manuscriptManager.selectFolder(app, path);
        return revealManuscriptLeaf();
    }

    function setBinderSelection(selection: string[], anchor: string | null, followsManuscript = false): void {
        binderSelection = selection;
        selectionAnchor = anchor;
        manuscriptFollowsSelection = followsManuscript;
    }

    function visibleBinderPaths(): string[] {
        return [activePath, ...cachedNodes.filter(node => !isNodeHiddenByCollapse(node.path) && !isNodeHiddenByLens(node.path)).map(node => node.path)];
    }

    /** Ctrl/Cmd toggles one row; Shift selects the visible range from the anchor. The manuscript follows the union. */
    async function applyBinderSelection(path: string, mode: ReturnType<typeof selectionModeForClick>): Promise<boolean> {
        const next = nextBinderSelection({ selection: binderSelection, anchor: selectionAnchor }, path, mode, visibleBinderPaths());
        setBinderSelection(next.selection, next.anchor, true);
        await manuscriptManager.selectPaths(app, orderBinderPaths(next.selection));
        if (!next.selection.length) return true;
        return revealManuscriptLeaf();
    }

    async function revealManuscriptLeaf(): Promise<boolean> {
        const { workspace } = app;
        const existingLeaves = workspace.getLeavesOfType('manuscript-stack-view');
        if (existingLeaves.length > 0) {
            const firstLeaf = existingLeaves[0];
            if (firstLeaf) {
                workspace.revealLeaf(firstLeaf);
                return true;
            }
        }
        
        const newLeaf = workspace.getLeaf('tab');
        if (newLeaf) {
            await newLeaf.setViewState({ 
                type: 'manuscript-stack-view', 
                active: true,
                state: { pinned: true }
            });
            
            workspace.revealLeaf(newLeaf);
            return true;
        }
        
        return false;
    }

    onMount(() => {
        refreshSeriesProjects();
        let structuralFrame: number | null = null;
        // The Binder's own window (a pop-out paints on its own frames); the main window's when docked.
        let structuralWindow: Window = window;
        const cancelStructuralFrame = () => { if (structuralFrame !== null) structuralWindow.cancelAnimationFrame(structuralFrame); structuralFrame = null; };
        let pendingStructuralEvents: FolderCacheEvent[] = [];

        const flushStructuralEvents = () => {
            structuralFrame = null;
            const events = pendingStructuralEvents;
            pendingStructuralEvents = [];
            if (!events.length || !activePath) return;
            if (snapshotBusy) {
                pendingSnapshotRefresh = true;
                return;
            }

            let selectionAffected = false;
            let nextCollapsedFolders = collapsedFolders;
            for (const event of events) {
                const paths = [event.file.path, event.oldPath].filter((path): path is string => Boolean(path));
                if (event.type === 'rename' && event.oldPath) {
                    nextCollapsedFolders = migrateCollapsedFolderPaths(nextCollapsedFolders, event.oldPath, event.file.path);
                }
                if (selectedFolderPath && paths.some(path => containsPath(selectedFolderPath, path) || containsPath(path, selectedFolderPath))) {
                    selectionAffected = true;
                }
                if (event.type === 'rename' && event.oldPath && selectedFolderPath
                    && containsPath(event.oldPath, selectedFolderPath)) {
                    const suffix = selectedFolderPath.slice(event.oldPath.length);
                    selectedFolderPath = `${event.file.path}${suffix}`;
                    selectedFolderPathStore.set(selectedFolderPath);
                }
            }

            collapsedFolders = nextCollapsedFolders;
            updateFolderCacheForEvents(app, activePath, events);
            if (binderSelection.length) {
                // Surviving items stay selected through moves; a followed multi-selection rebuilds the manuscript once.
                const touches = (selection: string[]) => events.some(event => [event.file.path, event.oldPath].some(path =>
                    path && selection.some(selected => containsPath(selected, path) || containsPath(path, selected))));
                const previous = binderSelection;
                const operationalPaths = operationalFolderPaths(activePath);
                const migrated = migrateBinderSelection(previous,
                    events.map(event => ({ type: event.type, path: event.file.path, oldPath: event.oldPath })),
                    path => containsPath(activePath, path) && !operationalPaths.some(root => containsPath(root, path)));
                if (migrated !== previous) binderSelection = migrated;
                if (manuscriptFollowsSelection && (touches(previous) || touches(migrated))) {
                    void manuscriptManager.selectPaths(app, orderBinderPaths(migrated));
                    return;
                }
            }
            if (!selectionAffected || !selectedFolderPath) return;
            const selectedFolder = selectedFolderPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(selectedFolderPath);
            if (selectedFolder instanceof TFolder && containsPath(activePath, selectedFolder.path)) {
                void manuscriptManager.selectFolder(app, selectedFolderPath);
            } else {
                manuscriptManager.clearSelection();
            }
        };

        const scheduleStructuralFlush = () => {
            if (structuralMutationDepth === 0 && structuralFrame === null && pendingStructuralEvents.length) {
                structuralWindow = binderTreeElement?.ownerDocument.defaultView ?? window;
                structuralFrame = structuralWindow.requestAnimationFrame(flushStructuralEvents);
            }
        };
        beginStructuralMutation = () => {
            structuralMutationDepth++;
            cancelStructuralFrame();
        };
        endStructuralMutation = () => {
            structuralMutationDepth = Math.max(0, structuralMutationDepth - 1);
            scheduleStructuralFlush();
        };
        const unsubImport = plugin.scrivenerImport.subscribe(busy => {
            if (busy) beginStructuralMutation();
            else endStructuralMutation();
        });
        // A manuscript restructuring (or its undo) is one structural batch: one refresh when it settles.
        const unsubRestructuring = plugin.restructuringSession.subscribe(busy => {
            if (busy) beginStructuralMutation();
            else endStructuralMutation();
        });
        const restructuringBinder = {
            selection: () => binderSelection,
            anchor: () => selectionAnchor,
            select: (path: string) => { if (app.vault.getAbstractFileByPath(path)) setBinderSelection([path], path); },
        };
        plugin.restructuring.binder = restructuringBinder;

        const queueStructuralEvent = (event: FolderCacheEvent) => {
            const operationalPaths = operationalFolderPaths(activePath);
            const affectsBinder = (path: string) => !operationalPaths.some(root => containsPath(root, path))
                && (containsPath(activePath, path) || containsPath(path, activePath));
            if (!activePath || (!affectsBinder(event.file.path) && (!event.oldPath || !affectsBinder(event.oldPath)))) return;
            if (snapshotBusy) {
                pendingSnapshotRefresh = true;
                return;
            }
            pendingStructuralEvents.push(event);
            scheduleStructuralFlush();
        };

        const unsubSnapshots = plugin.snapshots.subscribe(busy => {
            snapshotBusy = busy;
            if (!busy && pendingSnapshotRefresh) {
                pendingSnapshotRefresh = false;
                manuscriptManager.refresh(app, activePath);
            }
        });
        const globalCache = (window as any).scriveningsFolderCache || folderCache;
        const globalPathStore = targetFolderPath;
        const globalSelectionStore = currentlySelectedNodes;

        const unsubPath = globalPathStore.subscribe((path: string) => {
            cancelStructuralFrame();
            pendingStructuralEvents = [];
            if (path !== activePath) {
                setBinderSelection([], null);
                projectWords = null;
                lensOpen = false;
            }
            activePath = path;
            refreshProjectHeader();
            collapsedFolders = { ...plugin.settings.collapsedFolders };
            if (path) {
                manuscriptManager.refresh(app, path);
                // Cleared, not replaced with the root: the root is highlighted only once it's actually stacked.
                if (!selectedFolderPath || !containsPath(path, selectedFolderPath)) manuscriptManager.clearSelection();
            }
        });

        const unsubSelection = globalSelectionStore.subscribe((list: string[]) => {
            activeList = list;
        });

        const unsubSelectedFolder = selectedFolderPathStore.subscribe(path => {
            selectedFolderPath = path;
            // Ordinary folder selection (Binder click, Plot, rename follow-up) replaces any multi-selection.
            if (path) setBinderSelection([path], path);
        });

        const unsubCache = globalCache.subscribe((nodes: any[]) => {
            cachedNodes = nodes;
            scheduleWordCount();
        });

        const unsubActiveNote = activeNotePathStore.subscribe((path: string) => {
            activeNotePath = path;
        });

        const unsubLens = narrativeLensStore.subscribe(state => {
            lens = state;
        });

		const handleStatusChange = (event: Event) => {
			const paths = (event as CustomEvent<string | string[] | undefined>).detail;
			if (paths) {
				for (const path of typeof paths === 'string' ? [paths] : paths) {
					displayedStatusIds[path] = [...(plugin.settings.itemStatuses[path] ?? [])];
				}
			}
			else displayedStatusIds = { ...plugin.settings.itemStatuses };
		};
		window.addEventListener('scene-statuses-changed', handleStatusChange);
		// Cut marks change the rows' presentation and the header totals (counts come from the word cache).
		const handleExclusionChange = () => {
			cutMarks = { ...plugin.settings.excludedManuscriptPaths };
			scheduleWordCount(0);
		};
		window.addEventListener(MANUSCRIPT_EXCLUSION_CHANGED, handleExclusionChange);
		const handleProjectChanging = () => finishDragging();
		window.addEventListener('saga-active-project-changing', handleProjectChanging);
		const handleProjectConfigurationChanged = () => refreshSeriesProjects();
		window.addEventListener(PROJECT_CONFIGURATION_CHANGED_EVENT, handleProjectConfigurationChanged);
        
        const onRename = (file: TAbstractFile, oldPath: string) => queueStructuralEvent({ type: 'rename', file, oldPath });
        const onCreate = (file: TAbstractFile) => queueStructuralEvent({ type: 'create', file });
        const onDelete = (file: TAbstractFile) => queueStructuralEvent({ type: 'delete', file });

        // A saved Scene only refreshes the header word total (debounced; unchanged Scenes are cached).
        const onModify = (file: TAbstractFile) => {
            if (activePath && file instanceof TFile && file.extension === 'md' && containsPath(activePath, file.path)) scheduleWordCount(1000);
        };

        app.vault.on('rename', onRename);
        app.vault.on('create', onCreate);
        app.vault.on('delete', onDelete);
        app.vault.on('modify', onModify);

        // 2. SINGLE UNIFIED CLEANUP RETURN AT THE VERY END
        return () => {
            unsubSnapshots();
            unsubImport();
            unsubRestructuring();
            if (plugin.restructuring.binder === restructuringBinder) plugin.restructuring.binder = null;
            unsubPath();
            unsubSelection();
            unsubSelectedFolder();
            unsubCache();
            unsubActiveNote();
            unsubLens();
			window.removeEventListener('scene-statuses-changed', handleStatusChange);
			window.removeEventListener(MANUSCRIPT_EXCLUSION_CHANGED, handleExclusionChange);
			window.removeEventListener('saga-active-project-changing', handleProjectChanging);
			window.removeEventListener(PROJECT_CONFIGURATION_CHANGED_EVENT, handleProjectConfigurationChanged);
            cancelStructuralFrame();
            finishDragging();
            if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
            suppressClickTimer = null;
            suppressNextClick = false;
            pendingStructuralEvents = [];
            structuralMutationDepth = 0;
            beginStructuralMutation = () => {};
            endStructuralMutation = () => {};
            
            // Clean up the vault file watch listeners safely
            app.vault.off('rename', onRename);
            app.vault.off('create', onCreate);
            app.vault.off('delete', onDelete);
            app.vault.off('modify', onModify);
            if (wordCountTimer !== null) window.clearTimeout(wordCountTimer);
            wordCountTimer = null;
            wordCountGeneration++;
        };
    });

    // Toggle folder expansion without losing active tracking states
    function toggleFolderCollapse(path: string, event: Event) {
        event.stopPropagation();
        const next = { ...collapsedFolders };
        if (next[path]) delete next[path];
        else next[path] = true;
        collapsedFolders = next;
        plugin.settings.collapsedFolders = onlyCollapsedFolderPaths(next);
        plugin.scheduleBinderStateSave();
    }

    function handleCollapseKeydown(path: string, event: KeyboardEvent): void {
        if (event.key !== 'Enter' && event.key !== ' ') return;
        event.preventDefault();
        toggleFolderCollapse(path, event);
    }

    // Helper to check if a node's parent chain contains a collapsed folder
    function isNodeHiddenByCollapse(nodePath: string): boolean {
        if (!nodePath) return false;
        for (const collapsedPath of Object.keys(collapsedFolders)) {
            if (collapsedFolders[collapsedPath]) {
                if (nodePath.startsWith(collapsedPath + '/')) {
                    return true;
                }
            }
        }
        return false;
    }

    /** Middle-click opens a Scene's note in a new tab without touching the Binder/manuscript selection. */
    function handleNodeAuxClick(path: string, isFolder: boolean, event: MouseEvent): void {
        if (event.button !== 1 || isFolder) return;
        event.preventDefault();
        event.stopPropagation();
        if (!(app.vault.getAbstractFileByPath(path) instanceof TFile)) return;
        void app.workspace.openLinkText(path, '', 'tab')
            .catch(error => new Notice(error instanceof Error ? error.message : String(error)));
    }

    function handlePointerDown(path: string, event: PointerEvent): void {
        if (snapshotBusy || draggingNodePath || event.button !== 0 || !event.isPrimary) return;
        // Modifier clicks build a selection; they never start a structural move.
        if (event.shiftKey || event.ctrlKey || event.metaKey) return;
        const target = event.target;
        if (isDomInstance(target, Element) && target.closest('.collapse-chevron')) return;
        pointerDrag = {
            path,
            pointerId: event.pointerId,
            startX: event.clientX,
            startY: event.clientY,
            clientX: event.clientX,
            clientY: event.clientY,
            source: event.currentTarget as HTMLElement,
            cancelled: false,
        };
        // Listeners already attached belong to the gesture's window; never switch windows under them.
        if (!pointerListenersActive) dragWindow = pointerDrag.source.ownerDocument.defaultView ?? window;
        addPointerListeners();
    }

    function addPointerListeners(): void {
        if (pointerListenersActive) return;
        pointerListenersActive = true;
        dragWindow.addEventListener('pointermove', handlePointerMove, { passive: false });
        dragWindow.addEventListener('pointerup', handlePointerUp);
        dragWindow.addEventListener('pointercancel', handlePointerCancel);
        dragWindow.addEventListener('keydown', handleDragKeyDown);
        dragWindow.addEventListener('blur', handlePointerCancel);
    }

    function removePointerListeners(): void {
        if (!pointerListenersActive) return;
        pointerListenersActive = false;
        dragWindow.removeEventListener('pointermove', handlePointerMove);
        dragWindow.removeEventListener('pointerup', handlePointerUp);
        dragWindow.removeEventListener('pointercancel', handlePointerCancel);
        dragWindow.removeEventListener('keydown', handleDragKeyDown);
        dragWindow.removeEventListener('blur', handlePointerCancel);
    }

    /**
     * Dragging a selected item moves the whole (top-level) selection; dragging an
     * unselected item first replaces the selection with that item.
     */
    function beginBinderDrag(path: string): boolean {
        // Hidden siblings make a filtered order ambiguous, so the Binder is not reordered through a lens.
        if (lensVisible) {
            new Notice('Clear the narrative lens to move or reorder Binder items.');
            return false;
        }
        if (binderSelection.length > 1 && binderSelection.includes(path)) {
            const group = topLevelBinderPaths(binderSelection);
            if (group.some(item => item === activePath || item === '/')) {
                new Notice('The manuscript root cannot be moved. Deselect it to move the other items.');
                return false;
            }
            // Even when overlaps reduce to one top-level item, the selection moves as a group.
            draggingGroupPaths = group;
        } else {
            if (!binderSelection.includes(path)) setBinderSelection([path], path);
            draggingGroupPaths = [];
        }
        draggingNodePath = path;
        return true;
    }

    function createDragPreview(source: HTMLElement, clientX: number, clientY: number, groupSize = 0): void {
        dragPreviewElement?.remove();
        dragPreviewElement = source.cloneNode(true) as HTMLElement;
        dragPreviewElement.removeAttribute('data-binder-path');
        dragPreviewElement.removeAttribute('tabindex');
        dragPreviewElement.setAttribute('aria-hidden', 'true');
        dragPreviewElement.setAttribute('inert', '');
        dragPreviewElement.classList.add('binder-drag-preview');
        const previewWidth = `${Math.max(0, Math.min(288, dragWindow.innerWidth - 24))}px`;
        dragPreviewElement.style.setProperty('width', previewWidth, 'important');
        dragPreviewElement.style.setProperty('max-width', previewWidth, 'important');
        dragPreviewElement.style.setProperty('min-width', '0', 'important');
        dragPreviewElement.style.setProperty('flex', 'none', 'important');
        if (groupSize > 1) dragPreviewElement.createSpan({ cls: 'binder-drag-count', text: `${groupSize} items` });
        dragWindow.document.body.appendChild(dragPreviewElement);
        updateDragPreview(clientX, clientY);
    }

    function updateDragPreview(clientX: number, clientY: number): void {
        if (!dragPreviewElement) return;
        const x = Math.max(8, Math.min(clientX + 12, dragWindow.innerWidth - dragPreviewElement.offsetWidth - 8));
        const y = Math.max(8, Math.min(clientY + 12, dragWindow.innerHeight - dragPreviewElement.offsetHeight - 8));
        dragPreviewElement.style.transform = `translate3d(${x}px, ${y}px, 0)`;
    }

    function refreshDragTarget(): void {
        if (!draggingNodePath || !pointerDrag || !binderTreeElement) return;
        const hit = dragWindow.document.elementFromPoint(pointerDrag.clientX, pointerDrag.clientY);
        const target = hit?.closest<HTMLElement>('.scrivenings-tree-node[data-binder-path]') ?? null;
        if (!target || !binderTreeElement.contains(target)) {
            dragOverNodePath = null;
            return;
        }
        const path = target.dataset.binderPath;
        const dragged = draggingGroupPaths.length ? draggingGroupPaths : [draggingNodePath];
        if (!path || dragged.some(item => path === item || path.startsWith(`${item}/`))) {
            dragOverNodePath = null;
            return;
        }
        const rect = target.getBoundingClientRect();
        dragOverNodePath = path;
        const isFolder = target.dataset.binderFolder === 'true';
        // A group always appends to the end of one destination folder: a folder row itself, or a Scene's folder.
        dropPosition = draggingGroupPaths.length
            ? (isFolder ? 'inside' : 'bottom')
            : binderDropPosition(pointerDrag.clientY, rect.top, rect.height, isFolder);
    }

    function queueDragTargetRefresh(): void {
        if (!draggingNodePath || dragTargetFrame !== null) return;
        dragTargetFrame = dragWindow.requestAnimationFrame(() => {
            dragTargetFrame = null;
            refreshDragTarget();
        });
    }

    function updateEdgeScrolling(clientY: number): void {
        if (!binderTreeElement) return;
        const bounds = binderTreeElement.getBoundingClientRect();
        dragScrollSpeed = binderEdgeScrollSpeed(clientY, bounds.top, bounds.bottom);
        if (dragScrollSpeed === 0) {
            stopDragScrolling();
        } else if (dragScrollFrame === null) {
            dragScrollFrame = dragWindow.requestAnimationFrame(continueDragScrolling);
        }
    }

    function handlePointerMove(event: PointerEvent): void {
        if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
        if ((event.buttons & 1) === 0) {
            finishDragging();
            return;
        }
        if (pointerDrag.cancelled) return;
        pointerDrag.clientX = event.clientX;
        pointerDrag.clientY = event.clientY;
        if (!draggingNodePath) {
            if (!passedBinderDragThreshold(pointerDrag.startX, pointerDrag.startY, event.clientX, event.clientY)) return;
            dismissBinderTitleTooltip(pointerDrag.source);
            if (!beginBinderDrag(pointerDrag.path)) {
                pointerDrag.cancelled = true;
                return;
            }
            dragWindow.document.body.classList.add('is-binder-pointer-dragging');
            createDragPreview(pointerDrag.source, event.clientX, event.clientY, draggingGroupPaths.length);
        }
        event.preventDefault();
        updateDragPreview(event.clientX, event.clientY);
        refreshDragTarget();
        updateEdgeScrolling(event.clientY);
    }

    function suppressClickAfterDrag(): void {
        suppressNextClick = true;
        if (suppressClickTimer !== null) window.clearTimeout(suppressClickTimer);
        suppressClickTimer = window.setTimeout(() => {
            suppressClickTimer = null;
            suppressNextClick = false;
        }, 0);
    }

    function handlePointerUp(event: PointerEvent): void {
        if (!pointerDrag || event.pointerId !== pointerDrag.pointerId) return;
        if (pointerDrag.cancelled) {
            event.preventDefault();
            event.stopPropagation();
            suppressClickAfterDrag();
            releasePointerGesture();
            return;
        }
        if (!draggingNodePath) {
            releasePointerGesture();
            return;
        }
        event.preventDefault();
        event.stopPropagation();
        pointerDrag.clientX = event.clientX;
        pointerDrag.clientY = event.clientY;
        refreshDragTarget();
        const targetPath = dragOverNodePath;
        suppressClickAfterDrag();
        releasePointerGesture();
        stopDragScrolling();
        dragOverNodePath = null;
        if (!targetPath) {
            finishDragging();
            return;
        }
        // One structure change: stored Event Chapters follow the whole move (manuscript/event-chapters.ts).
        void changeManuscriptStructure(() => draggingGroupPaths.length ? handleGroupDrop(targetPath, draggingGroupPaths) : handleDrop(targetPath)).finally(finishDragging);
    }

    function handleDragKeyDown(event: KeyboardEvent): void {
        if (event.key !== 'Escape' || !pointerDrag || !draggingNodePath) return;
        event.preventDefault();
        event.stopPropagation();
        pointerDrag.cancelled = true;
        stopDragScrolling();
        if (dragTargetFrame !== null) dragWindow.cancelAnimationFrame(dragTargetFrame);
        dragTargetFrame = null;
        dragPreviewElement?.remove();
        dragPreviewElement = null;
        dragWindow.document.body.classList.remove('is-binder-pointer-dragging');
        draggingNodePath = null;
        draggingGroupPaths = [];
        dragOverNodePath = null;
    }

    function handlePointerCancel(): void {
        finishDragging();
    }

    function releasePointerGesture(): void {
        removePointerListeners();
        pointerDrag = null;
        dragPreviewElement?.remove();
        dragPreviewElement = null;
        dragWindow.document.body.classList.remove('is-binder-pointer-dragging');
    }

    function stopDragScrolling(): void {
        dragScrollSpeed = 0;
        if (dragScrollFrame !== null) dragWindow.cancelAnimationFrame(dragScrollFrame);
        dragScrollFrame = null;
    }

    function continueDragScrolling(): void {
        if (!draggingNodePath || !binderTreeElement || dragScrollSpeed === 0) {
            stopDragScrolling();
            return;
        }
        const previousScrollTop = binderTreeElement.scrollTop;
        binderTreeElement.scrollTop += dragScrollSpeed;
        if (binderTreeElement.scrollTop === previousScrollTop) {
            stopDragScrolling();
            return;
        }
        refreshDragTarget();
        dragScrollFrame = dragWindow.requestAnimationFrame(continueDragScrolling);
    }

    function handleBinderWheel(): void {
        if (!draggingNodePath) return;
        stopDragScrolling();
        queueDragTargetRefresh();
    }

    function handleBinderScroll(): void {
        dismissBinderTitleTooltip();
        if (dragScrollFrame !== null) return;
        queueDragTargetRefresh();
    }

    function finishDragging(): void {
        stopDragScrolling();
        if (dragTargetFrame !== null) dragWindow.cancelAnimationFrame(dragTargetFrame);
        dragTargetFrame = null;
        releasePointerGesture();
        draggingNodePath = null;
        draggingGroupPaths = [];
        dragOverNodePath = null;
    }

    async function handleDrop(targetPath: string): Promise<void> {
        if (snapshotBusy) return;
        if (!draggingNodePath || draggingNodePath === targetPath) return;

        // 1. Fetch Abstract references for both items
        const draggingNode = app.vault.getAbstractFileByPath(draggingNodePath);
        const targetNode = app.vault.getAbstractFileByPath(targetPath);
        if (!draggingNode || !targetNode) return;

        // Prevent dragging a folder inside itself or its own sub-tree
        if (targetPath.startsWith(draggingNodePath + '/')) {
            console.warn("[Manuscript Binder] Cannot drop a folder into its own nested structure.");
            draggingNodePath = null;
            return;
        }

        // 2. Determine target destination folder
        let destinationFolderPath = '';
        if (targetNode instanceof TFolder) {
            if (dropPosition === 'inside') {
                destinationFolderPath = targetNode.path;
            } else {
                destinationFolderPath = targetNode.parent ? targetNode.parent.path : '';
            }
        } else if (targetNode instanceof TFile) {
            destinationFolderPath = targetNode.parent ? targetNode.parent.path : '';
        }

        if (destinationFolderPath === '/') destinationFolderPath = '';

        const parentFolder = destinationFolderPath === '' 
            ? app.vault.getRoot() 
            : app.vault.getAbstractFileByPath(destinationFolderPath);

        if (!(parentFolder instanceof TFolder)) return;

        // 3. Extract and sort ALL child assets inside the target parent container
        // We sort everything uniformly to preserve the intermixed file/folder stack structure
        let siblings = [...parentFolder.children];
        siblings.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));

        // Extract our dragged element out of the current stack row positioning
        siblings = siblings.filter(s => s.path !== draggingNode.path);

        // Find our new index injection offset
        const targetIdx = siblings.findIndex(s => s.path === targetPath);
        
        if (targetIdx === -1) {
            siblings.push(draggingNode);
        } else {
            const finalInsertIndex = dropPosition === 'bottom' ? targetIdx + 1 : targetIdx;
            siblings.splice(finalInsertIndex, 0, draggingNode);
        }

        // 4. Renumber the siblings through renames, in an order that never targets an occupied name.
        // Hold structural events so the selected manuscript rebuilds once after the move.
        const steps = planBinderReorder(siblings.map(item => ({ path: item.path, name: item.name })), destinationFolderPath);
        const failed: string[] = [];
        beginStructuralMutation();
        try {
            for (const step of steps) {
                const item = app.vault.getAbstractFileByPath(step.from);
                if (!item) { failed.push(step.from); continue; }
                try {
                    await app.fileManager.renameFile(item, step.to);
                } catch (err) {
                    console.error(`[Manuscript Plugin] Ordering fail: ${step.from} -> ${step.to}`, err);
                    failed.push(item.name);
                }
            }
        } finally {
            endStructuralMutation();
        }
        if (failed.length) new Notice(`Could not reorder ${failed.length} of ${steps.length} items: ${failed.join(', ')}`);
    }

    function dropDestinationFolder(targetNode: TAbstractFile): string {
        const destination = targetNode instanceof TFolder && dropPosition === 'inside'
            ? targetNode.path
            : targetNode.parent ? targetNode.parent.path : '';
        return destination === '/' ? '' : destination;
    }

    /** Append the whole group, in relative Binder order, to the end of the destination folder. */
    async function handleGroupDrop(targetPath: string, groupPaths: string[]): Promise<void> {
        if (snapshotBusy) return;
        const targetNode = app.vault.getAbstractFileByPath(targetPath);
        if (!targetNode) return;
        const destinationPath = dropDestinationFolder(targetNode);
        const destination = destinationPath === '' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(destinationPath);
        if (!(destination instanceof TFolder) || !containsPath(activePath, destination.path)) return;

        const items = groupPaths.map(path => app.vault.getAbstractFileByPath(path))
            .filter((item): item is TFile | TFolder => item instanceof TFile || item instanceof TFolder);
        const plan = planBinderGroupMove(
            items.map(item => ({ path: item.path, name: item.name, isFolder: item instanceof TFolder, extension: item instanceof TFile ? item.extension : undefined })),
            destinationPath,
            destination.children.map(child => child.name),
        );
        if (plan.kind === 'error') { new Notice(plan.message); return; }
        if (plan.kind === 'noop') return;

        const failed: string[] = [];
        beginStructuralMutation();
        try {
            for (const step of plan.steps) {
                const item = app.vault.getAbstractFileByPath(step.from);
                if (!item) { failed.push(step.from); continue; }
                try {
                    await app.fileManager.renameFile(item, step.to);
                } catch (error) {
                    console.error(`[Saga] Binder group move failed: ${step.from} -> ${step.to}`, error);
                    failed.push(item.name);
                }
            }
        } finally {
            endStructuralMutation();
        }
        if (failed.length) new Notice(`Could not move ${failed.length} of ${plan.steps.length} items: ${failed.join(', ')}`);
    }

        async function moveNodeToTrash(sourcePath: string) {
            if (!sourcePath || sourcePath === '/' || sourcePath === activePath) {
                console.warn("[Manuscript Binder] Cannot trash the workspace root.");
                return;
            }

            const sourceNode = app.vault.getAbstractFileByPath(sourcePath);
            if (!sourceNode) return;

            const activeProject = plugin.getActiveProject();
            if (!activeProject) return;
			if (sourceNode instanceof TFile) {
				try { await moveSceneToProjectTrash(app, sourceNode, () => plugin.claimProjectOperationalFolder(activeProject.id, 'Trash')); }
				catch (error) { console.error('[Saga] Could not move scene to Trash.', error); new Notice(`Could not move ${sourceNode.name} to Trash.`); }
				return;
			}
			if (sourceNode instanceof TFolder) {
                try { await moveFolderToProjectTrash(app, sourceNode, activePath, () => plugin.claimProjectOperationalFolder(activeProject.id, 'Trash')); }
                catch (error) { console.error('[Saga] Could not move folder to Trash.', error); new Notice(`Could not move ${sourceNode.name} to Trash.`); }
            }
        }
        /**
         * Actions for the whole multi-selection. Status applies to every explicitly
         * selected row; structural actions use the top-level reduction so descendants of
         * selected folders are never acted on twice. Rename and restore stay single-item.
         */
        function showSelectionContextMenu(event: MouseEvent, clicked: string) {
            const selected = orderBinderPaths(binderSelection);
            const topLevel = topLevelBinderPaths(selected);
            const items = topLevel.map(path => path === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(path))
                .filter((item): item is TFile | TFolder => item instanceof TFile || item instanceof TFolder);
            const menu = new Menu();
            addStatusMenuItem(menu, selected, event);
            addCutMenuItem(menu, topLevel);
            menu.addSeparator();
            menu.addItem(item => item.setTitle(items.length > 1 ? `Create ${items.length} snapshots` : 'Create snapshot').setIcon('camera').onClick(() => {
                const scope = plugin.getActiveSnapshotScope();
                if (scope && items.length) new CreateSnapshotModal(app, plugin.snapshots, items, scope).open();
            }));
            menu.addItem(item => item.setTitle('Review snapshots').setIcon('history').onClick(() => {
                void plugin.openSnapshots(items.map(entry => entry.path || '/')).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
            }));
            menu.addSeparator();
            menu.addItem(item => item.setTitle('Export selection to HTML').setIcon('download').onClick(() => {
                new ExportManuscriptModal(app, items, 'Binder selection').open();
            }));
            // Advanced export of the whole multi-selection; the dialog and compilation live in manuscript/compile/.
            menu.addItem(item => item.setTitle('Export (advanced)…').setIcon('file-output').onClick(() => {
                plugin.compile.open(items.map(entry => entry.path === '/' ? activePath : entry.path));
            }));
            // The right-clicked row is the survivor; eligibility (consecutive siblings of one kind) is checked on use.
            const clickedItem = app.vault.getAbstractFileByPath(clicked);
            const entries = selected.map(path => app.vault.getAbstractFileByPath(path));
            const scenes = clickedItem instanceof TFile && entries.every(entry => entry instanceof TFile && entry.extension === 'md');
            const chapters = clickedItem instanceof TFolder && clicked !== activePath && entries.every(entry => entry instanceof TFolder);
            if (selected.length > 1 && (scenes || chapters)) {
                menu.addSeparator();
                menu.addItem(item => item.setTitle(scenes ? `Merge ${selected.length} scenes` : `Merge ${selected.length} chapters`)
                    .setIcon('merge').onClick(() => {
                        void plugin.restructuring.merge(scenes ? 'merge-scenes' : 'merge-chapters', clicked, selected);
                    }));
            }
            if (items.length && !items.some(item => item.path === activePath || item.path === '/')) {
                menu.addSeparator();
                menu.addItem(item => item.setTitle(`Move ${items.length} ${items.length === 1 ? 'item' : 'items'} to Trash`).setIcon('trash').setWarning(true).onClick(() => {
                    const containsFolder = items.some(entry => entry instanceof TFolder);
                    const label = items.length === 1 ? (items[0]?.name.replace(/^\d+_+/, '') ?? 'Selected item') : `${items.length} selected items`;
                    new DeleteConfirmationModal(app, label, items.length === 1 ? items[0] instanceof TFolder : false, () => {
                        void moveNodesToTrash(items.map(entry => entry.path));
                    }, items.length, containsFolder).open();
                }));
            }
            menu.showAtMouseEvent(event);
        }

        async function moveNodesToTrash(paths: string[]) {
            beginStructuralMutation();
            try {
                await changeManuscriptStructure(async () => { for (const path of paths) await moveNodeToTrash(path); });
            } finally {
                endStructuralMutation();
            }
        }

        // src/components/binderpanel.svelte -> Replace handleFolderContextMenu completely
        function handleFolderContextMenu(path: string, event: MouseEvent) {
            event.preventDefault(); // Stop native browser window pop-ups
            dismissBinderTitleTooltip(event.currentTarget as HTMLElement);
            if (snapshotBusy) return;
            if (binderSelection.length > 1 && binderSelection.includes(path)) {
                showSelectionContextMenu(event, path);
                return;
            }

            const menu = new Menu();
            const targetNode = app.vault.getAbstractFileByPath(path);
            const isFolderNode = targetNode instanceof TFolder;

            // Only show creation options if the clicked item is a folder
            if (isFolderNode) {
                // OPTION A: Create New Scene / OPTION B: Create New Folder. The dialog stays open with the reason
                // on refusal. A new item is never selected, focused or opened, so planning many items opens
                // nothing (owner decision); it joins a stacked folder through the ordinary create event, and an
                // active lens reveals it first.
                menu.addItem((item) => {
                    item.setTitle('New Scene')
                        .setIcon('document')
                        .onClick(() => openBinderCreate(plugin, path, 'scene'));
                });
                menu.addItem((item) => {
                    item.setTitle('New Folder')
                        .setIcon('folder')
                        .onClick(() => openBinderCreate(plugin, path, 'folder'));
                });

                menu.addSeparator();
                addStatusMenuItem(menu, [path], event);
                addCutMenuItem(menu, [path]);
                menu.addSeparator();
                // The project card (manuscript root) opens the on-demand Scene overview of the whole manuscript.
                if (path === activePath) {
                    menu.addItem(item => item.setTitle('Scene overview').setIcon('table-2').onClick(() => {
                        void plugin.openSceneOverview().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    menu.addItem(item => item.setTitle('Chapter overview').setIcon('layers').onClick(() => {
                        void plugin.openChapterOverview().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    menu.addItem(item => item.setTitle('Snapshots').setIcon('history').onClick(() => {
                        void plugin.openSnapshots().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    menu.addItem(item => item.setTitle('Beat sheet').setIcon('list-checks').onClick(() => {
                        void plugin.openBeatSheet().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    menu.addItem(item => item.setTitle('Knowledge').setIcon('book-key').onClick(() => {
                        void plugin.openKnowledge().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    menu.addItem(item => item.setTitle('Relationships').setIcon('waypoints').onClick(() => {
                        void plugin.openRelationships().catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    }));
                    const projectId = plugin.planning.activeScope?.projectId;
                    menu.addItem(item => item.setTitle('Story structure').setIcon('trending-up')
                        .setDisabled(!projectId || !plugin.planning.baseAvailable('story-structure')).onClick(() => {
                            if (projectId) void plugin.planning.openStoryStructureBase(projectId)
                                .catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                        }));
                    menu.addSeparator();
                    const bookId = plugin.getActiveProject()?.id;
                    menu.addItem(item => item.setTitle('Undo last manuscript restructuring').setIcon('undo-2')
                        .setDisabled(!plugin.restructuring.canUndo(bookId)).onClick(() => { void plugin.restructuring.undo(); }));
                    if (plugin.restructuring.hasPending(bookId)) menu.addItem(item => item.setTitle('Review interrupted restructuring').setIcon('alert-triangle')
                        .onClick(() => { void plugin.restructuring.reviewRecovery(); }));
                    menu.addSeparator();
                }
            }

            if (targetNode) {
				if (!isFolderNode) {
					addStatusMenuItem(menu, [path], event);
					addCutMenuItem(menu, [path]);
					menu.addSeparator();
				}
                if (path !== '/') {
                    menu.addItem((item) => {
                        item.setTitle('Rename').setIcon('pencil').onClick(() => openBinderRename(plugin, path));
                    });
                }
                menu.addItem((item) => {
                    item.setTitle('Create snapshot').setIcon('camera').onClick(() => {
						const scope = plugin.getActiveSnapshotScope();
						if (scope) new CreateSnapshotModal(app, plugin.snapshots, targetNode, scope).open();
                    });
                });
                menu.addItem((item) => {
                    item.setTitle('Review snapshots').setIcon('history').onClick(() => {
                        void plugin.openSnapshots([path]).catch(error => new Notice(error instanceof Error ? error.message : String(error)));
                    });
                });
                menu.addItem((item) => {
                    item.setTitle('Restore from snapshot').setIcon('history').onClick(() => {
						const scope = plugin.getActiveSnapshotScope();
						if (scope) void RestoreSnapshotModal.openFor(app, plugin.snapshots, targetNode, scope, async () => {
                            if (!selectedFolderPath || (!containsPath(selectedFolderPath, targetNode.path) && !containsPath(targetNode.path, selectedFolderPath))) return;
                            const selectedFolder = selectedFolderPath === '/' ? app.vault.getRoot() : app.vault.getAbstractFileByPath(selectedFolderPath);
                            if (selectedFolder instanceof TFolder) await manuscriptManager.selectFolder(app, selectedFolderPath);
                            else manuscriptManager.clearSelection();
						});
                    });
                });
                menu.addSeparator();
            }

            if (isFolderNode) {
                // NEW OPTION D: Export Manuscript Folder to HTML Compilation
                menu.addItem((item) => {
                    item.setTitle('Export Manuscript to HTML')
                        .setIcon('download')
                        .onClick(() => {
                            if (targetNode instanceof TFolder) {
                                new ExportManuscriptModal(app, [targetNode], targetNode.name.replace(/^\d+_+/, '')).open();
                            }
                        });
                });
            }
            if (targetNode) {
                // The project card exports the whole manuscript; a folder or scene starts as the selection.
                menu.addItem(item => item.setTitle('Export (advanced)…').setIcon('file-output').onClick(() => plugin.compile.open([path])));
            }

            // Don't allow trashing the absolute active root folder itself
            if (path !== activePath && path !== '/') {
                // Add a clean dividing margin before the destructive actions block
                menu.addSeparator();

                // OPTION C: Move to Trash (Safeguarded by verification check layer)
                menu.addItem((item) => {
                    item.setTitle(isFolderNode ? 'Move Folder to Trash' : 'Move Scene to Trash')
                        .setIcon('trash')
                        .setWarning(true)
                        .onClick(() => {
                            const itemFileName = targetNode ? targetNode.name.replace(/^\d+_+/, '') : 'Selected Item';
                            
                            // FIXED: Replaced 'this.app' with the locally scoped 'app' variable
                            new DeleteConfirmationModal(app, itemFileName, isFolderNode, () => {
                                moveNodeToTrash(path);
                            }).open();
                        });
                });
            }

            menu.showAtMouseEvent(event);
        }

    // A clean confirmation modal to safeguard against accidental file/folder trashing
    class DeleteConfirmationModal extends Modal {
        private itemName: string;
        private isFolder: boolean;
        private onConfirm: () => void;
        private itemCount: number;
        private containsFolder: boolean;

        constructor(app: App, itemName: string, isFolder: boolean, onConfirm: () => void, itemCount = 1, containsFolder = isFolder) {
            super(app);
            this.itemName = itemName;
            this.isFolder = isFolder;
            this.onConfirm = onConfirm;
            this.itemCount = itemCount;
            this.containsFolder = containsFolder;
        }

        onOpen() {
            const { contentEl, titleEl } = this;
            const multiple = this.itemCount > 1;

            titleEl.setText(multiple ? 'Confirm Binder Deletion' : this.isFolder ? 'Confirm Folder Deletion' : 'Confirm Scene Deletion');
            titleEl.addClass('mod-warning'); // Adds a soft styling accent if supported by theme tokens

            contentEl.createEl('p', {
                text: multiple
                    ? `Are you sure you want to move ${this.itemName} to the manuscript Trash directory?`
                    : `Are you sure you want to move the ${this.isFolder ? 'folder' : 'scene'} "${this.itemName}" to the manuscript Trash directory?`
            });

            if (this.containsFolder) {
                const warningText = contentEl.createEl('p', {
                    text: '⚠️ Warning: This will safely move all scenes and subfolders nested within this directory structure as well.'
                });
                warningText.style.color = 'var(--text-warning)';
                warningText.style.fontSize = '0.9rem';
                warningText.style.fontWeight = '500';
            }

            const buttonRow = contentEl.createDiv();
            buttonRow.style.display = 'flex';
            buttonRow.style.justifyContent = 'flex-end';
            buttonRow.style.gap = '0.5rem';
            buttonRow.style.marginTop = '1.5rem';

            new ButtonComponent(buttonRow)
                .setButtonText('Cancel')
                .onClick(() => this.close());

            new ButtonComponent(buttonRow)
                .setButtonText(multiple ? `Move ${this.itemCount} Items to Trash` : this.isFolder ? 'Move Folder to Trash' : 'Move Scene to Trash')
                .setWarning() // Colors the action button native warning red
                .onClick(() => {
                    this.onConfirm();
                    this.close();
                });
        }

        onClose() {
            this.contentEl.empty();
        }
    }

    /** One combined export of Binder items (a folder, or a whole multi-selection) in Binder order. */
    class ExportManuscriptModal extends Modal {
        private items: TAbstractFile[];
        private fileName: string = '';
        private destinationPath: string = '/';

        constructor(app: App, items: TAbstractFile[], fileName: string) {
            super(app);
            this.items = items;
            this.fileName = fileName;
        }

        onOpen() {
            const { contentEl, titleEl } = this;
            titleEl.setText(this.items.length > 1 ? 'Export Binder Selection' : 'Export Manuscript Folder');

            // Start in the persisted folder; a missing one falls back to the vault root without forgetting it.
            const start = resolveExportFolder(plugin.settings.htmlExportFolder, path => this.app.vault.getAbstractFileByPath(path) instanceof TFolder);
            this.destinationPath = start.path;

            contentEl.createEl('p', { text: this.items.length > 1
                ? `Compile the ${this.items.length} selected Binder items, in Binder order, into one clean HTML document.`
                : `Compile and export the contents of "${this.fileName}" into a clean HTML document.` });

            const fileRow = contentEl.createDiv({ cls: 'scrivenings-modal-input-row' });
            fileRow.style.margin = '1rem 0';
            fileRow.createEl('label', { text: 'Output Filename (without extension):' }).style.display = 'block';
            
            const fileInput = new TextComponent(fileRow)
                .setValue(this.fileName)
                .setPlaceholder('manuscript-export')
                .onChange((val) => { this.fileName = val.trim(); });
            fileInput.inputEl.style.width = '100%';
            fileInput.inputEl.style.marginTop = '0.25rem';

            const destRow = contentEl.createDiv({ cls: 'scrivenings-modal-input-row' });
            destRow.style.margin = '1rem 0';
            destRow.createEl('label', { text: 'Export Destination Folder:' }).style.display = 'block';

            if (start.unavailable) destRow.createDiv({ cls: 'saga-export-folder-warning',
                text: `The last export folder "${start.unavailable}" is not available. The vault root is selected; choose another folder or restore it.` });

            // Saga's shared searchable folder picker; a pick is saved at once, as Settings folder pickers are.
            const destination = new Setting(destRow);
            addFolderPathInput(destination, this.app, this.destinationPath, async path => {
                this.destinationPath = path;
                await plugin.saveHtmlExportFolder(path);
            });
            destination.settingEl.addClass('saga-export-folder-setting');

            const settingInfo = destRow.querySelector('.setting-item-info');
            if (settingInfo) settingInfo.remove(); 

            const buttonRow = contentEl.createDiv();
            buttonRow.style.display = 'flex';
            buttonRow.style.justifyContent = 'flex-end';
            buttonRow.style.gap = '0.5rem';
            buttonRow.style.marginTop = '1.5rem';

            new ButtonComponent(buttonRow)
                .setButtonText('Cancel')
                .onClick(() => this.close());

            new ButtonComponent(buttonRow)
                .setButtonText('Export Document')
                .setCta()
                .onClick(async () => {
                    if (!this.fileName) return;
                    if (await this.executeHtmlExport()) this.close();
                });
        }

        /** Writes the export; false keeps the dialog open so the author can choose another folder. */
        private async executeHtmlExport(): Promise<boolean> {
            // The folder can disappear while the dialog is open; never let create() fail or guess another place.
            if (this.destinationPath !== '/' && !(this.app.vault.getAbstractFileByPath(this.destinationPath) instanceof TFolder)) {
                new Notice(`Export folder "${this.destinationPath}" is no longer available. Choose another folder.`, 6000);
                return false;
            }
            // Recursive folder contents plus selected Scenes, deduplicated and in Binder order.
            // An active Narrative lens applies as in the Binder: the export holds the scenes the Binder shows.
            const itemPaths = this.items.map(item => item.path);
            const allFiles = collectBinderScenes(this.app, itemPaths);
            const shown = new Set(binderLensScenes(allFiles.map(file => file.path), itemPaths).paths);
            let collectedFiles = allFiles.filter(file => shown.has(file.path));
            if (!collectedFiles.length && allFiles.length) {
                new Notice('No scene in this export matches the Narrative lens. Clear the lens to export everything.', 6000);
                return false;
            }
            // Cut scenes: the whole book (the project card) leaves them out; a selection includes what it covers and says so.
            const isCut = plugin.manuscriptCutPredicate();
            const wholeBook = itemPaths.some(path => path === activePath || path === '/');
            let includedCut = 0;
            if (wholeBook) {
                const kept = collectedFiles.filter(file => !isCut(file.path));
                if (!kept.length && collectedFiles.length) {
                    new Notice('Every scene in this export is cut from the manuscript. Return scenes to the manuscript or export a selection.', 6000);
                    return false;
                }
                collectedFiles = kept;
            } else includedCut = collectedFiles.filter(file => isCut(file.path)).length;

            // The shared export reader: the current text, including unsaved stack and native edits. A scene that
            // cannot be read, or whose open copies disagree, stops the export with the scene named; nothing is written.
            let htmlShellTemplate: string;
            try {
                const captured = await plugin.compile.readTexts(collectedFiles);
                htmlShellTemplate = quickHtmlDocument(this.fileName, captured.map(scene => scene.content));
            } catch (readError) {
                new Notice(readError instanceof Error ? readError.message : String(readError), 8000);
                return false;
            }

            const cleanExtensionName = this.fileName.endsWith('.html') ? this.fileName : `${this.fileName}.html`;
            const baseTargetDir = this.destinationPath === '/' ? '' : this.destinationPath;
            const fullDestinationFileWritePath = baseTargetDir === '' ? cleanExtensionName : `${baseTargetDir}/${cleanExtensionName}`;

            // Replacing a file is the author's explicit choice; declining keeps the dialog open to choose another name.
            // The file confirmed is the file written: a target that changed identity meanwhile is refused, never looked up again.
            const confirmedTarget = this.app.vault.getAbstractFileByPath(fullDestinationFileWritePath);
            if (confirmedTarget && !(confirmedTarget instanceof TFile)) {
                new Notice(`"${fullDestinationFileWritePath}" is a folder. Choose another name.`, 6000);
                return false;
            }
            if (confirmedTarget instanceof TFile
                && !await confirmAction(this.app, 'Replace existing file?', `"${fullDestinationFileWritePath}" already exists. Replace it with this export? Its current contents will be lost.`, 'Replace')) return false;

            try {
                const currentTarget = this.app.vault.getAbstractFileByPath(fullDestinationFileWritePath);
                if (currentTarget !== confirmedTarget || (confirmedTarget instanceof TFile && confirmedTarget.path !== fullDestinationFileWritePath)) {
                    new Notice(`"${fullDestinationFileWritePath}" changed while you were confirming. Nothing was written; export again.`, 8000);
                    return false;
                }
                if (confirmedTarget instanceof TFile) {
                    await this.app.vault.modify(confirmedTarget, htmlShellTemplate);
                } else {
                    await this.app.vault.create(fullDestinationFileWritePath, htmlShellTemplate);
                }

                // Native user success toast notifications
                new Notice(`🎉 Export complete! File compiled safely to: ${fullDestinationFileWritePath}`
                    + (includedCut ? `\nIncludes ${includedCut} cut ${includedCut === 1 ? 'scene' : 'scenes'}.` : ''), includedCut ? 8000 : 5000);
                await plugin.saveHtmlExportFolder(this.destinationPath);
                return true;
            } catch (fileWriteErr) {
                // Error confirmation dialog alerts
                new Notice(`❌ Export Failed! Please ensure the directory location remains accessible.`, 6000);
                console.error(`[Manuscript Export] Disk structural write mutation failed:`, fileWriteErr);
                return false;
            }
        }

        onClose() {
            this.contentEl.empty();
        }
    }
</script>

<div class="scrivenings-binder-container">
    <div class="scrivenings-binder-header">
        <div class="saga-binder-title-row">
            <span class="scrivenings-binder-title">Binder</span>
            {#if activePath}
                <!-- The lens lives in this existing row: an active lens adds a pill, never a line, so nothing below moves. -->
                <span class="saga-binder-lens-controls">
                    {#if lens && lensVisible}
                        <span class="saga-binder-lens-pill" title={lensSummary}>
                            <button
                                type="button"
                                class="saga-binder-lens-pill-open"
                                data-narrative-lens-toggle
                                aria-label={`${lensSummary}. Edit the narrative lens`}
                                aria-haspopup="dialog"
                                aria-expanded={lensOpen}
                                onclick={() => { lensOpen = !lensOpen; }}
                            >
                                <span class="saga-binder-lens-pill-icon" use:lucideIcon={'filter'} aria-hidden="true"></span>
                                <span class="saga-binder-lens-pill-count">{lensMatchedCount}<span class="saga-binder-lens-pill-of">/</span>{sceneTotal}</span>
                            </button>
                            <button type="button" class="saga-binder-lens-pill-clear" aria-label="Clear narrative lens" title="Clear narrative lens"
                                use:lucideIcon={'x'} onclick={() => plugin.narrativeLens.clear()}></button>
                        </span>
                    {/if}
                    <button
                        type="button"
                        class="clickable-icon saga-binder-lens-button"
                        class:is-active={Boolean(lensVisible)}
                        class:is-open={lensOpen}
                        bind:this={lensButton}
                        data-narrative-lens-toggle
                        aria-label={lensVisible ? `Narrative lens. ${lensSummary}` : 'Narrative lens'}
                        aria-haspopup="dialog"
                        aria-expanded={lensOpen}
                        title={lensVisible ? `Narrative lens\n${lensSummary}` : 'Narrative lens'}
                        onclick={() => { lensOpen = !lensOpen; }}
                    >
                        <span class="saga-binder-lens-button-icon" use:lucideIcon={'filter'} aria-hidden="true"></span>
                    </button>
                </span>
                {#if lensOpen && lensButton}
                    <LensDialog controller={plugin.narrativeLens} anchor={lensButton} onclose={closeLens} />
                {/if}
            {/if}
        </div>
        {#if activePath}
            {@const rootTitle = rootFolderName.replace(/^\d+_+/, '')}
            {@const headerTitle = projectName || rootTitle}
            <!-- The project card is the root row: same selection, stacking, context menu and statuses. -->
            <div class="saga-binder-project-row">
                <button
                    type="button"
                    class="scrivenings-tree-node root-node saga-binder-project"
                    class:has-cover={Boolean(coverSrc)}
                    class:is-active={selectedFolderPath === activePath}
                    class:is-selected={multiSelected.has(activePath)}
                    onclick={(e) => handleNodeClick(activePath, true, e)}
                    oncontextmenu={(e) => handleFolderContextMenu(activePath, e)}
                    use:binderTitleTooltip={headerTitle === rootTitle ? headerTitle : `${headerTitle} (${rootTitle})`}
                >
                    {#if coverSrc}
                        <span class="saga-binder-cover-frame">
                            <img class="saga-binder-cover" src={coverSrc} alt="" draggable="false" onerror={() => { coverSrc = null; }} />
                        </span>
                    {/if}
                    <span class="saga-binder-project-text">
                        <span class="saga-binder-project-label"><span class="saga-binder-project-label-icon" use:lucideIcon={'book-open'} aria-hidden="true"></span>Project</span>
                        <span class="node-text saga-binder-project-name">{headerTitle}</span>
                        <!-- Groups share one row when they fit and wrap otherwise; a wrapped group's leading divider is clipped. -->
                        <span class="saga-binder-project-stats">
                            <span class="saga-binder-stats-row">
                                {#if projectStats.words}
                                    <span class="saga-binder-stats-group" title={cutWords ? `${cutWords.toLocaleString()} ${cutWords === 1 ? 'word' : 'words'} cut` : undefined}>
                                        <span class="saga-binder-stats-icon" use:lucideIcon={'file-text'} aria-hidden="true"></span>
                                        <span>{projectStats.words}</span>
                                    </span>
                                {/if}
                                <span class="saga-binder-stats-group">
                                    <span class="saga-binder-stats-icon" use:lucideIcon={'layers'} aria-hidden="true"></span>
                                    {#each projectStats.structure as part, index}
                                        {#if index}<span class="saga-binder-stats-dot" aria-hidden="true">•</span>{/if}<span>{part}</span>
                                    {/each}
                                </span>
                            </span>
                        </span>
                    </span>
                    {#if statusesFor(activePath).length}<span class="node-statuses">
                        {#each statusesFor(activePath) as status (status.id)}
                            <span class="node-status" use:lucideIcon={status.icon} title={status.name} style={`color: ${status.color};`}></span>
                        {/each}
                    </span>{/if}
                </button>
            </div>
        {/if}
    </div>

    <div class="scrivenings-binder-body">
        {#if seriesProjects.length > 1}
            <nav class="scrivenings-series-ribbon" aria-label="Series projects" onscroll={() => dismissBinderTitleTooltip()}>
                {#each seriesProjects as project (project.id)}
                    <button
                        type="button"
                        class="scrivenings-series-ribbon-button"
                        class:is-active={project.id === activeProjectId}
                        aria-label={`Switch to ${project.name}`}
                        aria-current={project.id === activeProjectId ? 'page' : undefined}
                        use:binderTitleTooltip={project.name}
                        onclick={() => activateSeriesProject(project.id)}
                    >{project.seriesOrder}</button>
                {/each}
            </nav>
        {/if}

        <!-- svelte-ignore a11y_no_static_element_interactions -->
        <div class="scrivenings-binder-tree" bind:this={binderTreeElement} onwheel={handleBinderWheel} onscroll={handleBinderScroll}>
        {#if !activePath}
            <div class="scrivenings-binder-notice">
                <p>Please configure your manuscript root directory path in the plugin settings view.</p>
            </div>
        {:else}
            <div class="scrivenings-tree-wrapper">
                {#if cachedNodes.length === 0}
                    <div class="scrivenings-binder-notice small">
                        <p>No subdirectories or markdown documents detected inside this path target.</p>
                    </div>
                {:else if lensVisible && lensVisible.size === 0}
                    <div class="scrivenings-binder-notice small saga-binder-lens-empty">
                        <p>No scenes match this narrative lens.</p>
                        <button type="button" onclick={() => plugin.narrativeLens.clear()}>Clear lens</button>
                    </div>
                {:else}
                    <div class="scrivenings-tree-children">
                        {#each cachedNodes as node (node.path)}
                            <!-- Skip rendering if tucked inside a collapsed parent path layout -->
                            {#if !isNodeHiddenByCollapse(node.path) && !isNodeHiddenByLens(node.path)}
                                {@const layout = rowLayouts.get(node.path) ?? { depth: 1, topLevel: true, last: false, stripe: false, divider: false, guides: [] }}
                                <div
                                    class="scrivenings-tree-row"
                                    class:has-divider={layout.divider}
                                    class:is-scene-row={!node.isFolder}
                                    class:is-stripe={!node.isFolder && layout.stripe}
                                    style={`--binder-depth: ${layout.depth};`}
                                >
                                {#each layout.guides as level (level)}
                                    <span class="saga-binder-guide" style={`--binder-guide-depth: ${level};`} aria-hidden="true"></span>
                                {/each}
                                {#if !layout.topLevel}
                                    <span
                                        class="saga-binder-guide is-own"
                                        class:is-last={layout.last}
                                        class:is-file={!node.isFolder}
                                        style={`--binder-guide-depth: ${layout.depth};`}
                                        aria-hidden="true"
                                    ></span>
                                {/if}
                                <button
                                    type="button"
                                    class="scrivenings-tree-node"
                                    class:is-folder={node.isFolder}
                                    class:is-file={!node.isFolder}
                                    class:is-active={node.isFolder && selectedFolderPath === node.path}
                                    class:is-current-note={!node.isFolder && activeNotePath === node.path}
                                    class:is-active-chapter={node.isFolder && activeChapterPath === node.path && selectedFolderPath !== node.path}
                                    class:is-selected={multiSelected.has(node.path)}
                                    class:is-outside-lens={isOutsideLens(node.path, node.isFolder)}
                                    class:is-cut={isCutPath(node.path)}
                                    class:is-dragging-source={draggingNodePath === node.path || draggingGroupPaths.includes(node.path)}
                                    class:is-group-drop={dragOverNodePath === node.path && draggingGroupPaths.length > 0}
                                    class:drag-marker-top={dragOverNodePath === node.path && dropPosition === 'top'}
                                    class:drag-marker-inside={dragOverNodePath === node.path && dropPosition === 'inside'}
                                    class:drag-marker-bottom={dragOverNodePath === node.path && dropPosition === 'bottom'}
                                    data-binder-path={node.path}
                                    data-binder-folder={node.isFolder}
                                    style={`--binder-depth: ${layout.depth};`}
                                    onclick={(e) => handleNodeClick(node.path, node.isFolder, e)}
                                    onmousedown={(e) => { if (e.button === 1 && !node.isFolder) e.preventDefault(); }}
                                    onauxclick={(e) => handleNodeAuxClick(node.path, node.isFolder, e)}
                                    oncontextmenu={(e) => handleFolderContextMenu(node.path, e)}
                                    onpointerdown={(e) => handlePointerDown(node.path, e)}
                                    use:binderTitleTooltip={node.title.replace(/^\d+_+/, '')}
                                >
                                    <!-- Interactive collapse control exclusively for folders -->
                                    {#if node.isFolder}
                                        <span
                                            class="collapse-chevron"
                                            class:is-collapsed={collapsedFolders[node.path]}
                                            use:collapseIcon={Boolean(collapsedFolders[node.path])}
                                            onclick={(e) => toggleFolderCollapse(node.path, e)}
                                            onkeydown={(e) => handleCollapseKeydown(node.path, e)}
                                            role="button"
                                            tabindex="0"
                                            aria-label={collapsedFolders[node.path] ? `Expand ${node.title.replace(/^\d+_+/, '')}` : `Collapse ${node.title.replace(/^\d+_+/, '')}`}
                                            aria-expanded={!collapsedFolders[node.path]}
                                            title={collapsedFolders[node.path] ? 'Expand folder' : 'Collapse folder'}
                                        ></span>
                                    {:else}
                                        <span class="collapse-chevron spacer" aria-hidden="true"></span>
                                    {/if}

                                    <span class="node-icon" class:is-folder-icon={node.isFolder} use:lucideIcon={node.isFolder ? 'folder' : 'file-text'} aria-hidden="true"></span>
									<span class="node-text">{node.title.replace(/^\d+_+/, '')}</span>
									{#if isOutsideLens(node.path, node.isFolder)}<span class="saga-binder-outside-lens" use:lucideIcon={'eye'} title="Outside the narrative lens" aria-label="Outside the narrative lens" role="img"></span>{/if}
									{#if isCutPath(node.path)}<span class="saga-binder-cut" use:lucideIcon={'scissors'} title={cutTooltip(node.path)} aria-label={cutTooltip(node.path)} role="img"></span>{/if}
									{#if statusesFor(node.path).length}<span class="node-statuses">
										{#each statusesFor(node.path) as status (status.id)}
											<span class="node-status" use:lucideIcon={status.icon} title={status.name} style={`color: ${status.color};`}></span>
										{/each}
									</span>{/if}
								</button>
								</div>
                            {/if}
                        {/each}
                    </div>
                {/if}
            </div>
        {/if}
        </div>
    </div>
</div>

<style>
    :global(.scrivenings-binder-container) {
        display: flex;
        flex-direction: column;
        width: 100%;
        height: 100%;
        background-color: var(--background-secondary);
        font-family: var(--font-interface);
        font-size: var(--nav-item-size, 13px) !important;
    }

    /* The view's own content padding is dropped; the header and tree set their own compact spacing. */
    :global(.saga-binder-view-content) {
        display: flex !important;
        flex-direction: column !important;
        padding: 0 !important;
    }

    :global(.scrivenings-binder-header) {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        gap: 0.4rem;
        padding: 0.55rem 0.9rem 0.65rem 0.6rem;
        border-bottom: 1px solid var(--background-modifier-border);
    }

    /* The lens controls sit at the far right of the "Binder" label row, clear of the project card. An active lens adds a
       pill to this row (never a line), so the card and tree never move; the label truncates before the controls do. */
    :global(.saga-binder-title-row) {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 0.5rem;
        min-height: 26px;
    }
    :global(.saga-binder-title-row .scrivenings-binder-title) {
        min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }
    :global(.saga-binder-lens-controls) {
        display: inline-flex;
        align-items: center;
        gap: 4px;
        flex: 0 0 auto;
        margin-left: auto;
    }
    :global(.saga-binder-lens-button) {
        flex: 0 0 auto;
        padding: 4px;
    }
    :global(.saga-binder-lens-button-icon) { display: inline-flex; }
    :global(.saga-binder-lens-button-icon svg) { width: 16px; height: 16px; }
    :global(.saga-binder-lens-button.is-active), :global(.saga-binder-lens-button.is-open) {
        color: var(--interactive-accent);
        background-color: color-mix(in srgb, var(--interactive-accent) 12%, transparent);
    }
    :global(.saga-binder-lens-pill) {
        display: inline-flex;
        align-items: center;
        height: 22px;
        border-radius: 999px;
        font-size: var(--font-ui-smaller);
        color: var(--text-normal);
        background: color-mix(in srgb, var(--interactive-accent) 10%, transparent);
        border: 1px solid color-mix(in srgb, var(--interactive-accent) 28%, var(--background-modifier-border));
        overflow: hidden;
    }
    :global(.saga-binder-lens-pill button) {
        display: inline-flex;
        align-items: center;
        height: 100%;
        padding: 0;
        border: 0;
        border-radius: 0;
        box-shadow: none;
        background: transparent;
        color: inherit;
        font-size: inherit;
    }
    :global(.saga-binder-lens-pill-open) { gap: 4px; padding: 0 3px 0 8px !important; font-variant-numeric: tabular-nums; }
    :global(.saga-binder-lens-pill-icon) { display: inline-flex; color: var(--interactive-accent); }
    :global(.saga-binder-lens-pill-icon svg) { width: 12px; height: 12px; }
    :global(.saga-binder-lens-pill-of) { margin: 0 1px; color: var(--text-muted); }
    :global(.saga-binder-lens-pill-clear) { justify-content: center; width: 20px; color: var(--text-muted) !important; }
    :global(.saga-binder-lens-pill-clear svg) { width: 11px; height: 11px; }
    :global(.saga-binder-lens-pill button:hover), :global(.saga-binder-lens-pill button:focus-visible) {
        background: color-mix(in srgb, var(--interactive-accent) 14%, transparent);
        color: var(--text-normal) !important;
    }
    :global(.saga-binder-lens-empty button) { margin-top: 0.4rem; }
    /* A scene shown although outside the lens (opened, created or still stacked): muted, with an eye marker. */
    :global(.scrivenings-tree-node.is-outside-lens .node-text) { color: var(--text-faint); font-style: italic; }
    :global(.saga-binder-outside-lens) { display: inline-flex; flex: 0 0 auto; color: var(--text-faint); margin-left: 4px; }
    :global(.saga-binder-outside-lens svg) { width: 12px; height: 12px; }
    /* Cut from the manuscript (directly or with its folder): a faint, struck-through title and a scissors marker.
       Text only, like the lens state, so every background and accent-bar state stays readable. */
    :global(.scrivenings-tree-node.is-cut .node-text) { color: var(--text-faint); text-decoration: line-through; }
    :global(.saga-binder-cut) { display: inline-flex; flex: 0 0 auto; color: var(--text-faint); margin-left: 4px; }
    :global(.saga-binder-cut svg) { width: 12px; height: 12px; }

    :global(.scrivenings-binder-title) {
        font-size: 0.85rem;
        font-weight: 600;
        text-transform: uppercase;
        letter-spacing: 0.16em;
        color: var(--text-muted);
        padding: 0 0.3rem;
    }

    :global(.scrivenings-binder-body) {
        display: flex;
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
    }

    :global(.scrivenings-series-ribbon) {
        box-sizing: border-box;
        display: flex;
        flex: 0 0 34px;
        flex-direction: column;
        align-items: center;
        gap: 4px;
        width: 34px;
        min-height: 0;
        padding: 0.5rem 4px;
        overflow-x: hidden;
        overflow-y: auto;
        border-right: 1px solid var(--background-modifier-border);
        background-color: var(--background-secondary-alt);
    }

    :global(.scrivenings-series-ribbon-button) {
        display: inline-flex;
        flex: 0 0 26px;
        align-items: center;
        justify-content: center;
        width: 26px;
        height: 26px;
        margin: 0;
        padding: 0;
        border: 1px solid transparent;
        border-radius: var(--radius-s);
        color: var(--text-muted);
        background: transparent;
        box-shadow: none;
        font-size: var(--font-ui-small);
        font-weight: 600;
        line-height: 1;
        cursor: pointer;
    }

    :global(.scrivenings-series-ribbon-button:hover),
    :global(.scrivenings-series-ribbon-button:focus-visible) {
        color: var(--text-normal);
        background-color: var(--background-modifier-hover);
    }

    :global(.scrivenings-series-ribbon-button:focus-visible) {
        outline: 2px solid var(--background-modifier-border-focus, var(--interactive-accent));
        outline-offset: -2px;
    }

    :global(.scrivenings-series-ribbon-button.is-active) {
        border-color: var(--interactive-accent);
        color: var(--text-on-accent);
        background-color: var(--interactive-accent);
    }


    :global(.scrivenings-binder-tree) {
        flex: 1 1 auto;
        min-width: 0;
        min-height: 0;
        overflow-y: auto;
        padding: 0.35rem 0.4rem 0.75rem;
    }

    :global(.scrivenings-tree-wrapper) {
        display: flex;
        flex-direction: column;
        align-items: stretch;
        justify-content: flex-start;
        width: 100%;
    }

    :global(.scrivenings-tree-children) {
        display: flex;
        flex-direction: column;
        width: 100%;
    }

	:global(.scrivenings-tree-row) {
		position: relative !important;
		width: 100% !important;
	}

    /* Project card: the root row, full panel width in the header. Sized with container units so it scales with the panel. */
    :global(.saga-binder-project-row) {
        container-type: inline-size;
    }
    /* A quiet card: hairline accent-tinted border and a faint accent wash toward one corner. Selection is shown by
       the card's own tint and border — never the tree rows' left accent bar. */
    :global(.scrivenings-tree-node.saga-binder-project) {
        --saga-card-tint: 7%;
        --saga-card-border: 16%;
        align-items: center !important;
        gap: clamp(0.6rem, 4cqi, 1.1rem);
        height: auto !important;
        min-height: 3rem;
        padding: clamp(0.55rem, 3cqi, 0.8rem) clamp(0.6rem, 3.5cqi, 0.95rem) !important;
        border: 1px solid color-mix(in srgb, var(--interactive-accent) var(--saga-card-border), var(--background-modifier-border)) !important;
        border-radius: var(--radius-l, 10px) !important;
        background: linear-gradient(135deg,
            color-mix(in srgb, var(--text-normal) 2.5%, transparent) 45%,
            color-mix(in srgb, var(--interactive-accent) var(--saga-card-tint), transparent)) !important;
        box-shadow: none !important;
        color: var(--text-normal) !important;
        font-weight: 400 !important;
        transition: border-color 0.12s ease, background-color 0.12s ease;
    }
    :global(.scrivenings-tree-node.saga-binder-project:hover) {
        --saga-card-tint: 11%;
        --saga-card-border: 26%;
        background-color: color-mix(in srgb, var(--text-normal) 2%, transparent) !important;
    }
    :global(.scrivenings-tree-node.saga-binder-project.is-active) {
        --saga-card-tint: 18%;
        --saga-card-border: 45%;
        background-color: color-mix(in srgb, var(--interactive-accent) 5%, transparent) !important;
        box-shadow: none !important;
        color: var(--text-normal) !important;
    }
    :global(.scrivenings-tree-node.saga-binder-project.is-selected) {
        --saga-card-tint: 24%;
        --saga-card-border: 55%;
        background-color: color-mix(in srgb, var(--interactive-accent) 16%, transparent) !important;
    }
    :global(.scrivenings-tree-node.saga-binder-project:focus-visible) {
        outline: 2px solid var(--background-modifier-border-focus, var(--interactive-accent));
        outline-offset: 1px;
    }
    /* The cover is shown whole inside a frame that grows with the panel width; the image never exceeds the frame. */
    :global(.saga-binder-cover-frame) {
        display: flex;
        flex: 0 0 auto;
        align-items: center;
        justify-content: center;
        width: clamp(3rem, 24cqi, 7.5rem);
        height: clamp(3.5rem, 26cqi, 7.5rem);
    }
    :global(.saga-binder-cover-frame .saga-binder-cover) {
        display: block;
        width: auto !important;
        height: auto !important;
        max-width: 100% !important;
        max-height: 100% !important;
        object-fit: contain;
        border-radius: var(--radius-s);
        box-shadow: 0 0 0 1px var(--background-modifier-border), var(--shadow-s);
        pointer-events: none;
    }
    :global(.saga-binder-project-text) {
        display: flex;
        flex: 1 1 auto;
        flex-direction: column;
        align-items: flex-start;
        gap: 0.3rem;
        min-width: 0;
    }
    :global(.saga-binder-project-label) {
        display: inline-flex;
        align-items: center;
        gap: 0.35rem;
        padding: 0.1rem 0.55rem;
        border: 1px solid color-mix(in srgb, var(--interactive-accent) 30%, var(--background-modifier-border));
        border-radius: 999px;
        color: var(--text-accent, var(--interactive-accent));
        font-size: var(--font-ui-smaller);
        font-weight: 600;
        letter-spacing: 0.14em;
        line-height: 1.5;
        text-transform: uppercase;
    }
    :global(.saga-binder-project-label-icon) {
        display: inline-flex;
    }
    :global(.saga-binder-project-label-icon svg) {
        width: 0.95em;
        height: 0.95em;
    }
    :global(.scrivenings-tree-node .saga-binder-project-name) {
        display: -webkit-box;
        -webkit-line-clamp: 2;
        -webkit-box-orient: vertical;
        flex: 0 0 auto;
        max-width: 100%;
        white-space: normal;
        overflow-wrap: anywhere;
        font-size: clamp(var(--font-ui-medium), 6cqi, 1.45rem);
        font-weight: 700;
        line-height: 1.2;
    }
    :global(.saga-binder-project-stats) {
        align-self: stretch;
        overflow: hidden;
        color: var(--text-muted);
        font-size: var(--font-ui-small);
        font-weight: 400;
        line-height: 1.4;
    }
    /* The row is pulled left by one divider slot, so a group that starts a line has its divider clipped. */
    :global(.saga-binder-stats-row) {
        display: flex;
        flex-wrap: wrap;
        row-gap: 0.15rem;
        margin-left: calc(-0.7rem - 1px);
    }
    :global(.saga-binder-stats-group) {
        display: inline-flex;
        flex-wrap: wrap;
        align-items: center;
        column-gap: 0.4rem;
        padding: 0 0.7rem;
        border-left: 1px solid var(--background-modifier-border);
        white-space: nowrap;
    }
    :global(.saga-binder-stats-icon) {
        display: inline-flex;
        color: var(--text-accent, var(--interactive-accent));
    }
    :global(.saga-binder-stats-icon svg) {
        width: 1.1em;
        height: 1.1em;
    }
    :global(.saga-binder-stats-dot) {
        color: var(--text-faint);
    }
    @container (max-width: 16rem) {
        :global(.saga-binder-project-label) {
            display: none;
        }
    }
    @container (max-width: 10.5rem) {
        :global(.saga-binder-cover-frame) {
            display: none;
        }
    }

    /* Folder groups are separated by subtle dividers, inset to the row's indent so ancestor guides stay unbroken. */
    :global(.scrivenings-tree-row.has-divider::before) {
        content: '';
        position: absolute;
        top: 0;
        right: 0;
        left: calc(0.25rem + (var(--binder-depth, 1) - 1) * 26px);
        height: 1px;
        background-color: var(--background-modifier-border);
        pointer-events: none;
    }
    :global(.scrivenings-tree-children) {
        border-bottom: 1px solid var(--background-modifier-border);
    }

    /* Scenes: a very faint band, alternating between siblings. State backgrounds sit on the row button above it. */
    :global(.scrivenings-tree-row.is-scene-row) {
        background-color: color-mix(in srgb, var(--text-normal) 2%, transparent);
    }
    :global(.scrivenings-tree-row.is-scene-row.is-stripe) {
        background-color: color-mix(in srgb, var(--text-normal) 3.5%, transparent);
    }

    /* Indent guides run under the parent's chevron (row indent 26px; chevron centre 17px left of the child's indent).
       Every nested row ends its guide with a tick and dot: just before a folder's chevron, or a Scene's icon. */
    :global(.saga-binder-guide) {
        position: absolute;
        top: 0;
        bottom: 0;
        left: calc(0.25rem + (var(--binder-guide-depth) - 1) * 26px - 17px);
        width: 1px;
        background-color: color-mix(in srgb, var(--text-faint) 55%, transparent);
        pointer-events: none;
    }
    :global(.saga-binder-guide.is-own.is-last) {
        bottom: 50%;
    }
    :global(.saga-binder-guide.is-own::before),
    :global(.saga-binder-guide.is-own::after) {
        content: '';
        position: absolute;
        background-color: inherit;
    }
    :global(.saga-binder-guide.is-own::before) {
        top: 50%;
        left: 0;
        width: 12px;
        height: 1px;
    }
    :global(.saga-binder-guide.is-own::after) {
        top: calc(50% - 2px);
        left: 11px;
        width: 4px;
        height: 4px;
        border-radius: 50%;
    }
    :global(.saga-binder-guide.is-own.is-file::before) {
        width: 30px;
    }
    :global(.saga-binder-guide.is-own.is-file::after) {
        left: 29px;
    }
    :global(.saga-binder-guide.is-own.is-last::before) {
        top: 100%;
    }
    :global(.saga-binder-guide.is-own.is-last::after) {
        top: calc(100% - 2px);
    }

    :global(.scrivenings-tree-node) {
		position: relative !important;
		box-sizing: border-box !important;
        display: flex !important;
        align-items: center !important;
        justify-content: flex-start !important;
        width: 100% !important;
        min-height: 28px;
        margin: 0 !important;
        padding: 0.15rem 0.35rem !important;
        padding-left: calc(0.25rem + (var(--binder-depth, 1) - 1) * 26px) !important;
        background: transparent !important;
        border: none !important;
        box-shadow: none !important;
        text-align: left !important;
        font-size: var(--nav-item-size, 13px) !important;
        color: var(--text-normal) !important;
        cursor: pointer !important;
        user-select: none !important;
        border-radius: var(--radius-s);
    }

    /* Clear, keyboard-visible folder disclosure control; files reserve the same leading slot. */
    :global(.collapse-chevron) {
        display: inline-flex;
        align-items: center;
        justify-content: center;
        flex: 0 0 18px;
        width: 18px;
        height: 22px;
        margin-right: 2px;
        color: var(--text-muted);
        cursor: pointer;
        border-radius: var(--radius-s);
        transition: color 0.1s ease, background-color 0.1s ease;
    }
    :global(.collapse-chevron svg) {
        width: 15px;
        height: 15px;
        stroke-width: 2.25;
    }
    :global(.collapse-chevron:hover),
    :global(.collapse-chevron:focus-visible) {
        color: var(--text-normal);
        background-color: var(--background-modifier-hover);
    }
    :global(.collapse-chevron:focus-visible) {
        outline: 2px solid var(--background-modifier-border-focus, var(--interactive-accent));
        outline-offset: -2px;
    }
    :global(.collapse-chevron.spacer) {
        pointer-events: none;
        visibility: hidden;
    }

    :global(.scrivenings-tree-node:hover) {
        background-color: var(--background-modifier-hover) !important;
    }

    /* FIXED SELECTED FOLDER STYLING: Beautiful semi-transparent purple background matching your accent colors */
    :global(.scrivenings-tree-node.is-active) {
        background-color: rgba(var(--interactive-accent-rgb, 47, 129, 247), 0.08) !important;
        color: var(--text-accent, var(--interactive-accent)) !important;
        font-weight: 600 !important;
        box-shadow: inset 3px 0 0 0 var(--interactive-accent) !important;
        border-radius: 0 4px 4px 0;
    }

    /* ACTIVE NOTE HIGHLIGHT: Neutral grey background to cleanly differentiate from active folders */
    :global(.scrivenings-tree-node.is-current-note) {
        background-color: var(--background-modifier-hover, rgba(255, 255, 255, 0.05)) !important;
        color: var(--text-normal) !important;
        font-weight: 500 !important;
        box-shadow: inset 3px 0 0 0 var(--interactive-accent) !important;
        border-radius: 0 4px 4px 0;
    }

    /* ACTIVE CHAPTER: the folder holding the active Scene while the stack spans several folders.
       A faint accent tint only: the accent bar stays reserved for the selected folder and active Scene. */
    :global(.scrivenings-tree-node.is-active-chapter) {
        background-color: color-mix(in srgb, var(--interactive-accent) 9%, transparent) !important;
        color: var(--text-normal) !important;
    }
    :global(.scrivenings-tree-node.is-active-chapter:hover) {
        background-color: color-mix(in srgb, var(--interactive-accent) 15%, transparent) !important;
    }

    /* MULTI-SELECTION: explicitly selected rows only. Background only, so the active-note
       accent bar, focus outline and drag markers (all box-shadow/outline) stay distinct. */
    :global(.scrivenings-tree-node.is-selected) {
        background-color: color-mix(in srgb, var(--interactive-accent) 22%, transparent) !important;
        color: var(--text-normal) !important;
    }
    :global(.scrivenings-tree-node.is-selected:hover) {
        background-color: color-mix(in srgb, var(--interactive-accent) 30%, transparent) !important;
    }

    :global(.scrivenings-tree-node.is-folder) {
        min-height: 30px;
        font-weight: 500 !important;
    }

    :global(.scrivenings-tree-node.is-file) {
        font-weight: 400 !important;
        color: var(--text-muted) !important;
    }

    :global(.scrivenings-tree-node.is-current-note.is-file) {
        color: var(--text-normal) !important;
    }

    :global(.node-icon) {
        flex: 0 0 16px;
        width: 16px;
        margin-right: 0.55rem !important;
        display: inline-flex !important;
        align-items: center !important;
        color: var(--text-faint);
    }
    :global(.node-icon svg) {
        width: 16px;
        height: 16px;
    }
    :global(.node-icon.is-folder-icon) {
        color: var(--color-yellow);
    }
    :global(.node-icon.is-folder-icon svg) {
        fill: color-mix(in srgb, var(--color-yellow) 80%, transparent);
    }

    :global(.node-text) {
		flex: 1 1 auto;
		min-width: 0;
        overflow: hidden;
        text-overflow: ellipsis;
        white-space: nowrap;
    }

	:global(.node-statuses) {
		display: inline-flex;
		flex: 0 0 auto;
		align-items: center;
		justify-content: flex-end;
		margin-left: 6px;
		padding: 2px 0;
		column-gap: 7px !important;
	}
	:global(.node-status) {
		display: inline-flex;
		align-items: center;
		justify-content: center;
		width: 16px;
		height: 16px;
		color: var(--text-muted);
	}
	:global(.node-status svg) { width: 14px; height: 14px; }

    :global(.scrivenings-binder-notice) {
        padding: 1rem;
        color: var(--text-muted);
        font-size: 0.85rem;
        text-align: center;
    }

    :global(.scrivenings-tree-node.drag-marker-top) {
        box-shadow: inset 0 3px 0 var(--interactive-accent) !important;
    }
    :global(.scrivenings-tree-node.drag-marker-inside) {
        background-color: color-mix(in srgb, var(--interactive-accent) 14%, transparent) !important;
        box-shadow: inset 0 0 0 2px var(--interactive-accent) !important;
    }
    :global(.scrivenings-tree-node.drag-marker-bottom) {
        box-shadow: inset 0 -3px 0 var(--interactive-accent) !important;
    }
    :global(.scrivenings-tree-node.drag-marker-top::after),
    :global(.scrivenings-tree-node.drag-marker-inside::after),
    :global(.scrivenings-tree-node.drag-marker-bottom::after) {
        position: absolute;
        right: 6px;
        top: 50%;
        z-index: 1;
        transform: translateY(-50%);
        padding: 1px 5px;
        border-radius: var(--radius-s);
        color: var(--text-on-accent);
        background: var(--interactive-accent);
        font-size: var(--font-ui-smaller);
        font-weight: 600;
        line-height: 1.4;
        pointer-events: none;
    }
    :global(.scrivenings-tree-node.drag-marker-top::after) {
        content: 'Above';
    }
    :global(.scrivenings-tree-node.drag-marker-inside::after) {
        content: 'Inside';
    }
    :global(.scrivenings-tree-node.drag-marker-bottom::after) {
        content: 'Below';
    }
    /* A group drag always appends at the end of the destination folder. */
    :global(.scrivenings-tree-node.is-group-drop.drag-marker-inside::after) {
        content: 'Inside, at end';
    }
    :global(.scrivenings-tree-node.is-group-drop.drag-marker-bottom::after) {
        content: 'End of folder';
    }

    :global(.scrivenings-tree-node.is-dragging-source) {
        opacity: 0.55;
    }

    :global(.binder-drag-preview) {
        position: fixed !important;
        inset: 0 auto auto 0 !important;
        width: min(18rem, calc(100vw - 24px)) !important;
        max-width: calc(100vw - 24px) !important;
        z-index: var(--layer-popover, 1000) !important;
        pointer-events: none !important;
        opacity: 0.9 !important;
        background: var(--background-secondary) !important;
        border: 1px solid var(--background-modifier-border-hover) !important;
        box-shadow: var(--shadow-s) !important;
    }

    :global(.binder-drag-count) {
        flex: 0 0 auto;
        margin-left: 6px;
        padding: 1px 6px;
        border-radius: var(--radius-s);
        color: var(--text-on-accent);
        background: var(--interactive-accent);
        font-size: var(--font-ui-smaller);
        font-weight: 600;
    }

    :global(body.is-binder-pointer-dragging),
    :global(body.is-binder-pointer-dragging *) {
        cursor: grabbing !important;
    }
</style>
