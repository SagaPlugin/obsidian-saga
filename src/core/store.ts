// src/store.ts

import { writable, get, type Writable } from 'svelte/store';
import { App, TFolder, TFile, type TAbstractFile } from 'obsidian';
import { containsPath, operationalFolderPaths } from '../snapshots/snapshot-paths';
import { binderSelectionScenePaths } from '../binder/binder-selection';
import { DEFAULT_NAME_OPTIONS, type NameGeneratorOptions, type NameGenerationBatch } from '../name-generator/name-generator';

import { SessionDrafts } from './session-drafts';

/**
 * Refused or failed-save text of Plot, Beat Sheet, Event details and Lore Details for this plugin session (D-10).
 * One registry keyed by project, target and field; the plugin moves drafts on vault renames and clears it on unload.
 */
export const sessionDrafts = new SessionDrafts();

/** Controller-owned session state; never cleared by manuscript/project transitions. */
export function createNameGeneratorSession() {
    return writable<{ options: NameGeneratorOptions; batch: NameGenerationBatch | null }>({ options: { ...DEFAULT_NAME_OPTIONS }, batch: null });
}

export interface ManuscriptNode {
    path: string;
    title: string;
    isFolder: boolean;
    order?: number; // Added to enable fluid layout sort priority adjustments
}

interface SagaWindow extends Window {
    scriveningsTargetFolderPath?: Writable<string>;
    scriveningsCurrentlySelectedNodes?: Writable<string[]>;
    scriveningsSelectedFolderPath?: Writable<string>;
    scriveningsFolderCache?: Writable<ManuscriptNode[]>;
    scriveningsStackTextBuffers?: Writable<Record<string, string>>;
    scriveningsActiveNotePath?: Writable<string>;
}

const targetWindow = window as SagaWindow;
targetWindow.scriveningsTargetFolderPath ??= writable<string>('');
targetWindow.scriveningsCurrentlySelectedNodes ??= writable<string[]>([]);
targetWindow.scriveningsSelectedFolderPath ??= writable<string>('');
targetWindow.scriveningsFolderCache ??= writable<ManuscriptNode[]>([]);
targetWindow.scriveningsStackTextBuffers ??= writable<Record<string, string>>({});
targetWindow.scriveningsActiveNotePath ??= writable<string>('');

export const targetFolderPath = targetWindow.scriveningsTargetFolderPath;
export const currentlySelectedNodes = targetWindow.scriveningsCurrentlySelectedNodes;
export const selectedFolderPathStore = targetWindow.scriveningsSelectedFolderPath;
export const folderCache = targetWindow.scriveningsFolderCache;
export const stackTextBuffers = targetWindow.scriveningsStackTextBuffers;

export type StackTextBufferEvent =
    | { type: 'replace'; buffers: Record<string, string> }
    | { type: 'update'; path: string; text: string }
    | { type: 'remove'; path: string };

/**
 * Stacked scenes whose editor could not start, with a readable reason. A failed scene has no text buffer, so
 * analysis, metrics and Find read it as unavailable rather than empty, and it never counts as still loading.
 * Entries last while the scene stays selected; Retry clears its own entry and remounts that editor only.
 */
export const stackSceneFailures = writable<ReadonlyMap<string, string>>(new Map());

/** Record a failed scene editor: drop any text it published and mark the scene unavailable. */
export function markStackSceneFailed(path: string, reason: string): void {
    const buffers = get(stackTextBuffers);
    if (Object.prototype.hasOwnProperty.call(buffers, path)) {
        delete buffers[path];
        stackTextBuffers.set(buffers);
        for (const listener of stackTextBufferListeners) listener({ type: 'remove', path });
    }
    if (get(stackSceneFailures).get(path) === reason) return;
    stackSceneFailures.update(failures => new Map(failures).set(path, reason));
}

export function clearStackSceneFailure(path: string): void {
    if (!get(stackSceneFailures).has(path)) return;
    stackSceneFailures.update(failures => { const next = new Map(failures); next.delete(path); return next; });
}

/** Keep only the failures of scenes that remain stacked; their editors stay mounted, so the failure still holds. */
function retainStackSceneFailures(keep: (path: string) => boolean): void {
    const failures = get(stackSceneFailures);
    if (![...failures.keys()].some(path => !keep(path))) return;
    stackSceneFailures.set(new Map([...failures].filter(([path]) => keep(path))));
}

const stackTextBufferListeners = new Set<(event: StackTextBufferEvent) => void>();

export function subscribeStackTextBufferEvents(listener: (event: StackTextBufferEvent) => void): () => void {
    stackTextBufferListeners.add(listener);
    return () => stackTextBufferListeners.delete(listener);
}

export function replaceStackTextBuffers(buffers: Record<string, string>): void {
    stackTextBuffers.set(buffers);
    for (const listener of stackTextBufferListeners) listener({ type: 'replace', buffers });
}

export function updateStackTextBuffer(path: string, text: string): void {
    const buffers = get(stackTextBuffers);
    if (buffers[path] === text && Object.prototype.hasOwnProperty.call(buffers, path)) return;
    buffers[path] = text;
    stackTextBuffers.set(buffers);
    for (const listener of stackTextBufferListeners) listener({ type: 'update', path, text });
}

export const activeNotePathStore = targetWindow.scriveningsActiveNotePath;

/**
 * The applied narrative lens of the active project (see `binder/narrative-lens-controller.ts`), or null.
 * `matched` are the scenes its conditions select; `revealed` are items shown although outside it (created
 * or navigated to while it is active). Manuscript selection stacks only `matched` ∪ `revealed` scenes of a
 * selected folder; nothing about the notes themselves changes.
 */
export interface NarrativeLensState {
    projectId: string;
    root: string;
    matched: ReadonlySet<string>;
    revealed: ReadonlySet<string>;
    match: 'all' | 'any';
    chips: readonly { label: string; icon: string }[];
}

export const narrativeLensStore = writable<NarrativeLensState | null>(null);

/** The lens applying to the current root; a lens of another root never filters. */
function activeNarrativeLens(): NarrativeLensState | null {
    const lens = get(narrativeLensStore);
    return lens && lens.root === normalizedPath(get(targetFolderPath)) ? lens : null;
}

/** Folder-derived scenes pass when matched or revealed; explicitly named scenes always pass. */
function narrativeLensFilter(paths: string[], explicit: ReadonlySet<string> = new Set()): string[] {
    const lens = activeNarrativeLens();
    return lens ? paths.filter(path => lens.matched.has(path) || lens.revealed.has(path) || explicit.has(path)) : paths;
}

/**
 * The Binder's lens rule for another consumer of a Binder selection (Export (advanced)): the same scenes a selection
 * of these rows stacks. `applied` says whether a lens of the current root filtered anything at all.
 */
export function binderLensScenes(paths: readonly string[], rows: readonly string[]): { paths: string[]; applied: boolean } {
    return { paths: narrativeLensFilter([...paths], new Set(rows.map(normalizedPath))), applied: activeNarrativeLens() !== null };
}

/** Whether a Narrative lens currently filters the active manuscript. */
export function narrativeLensActive(): boolean {
    return activeNarrativeLens() !== null;
}

/** The last multi-selection committed through `selectPaths`, so applying or clearing a lens can re-stack it. */
let lastSelectedPaths: string[] | null = null;

export interface FolderCacheEvent {
    type: 'create' | 'delete' | 'rename';
    file: TAbstractFile;
    oldPath?: string;
}

export function normalizedPath(path: string): string {
    return path.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '').replace(/^\.$/, '');
}

function compareNodes(left: ManuscriptNode, right: ManuscriptNode): number {
    return left.path.localeCompare(right.path, undefined, { numeric: true, sensitivity: 'base' });
}

function isOperationalPath(paths: string[], path: string): boolean {
    return paths.some(operational => containsPath(operational, path));
}

function addFolderContents(results: ManuscriptNode[], folder: TFolder, operationalPaths: string[]): void {
    for (const child of folder.children ?? []) {
        if (isOperationalPath(operationalPaths, child.path)) continue;
        if (child instanceof TFile && child.extension === 'md') {
            results.push({ path: normalizedPath(child.path), title: child.basename, isFolder: false });
        } else if (child instanceof TFolder) {
            results.push({ path: normalizedPath(child.path), title: child.name, isFolder: true });
            addFolderContents(results, child, operationalPaths);
        }
    }
}

function findTargetFolder(app: App, currentPath: string): TFolder | null {
    const path = normalizedPath(currentPath);
    if (!path) return app.vault.getRoot();
    const exact = app.vault.getAbstractFileByPath(path);
    if (exact instanceof TFolder) return exact;
    return app.vault.getAllLoadedFiles().find(file => file instanceof TFolder && file.path.toLowerCase() === path.toLowerCase()) as TFolder | undefined ?? null;
}

export function refreshFolderCache(app: App, currentPath: string): void {
    const targetNode = findTargetFolder(app, currentPath);
    if (!targetNode) {
        folderCache.set([]);
        return;
    }

    const operationalPaths = operationalFolderPaths(currentPath);
    const flatResults: ManuscriptNode[] = [];
    addFolderContents(flatResults, targetNode, operationalPaths);
    flatResults.sort(compareNodes);
    folderCache.set(flatResults);
}

/** Apply a batch of vault structure events without traversing the entire manuscript root. */
export function updateFolderCacheForEvents(app: App, currentPath: string, events: FolderCacheEvent[]): void {
    if (!events.length) return;
    const root = normalizedPath(currentPath);
    const operationalPaths = operationalFolderPaths(currentPath);
    const nodes = new Map(get(folderCache).map(node => [node.path, node]));
    let changed = false;

    const removePath = (path: string): void => {
        const normalized = normalizedPath(path);
        for (const cachedPath of nodes.keys()) {
            if (containsPath(normalized, cachedPath)) changed = nodes.delete(cachedPath) || changed;
        }
    };
    const addFile = (file: TAbstractFile): void => {
        const path = normalizedPath(file.path);
        if (path === root || !containsPath(root, path) || isOperationalPath(operationalPaths, path)) return;
        if (file instanceof TFile && file.extension === 'md') {
            nodes.set(path, { path, title: file.basename, isFolder: false });
            changed = true;
        } else if (file instanceof TFolder) {
            nodes.set(path, { path, title: file.name, isFolder: true });
            changed = true;
            const descendants: ManuscriptNode[] = [];
            addFolderContents(descendants, file, operationalPaths);
            for (const descendant of descendants) {
                nodes.set(descendant.path, descendant);
                changed = true;
            }
        }
    };

    for (const event of events) {
        if (event.type === 'rename' && event.oldPath) removePath(event.oldPath);
        else if (event.type === 'delete') removePath(event.file.path);
        if (event.type !== 'delete') addFile(event.file);
    }

    if (!changed) return;
    const next = [...nodes.values()].filter(node => containsPath(root, node.path) && !isOperationalPath(operationalPaths, node.path));
    next.sort(compareNodes);
    folderCache.set(next);
}

function collectFolderScenes(folder: TFolder, operationalPaths: string[], results: TFile[]): void {
    for (const child of folder.children ?? []) {
        if (isOperationalPath(operationalPaths, child.path)) continue;
        if (child instanceof TFile && child.extension === 'md') results.push(child);
        else if (child instanceof TFolder) collectFolderScenes(child, operationalPaths, results);
    }
}

function resolveBinderItem(app: App, path: string): TAbstractFile | null {
    const normalized = normalizedPath(path);
    return normalized ? app.vault.getAbstractFileByPath(normalized) : app.vault.getRoot();
}

/**
 * Scenes covered by a set of Binder items: selected Scenes plus recursive folder
 * contents, deduplicated across overlapping ancestor/descendant selections, in Binder order.
 */
export function collectBinderScenes(app: App, paths: readonly string[]): TFile[] {
    const operationalPaths = operationalFolderPaths(get(targetFolderPath));
    const files = new Map<string, TFile>();
    const scenePaths = binderSelectionScenePaths(paths.map(normalizedPath), path => {
        const item = resolveBinderItem(app, path);
        const found: TFile[] = [];
        if (item instanceof TFile) {
            if (item.extension === 'md' && !isOperationalPath(operationalPaths, item.path)) found.push(item);
        } else if (item instanceof TFolder) {
            collectFolderScenes(item, operationalPaths, found);
        }
        for (const file of found) files.set(file.path, file);
        return found.map(file => file.path);
    });
    return scenePaths.map(path => files.get(path)!);
}

/**
 * Commit selection immediately. Each mounted editor loads through SceneDocuments;
 * live buffers for editors that remain selected stay authoritative.
 */
function commitSelectedPaths(collectedPaths: string[]): void {
    const newBuffers: Record<string, string> = {};
    const liveBuffers = get(stackTextBuffers);
    const livePaths = new Set(get(currentlySelectedNodes));
    for (const path of collectedPaths) {
        if (livePaths.has(path) && liveBuffers[path] !== undefined) newBuffers[path] = liveBuffers[path];
    }
    replaceStackTextBuffers(newBuffers);
    const selected = new Set(collectedPaths);
    retainStackSceneFailures(path => selected.has(path));
    currentlySelectedNodes.set(collectedPaths);
    const activePath = get(activeNotePathStore);
    if (!collectedPaths.includes(activePath)) activeNotePathStore.set(collectedPaths[0] ?? '');
}

export const manuscriptManager = {
    refresh: (app: App, path: string) => refreshFolderCache(app, path),

    selectScene: (filePath: string) => {
        const path = normalizedPath(filePath);
        lastSelectedPaths = null;
        selectedFolderPathStore.set('');
        currentlySelectedNodes.set([path]);
        activeNotePathStore.set(path);
    },

    /**
     * Commit a Binder multi-selection: the deduplicated union of selected Scenes and
     * folder contents in Binder order. A lone folder keeps ordinary folder selection.
     */
    selectPaths: async (app: App, paths: string[]): Promise<void> => {
        if (paths.length === 1 && paths[0] !== undefined && resolveBinderItem(app, paths[0]) instanceof TFolder) {
            return manuscriptManager.selectFolder(app, paths[0]);
        }
        selectedFolderPathStore.set('');
        lastSelectedPaths = [...paths];
        const explicit = new Set(paths.map(normalizedPath));
        commitSelectedPaths(narrativeLensFilter(collectBinderScenes(app, paths).map(file => normalizedPath(file.path)), explicit));
    },

    selectFolder: async (app: App, folderPath: string): Promise<void> => {
        const isRoot = !folderPath || folderPath.trim() === '' || folderPath.trim() === '/' || folderPath.trim() === '.';
        let normalized = folderPath.trim().replace(/\\/g, '/');
        while (normalized.startsWith('/')) normalized = normalized.slice(1);
        while (normalized.endsWith('/')) normalized = normalized.slice(0, -1);

        let targetNode = isRoot ? app.vault.getRoot() : app.vault.getAbstractFileByPath(normalized);
        if (!targetNode && !isRoot) {
            const allFiles = app.vault.getAllLoadedFiles();
            targetNode = allFiles.find(f => f instanceof TFolder && f.path.toLowerCase() === normalized.toLowerCase()) || null;
        }

        if (!(targetNode instanceof TFolder)) return;

        lastSelectedPaths = null;
        selectedFolderPathStore.set(isRoot ? '/' : normalizedPath(targetNode.path));

        const collectedFiles: TFile[] = [];
        collectFolderScenes(targetNode, operationalFolderPaths(get(targetFolderPath)), collectedFiles);
        // Sort files alphabetically/numerically by path
        collectedFiles.sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true, sensitivity: 'base' }));
        commitSelectedPaths(narrativeLensFilter(collectedFiles.map(f => f.path.replace(/\\/g, '/'))));
    },

    /**
     * Re-stacks the current folder or multi-selection after a narrative lens was applied, changed or cleared,
     * so a selected project or Chapter shows only its matching scenes, and every scene again once cleared.
     */
    reapplyNarrativeLens: async (app: App): Promise<void> => {
        const folder = get(selectedFolderPathStore);
        if (folder) return manuscriptManager.selectFolder(app, folder);
        if (lastSelectedPaths?.length) return manuscriptManager.selectPaths(app, lastSelectedPaths);
    },

    clearSelection: () => {
        lastSelectedPaths = null;
        replaceStackTextBuffers({});
        retainStackSceneFailures(() => false);
        currentlySelectedNodes.set([]);
        selectedFolderPathStore.set('');
        activeNotePathStore.set('');
    }
};

export function clearActiveProjectWorkingSet(): void {
    // A narrative lens is scoped to its project and never survives a project switch.
    narrativeLensStore.set(null);
    manuscriptManager.clearSelection();
    folderCache.set([]);
    targetFolderPath.set('');
}

export function migrateActiveWorkingPaths(oldPath: string, newPath: string): void {
    const migrate = (path: string): string => containsPath(oldPath, path) ? `${newPath}${path.slice(oldPath.length)}` : path;
    const configuredRoot = get(targetFolderPath);
    const root = migrate(configuredRoot);
    const operational = operationalFolderPaths(root);
    const eligible = (path: string): boolean => !configuredRoot || (containsPath(normalizedPath(root), normalizedPath(path)) && !isOperationalPath(operational, path));
    const selected = get(currentlySelectedNodes);
    // A moved scene gets a new editor, which opens it afresh; an earlier failure does not follow it.
    retainStackSceneFailures(path => !containsPath(oldPath, path));
    if (selected.some(path => containsPath(oldPath, path))) currentlySelectedNodes.set(selected.map(migrate).filter(eligible));
    selectedFolderPathStore.update(path => eligible(migrate(path)) ? migrate(path) : '');
    activeNotePathStore.update(path => eligible(migrate(path)) ? migrate(path) : get(currentlySelectedNodes)[0] ?? '');
    const buffers = get(stackTextBuffers);
    if (Object.keys(buffers).some(path => containsPath(oldPath, path))) {
        const migratedBuffers: Record<string, string> = {};
        for (const [path, text] of Object.entries(buffers)) {
            const next = migrate(path);
            if (eligible(next)) migratedBuffers[next] = text;
        }
        replaceStackTextBuffers(migratedBuffers);
    }
    const nodes = get(folderCache);
    if (nodes.some(node => containsPath(oldPath, node.path))) {
        folderCache.set(nodes.map(node => containsPath(oldPath, node.path) ? { ...node, path: migrate(node.path) } : node).filter(node => eligible(node.path)));
    }
}
