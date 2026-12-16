import { Notice, setIcon, setTooltip, TFile, type App, type EventRef, type Events, type Menu, type WorkspaceLeaf } from 'obsidian';
import { InlineSummaryEditor } from './planning-summary-editor';
import { configuredPathContains } from '../../core/projects';
import { validSceneId } from '../scenes/planning-scene-identity';
import type { StoryStructureId, StoryCatalogueResolver } from '../structure/planning-plot-structures';
import { scenePlotPoints, scenePlotPointTitle, beatAssignmentLabel, beatCardState, beatText } from '../planning-model';
import { SCENE_FIELDS } from '../scenes/planning-scene-fields';
import type { PlanningGeometryChange } from './planning-layout';
import type { ConnectedTextAddition } from './planning-connected-text';
import { creationColorForMetadata, PLANNING_COLORS, plotPointMarkerColor, semanticIdeaTrainEdgeIds, semanticRelationshipColor, withCreationColor } from './planning-colors';
import type { ScenePlotlineLine } from '../storylines/planning-plotline-membership';
import type { PlanningFocusIds } from '../storylines/planning-focus';
import { isThreadCanvasData, isThreadId, isThreadRole } from '../storylines/planning-threads';

/** This is the only module that reads or wraps undocumented native Canvas members. */
export const SAGA_SCENE_SUMMARY_PROPERTY = 'saga-summary';
export const SAGA_CANVAS_METADATA_KEY = 'saga';
const SCENE_CLASS = 'saga-planning-scene-card';
const SUMMARY_CLASS = 'saga-planning-scene-summary';
const FOOTER_CLASS = 'saga-planning-scene-footer';
const POV_PILL_COLOR = '#5287A5';
const PLOTLINE_LINE_CLASS = 'saga-planning-plotline-line';
const FOCUS_ACTIVE_CLASS = 'saga-focus-active';
/** Root marker: edge DOM was found, so unemphasized edges may be dimmed (nodes-only fallback otherwise). */
const FOCUS_EDGES_CLASS = 'saga-focus-edges';
const FOCUS_MATCH_CLASS = 'saga-focus-match';
const FOCUS_CONTEXT_CLASS = 'saga-focus-context';
const THREAD_CARD_CLASS = 'saga-planning-thread-card';
const THREAD_COLOR_PROPERTY = '--saga-thread-color';
/** Native Canvas triggers this after a connection is dropped on empty space: (menu, source node, temporary edge). */
const CONNECTION_DROP_MENU = 'canvas:node-connection-drop-menu';
/** Native Canvas triggers this at the end of a card's context menu: (menu, node). Verified in the installed bundle. */
const NODE_MENU = 'canvas:node-menu';
const CANVAS_SIDES = ['top', 'right', 'bottom', 'left'] as const;
export type CanvasSide = typeof CANVAS_SIDES[number];
const canvasSide = (value: unknown): CanvasSide | null => CANVAS_SIDES.find(side => side === value) ?? null;

/** Where a connection from a Thread card was dropped: the point, and the sides the native temporary edge used. */
export interface PlanningConnectionDrop { x: number; y: number; fromSide: CanvasSide; toSide: CanvasSide }

/** Derived Storylines presentation supplied by the service; the adapter only paints it. */
export interface PlanningStorylinePresentation {
	plotlineLine(scenePath: string): ScenePlotlineLine | null;
	/** Focus for this adapter's leaf; `snapshot` is read only when a Focus is set. */
	focusIds(snapshot: () => PlanningCanvasSnapshot | null): PlanningFocusIds | null;
	/** The Thread note's color, or null for the default Thread palette. */
	threadColor?(threadId: string): string | null;
}

/** `inherited`: the scene's context comes only from a connected Chapter (no direct edge); `title` names that Chapter. */
type ScenePlotPill = Readonly<{ label: string; color: string; inactive: boolean; inherited: boolean; title: string }>;

function scenePlotPillColor(value: unknown, canonical: string | undefined): string {
	if (typeof value === 'string') {
		const nativeColor = value.trim();
		if (/^#(?:[\da-f]{3}|[\da-f]{4}|[\da-f]{6}|[\da-f]{8})$/iu.test(nativeColor)) return nativeColor;
		if (/^[1-6]$/u.test(nativeColor)) return `rgb(var(--canvas-color-${nativeColor}))`;
		const channels = nativeColor.match(/^\s*(\d{1,3})\s*,\s*(\d{1,3})\s*,\s*(\d{1,3})\s*$/u);
		if (channels && channels.slice(1).every(channel => Number(channel) <= 255))
			return `rgb(${channels.slice(1).join(', ')})`;
		if (/^rgba?\(\s*\d{1,3}\s*,\s*\d{1,3}\s*,\s*\d{1,3}(?:\s*,\s*(?:0|1|0?\.\d+))?\s*\)$/iu.test(nativeColor))
			return nativeColor;
	}
	return canonical ?? '#5968BA';
}

export interface PlanningCanvasScope {
	projectId: string;
	manuscriptRoot: string;
	planningRoot: string;
	canvasPath: string;
}

export interface PlanningCanvasObject {
	id: string;
	type: string;
	filePath?: string;
	/** Current native TFile path; it can lead serialized `file` during a rename. */
	linkedFilePath?: string;
	data: Readonly<Record<string, unknown>>;
}

export interface PlanningCanvasSnapshot {
	projectId: string;
	canvasPath: string;
	nodes: readonly PlanningCanvasObject[];
	edges: readonly PlanningCanvasObject[];
	selectedIds: readonly string[];
}

/** V1 Planning identity and classification live under one native `saga` key. */
export type SagaCanvasMetadata =
	| Readonly<{ kind: 'scene'; sceneId: string; pendingCopyOf?: string; pendingDelete?: boolean }>
	| Readonly<{
		kind: 'chapter-group'; chapterId: string; folderPath?: string; summary?: string;
		/** Planning fields, read through `readChapterFields` (`chapters/chapter-fields.ts`): a malformed one reads as unset and never unmakes the Chapter. */
		purpose?: string; hook?: string; ending?: string; endingType?: string; change?: string; tone?: string;
	}>
	| Readonly<{
		kind: 'planning-card';
		cardId: string;
		type?: string;
		title?: string;
		category?: string;
		plotPointSubtype?: string;
		/** Story structure of a canonical Plot point (`planning-plot-structures.ts`); absent on legacy Eight-point plot cards. */
		plotPointStructure?: string;
		plotPointName?: string;
		plotPointStructureName?: string;
		plotPointIndex?: number;
		plotPointCount?: number;
		/**
		 * Beat Sheet planning state of a canonical beat card (decision D3: on the card, never in project settings).
		 * Read through `beatCardPlanning`, which ignores malformed values; absent means unset.
		 */
		plotPointDeveloped?: boolean;
		plotPointOmitted?: boolean;
		/** Personal placement target, 0–100% of the finished manuscript; equal ends are a point. Numbers, not an object, so native writes verify by value. */
		plotPointTargetStart?: number;
		plotPointTargetEnd?: number;
		/** `saga-scene-id` of one directly assigned scene that a Moment beat designates for pacing. */
		plotPointPrimaryScene?: string;
		/**
		 * Where Saga last put the card (CL-06 in docs/planning-module.md): while the card is exactly there, an assignment moves it next to
		 * its target. Plain numbers, since native writes are verified by value. Absent means the author placed it.
		 */
		plotPointPlacedX?: number;
		plotPointPlacedY?: number;
	}>
	| Readonly<{ kind: 'thread-event'; threadId: string; role: string; customRole?: string }>
	/**
	 * A container around the Chapters of one Act folder (the folder directly above Chapter folders). Never a Chapter: it
	 * takes no plot points, gives scenes no inheritance and routes no file. Holds no Summary or planning fields.
	 */
	| Readonly<{ kind: 'act-group'; actId: string; folderPath?: string }>;

export function readSagaCanvasMetadata(data: Readonly<Record<string, unknown>>): SagaCanvasMetadata | null {
	const value = data[SAGA_CANVAS_METADATA_KEY];
	if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
	const source = value as Record<string, unknown>;
	const id = source.kind === 'scene' ? source.sceneId
		: source.kind === 'chapter-group' ? source.chapterId
		: source.kind === 'planning-card' ? source.cardId
		: source.kind === 'thread-event' ? source.threadId
		: source.kind === 'act-group' ? source.actId : null;
	if (typeof id !== 'string' || !id.trim()) return null;
	if (source.kind === 'thread-event' && (!isThreadId(source.threadId) || !isThreadRole(source.role)
		|| source.customRole !== undefined && typeof source.customRole !== 'string')) return null;
	if (source.kind === 'scene' && source.pendingCopyOf !== undefined && typeof source.pendingCopyOf !== 'string') return null;
	if (source.kind === 'scene' && source.pendingDelete !== undefined && typeof source.pendingDelete !== 'boolean') return null;
	if ((source.kind === 'chapter-group' || source.kind === 'act-group') && source.folderPath !== undefined && typeof source.folderPath !== 'string') return null;
	if (source.kind === 'chapter-group' && source.summary !== undefined && typeof source.summary !== 'string') return null;
	if (source.kind === 'planning-card'
		&& ['type', 'title', 'category', 'plotPointSubtype', 'plotPointStructure', 'plotPointName', 'plotPointStructureName'].some(key => source[key] !== undefined && typeof source[key] !== 'string')) return null;
	return { ...source } as SagaCanvasMetadata;
}

export function mergeSagaCanvasMetadata(
	data: Readonly<Record<string, unknown>>,
	patch: SagaCanvasMetadata,
): Readonly<Record<string, unknown>> | null {
	const existing = data[SAGA_CANVAS_METADATA_KEY];
	if (existing !== undefined && readSagaCanvasMetadata(data) === null) return null;
	if (existing !== undefined && readSagaCanvasMetadata(data)?.kind !== patch.kind) return null;
	const merged = { ...(readSagaCanvasMetadata(data) ?? {}), ...patch };
	if (readSagaCanvasMetadata({ [SAGA_CANVAS_METADATA_KEY]: merged }) === null) return null;
	return { ...data, [SAGA_CANVAS_METADATA_KEY]: merged };
}

type RuntimeRecord = Record<string, unknown>;
type RuntimeMethod = (...args: unknown[]) => unknown;

interface NativeCanvasNode extends RuntimeRecord {
	id?: unknown;
	filePath?: unknown;
	file?: unknown;
	nodeEl?: unknown;
	contentEl?: unknown;
	getData?: unknown;
	mountContent?: unknown;
}

interface NativeCanvas extends RuntimeRecord {
	nodes?: unknown;
	edges?: unknown;
	selection?: unknown;
	getContainingNodes?: unknown;
	getEdgesForNode?: unknown;
}

interface NativeCanvasView extends RuntimeRecord {
	canvas?: unknown;
	contentEl?: unknown;
	file?: unknown;
}

function record(value: unknown): RuntimeRecord | null {
	return value !== null && (typeof value === 'object' || typeof value === 'function')
		? value as RuntimeRecord : null;
}

function element(value: unknown): HTMLElement | null {
	const candidate = record(value);
	return candidate && record(candidate.classList) && typeof candidate.appendChild === 'function'
		? value as HTMLElement : null;
}

function iterableValues(value: unknown): unknown[] {
	if (!value) return [];
	if (Array.isArray(value)) return value;
	const source = record(value);
	if (typeof source?.values !== 'function') return [];
	try {
		const values = (source.values as () => unknown).call(value);
		return values && typeof (values as Iterable<unknown>)[Symbol.iterator] === 'function'
			? Array.from(values as Iterable<unknown>) : [];
	} catch { return []; }
}

function nativeData(value: unknown): RuntimeRecord | null {
	const source = record(value);
	if (typeof source?.getData !== 'function') return null;
	try { return record((source.getData as RuntimeMethod).call(value)); }
	catch { return null; }
}

function nativeId(value: unknown): string | null {
	const source = record(value);
	const id = source?.id ?? nativeData(value)?.id;
	return typeof id === 'string' && id ? id : null;
}

function nativeFilePath(node: NativeCanvasNode, data: RuntimeRecord): string | null {
	const file = record(node.file);
	const path = data.file ?? node.filePath ?? file?.path;
	return typeof path === 'string' && path ? path : null;
}

function canvasItems(source: unknown, kind: 'node' | 'edge'): PlanningCanvasObject[] {
	const items: PlanningCanvasObject[] = [];
	for (const native of iterableValues(source)) {
		const data = nativeData(native);
		const id = nativeId(native);
		if (!data || !id) continue;
		const type = kind === 'edge' ? 'edge' : data.type;
		if (typeof type !== 'string') continue;
		const node = record(native);
		const filePath = type === 'file' && node ? nativeFilePath(node, data) : null;
		const linkedFilePath = type === 'file' && node ? record(node.file)?.path : null;
		items.push({ id, type, ...(filePath ? { filePath } : {}),
			...(typeof linkedFilePath === 'string' && linkedFilePath ? { linkedFilePath } : {}), data: { ...data } });
	}
	return items;
}

function canvasRuntime(view: NativeCanvasView): NativeCanvas | null {
	const canvas = record(view.canvas);
	return canvas && typeof record(canvas.nodes)?.values === 'function'
		&& typeof record(canvas.edges)?.values === 'function' ? canvas : null;
}

function scenePovPresentation(value: string): { label: string; target?: string } | null {
	const pov = value.trim();
	if (!pov) return null;
	const wikilink = pov.match(/^\[\[([\s\S]*)\]\]$/u);
	if (!wikilink) return { label: pov };
	const [rawTarget = '', ...rawAlias] = (wikilink[1] ?? '').split('|');
	const target = rawTarget.trim();
	const alias = rawAlias.join('|').trim();
	const path = target.split('#', 1)[0]?.split('^', 1)[0]?.trim() ?? '';
	const basename = path.split('/').at(-1)?.replace(/\.md$/iu, '').trim() ?? '';
	const label = alias || basename || pov;
	return { label, ...(target ? { target } : {}) };
}

/** One presenter owns only one native file-node instance and never edits Canvas data. */
class SceneSummaryPresenter {
	private editor: InlineSummaryEditor | null = null;
	private summaryOverride: string | undefined;
	private summaryEl: HTMLElement | null = null;
	/** Reserved bottom band with two fixed rows: POV/plot-point pills, then Plotline pills. */
	private footerEl: HTMLElement | null = null;
	private pillsEl: HTMLElement | null = null;
	private pillsSignature = '';
	private plotlineEl: HTMLElement | null = null;
	private plotlineSignature = '';
	private povOverride: string | undefined;
	private markedEl: HTMLElement | null = null;
	private originalMount: RuntimeMethod | null = null;
	private wrappedMount: RuntimeMethod | null = null;
	private mountWasOwn = false;
	private disposed = false;

	constructor(private app: App, readonly node: NativeCanvasNode, readonly filePath: string,
		private pills: () => readonly ScenePlotPill[] = () => [], private editing?: SummaryEditing,
		private plotlines: () => ScenePlotlineLine | null = () => null) {
		try { this.paint(); this.wrapMountContent(); }
		catch { this.clearPresentation(); throw new Error('Planning scene presentation failed.'); }
	}

	paint(summaryOverride?: string): void {
		if (this.disposed) return;
		if (summaryOverride !== undefined) this.summaryOverride = summaryOverride;
		const nodeEl = element(this.node.nodeEl);
		const contentEl = element(this.node.contentEl);
		// Without both native elements, leave the card entirely native.
		if (!nodeEl || !contentEl || !nodeEl.contains(contentEl)) {
			this.clearPresentation();
			return;
		}
		if (this.markedEl !== nodeEl) {
			this.markedEl?.classList.remove(SCENE_CLASS);
			this.markedEl = nodeEl;
		}
		// The class is applied before inserting UI and before future native mounts. CSS
		// hides a reconstructed native preview immediately, including during blur.
		nodeEl.classList.add(SCENE_CLASS);
		if (!this.summaryEl || this.summaryEl.parentElement !== contentEl) {
			this.editor?.dispose(); this.editor = null;
			this.summaryEl?.remove();
			const summaryEl = contentEl.ownerDocument.createElement('div');
			summaryEl.className = SUMMARY_CLASS;
			summaryEl.setAttribute('aria-label', 'Scene summary');
			contentEl.appendChild(summaryEl);
			this.summaryEl = summaryEl;
			if (this.editing) this.editor = new InlineSummaryEditor(summaryEl, this.editing.read, this.editing.write, summaryError);
		}
		const file = this.app.vault.getAbstractFileByPath(this.filePath);
		const frontmatter = file instanceof TFile ? record(this.app.metadataCache.getFileCache(file)?.frontmatter) : null;
		const raw: unknown = frontmatter?.[SAGA_SCENE_SUMMARY_PROPERTY];
		const summary = this.summaryOverride ?? (typeof raw === 'string' ? raw : '');
		const rawPov: unknown = frontmatter?.[SCENE_FIELDS.pov];
		const pov = scenePovPresentation(this.povOverride ?? (typeof rawPov === 'string' ? rawPov : ''));
		if (this.editor) this.editor.setText(summary);
		else if (this.summaryEl.textContent !== summary) this.summaryEl.textContent = summary;
		this.summaryEl.classList.toggle('is-empty', !summary);
		const labels = this.pills();
		if (!this.footerEl || this.footerEl.parentElement !== contentEl || this.pillsEl?.parentElement !== this.footerEl) {
			this.footerEl?.remove();
			this.footerEl = contentEl.ownerDocument.createElement('div');
			this.footerEl.className = FOOTER_CLASS;
			contentEl.appendChild(this.footerEl);
			this.pillsEl = contentEl.ownerDocument.createElement('div');
			this.pillsEl.className = 'saga-planning-plot-pills';
			this.footerEl.appendChild(this.pillsEl);
			this.plotlineEl = null;
			// A native mount replaced the container. Rebuild chips even when the edge
			// set is identical to the one rendered before the mount/reload.
			this.pillsSignature = '\u0001';
		}
		const pillsEl = this.pillsEl;
		const signature = JSON.stringify({ labels, pov });
		if (this.pillsSignature !== signature) {
			this.pillsSignature = signature;
			for (const child of Array.from(pillsEl.children)) child.remove();
			// POV first (the spec's card hierarchy): the row clips at the card edge instead of wrapping.
			if (pov) {
				const pill = contentEl.ownerDocument.createElement('span');
				pill.className = 'saga-planning-pov-pill'; pill.textContent = pov.label;
				pill.style.setProperty('--saga-planning-pill-color', POV_PILL_COLOR);
				pill.setAttribute('aria-label', `POV Character: ${pov.label}`);
				if (pov.target) pill.setAttribute('title', pov.target);
				pillsEl.appendChild(pill);
			}
			for (const { label, color, inactive, inherited, title } of labels) {
				const pill = contentEl.ownerDocument.createElement('span');
				pill.className = `saga-planning-plot-pill${inactive ? ' is-inactive' : ''}${inherited ? ' is-inherited' : ''}`; pill.textContent = label;
				pill.style.setProperty('--saga-planning-pill-color', color);
				pill.setAttribute('title', title);
				pillsEl.appendChild(pill);
			}
		}
		this.paintPlotlines();
	}

	/** One compact line of Plotline memberships below the pill row; repainted without rebuilding the pills. */
	paintPlotlines(): void {
		if (this.disposed || !this.footerEl) return;
		const line = this.plotlines();
		const signature = JSON.stringify(line);
		if (signature === this.plotlineSignature && (line ? this.plotlineEl?.parentElement === this.footerEl : !this.plotlineEl)) return;
		this.plotlineSignature = signature;
		this.plotlineEl?.remove(); this.plotlineEl = null;
		if (!line) return;
		const document = this.footerEl.ownerDocument;
		const lineEl = document.createElement('div');
		lineEl.className = PLOTLINE_LINE_CLASS;
		lineEl.setAttribute('aria-label', `Plotlines: ${line.title}`);
		lineEl.setAttribute('title', line.title);
		for (const { name, color } of line.shown) {
			// The pill itself carries the Plotline color (fill tint and border); neutral when uncolored.
			const item = document.createElement('span');
			item.className = `saga-planning-plotline-name${color ? '' : ' is-uncolored'}`;
			if (color) item.style.setProperty('--saga-storyline-color', color);
			item.textContent = name;
			lineEl.appendChild(item);
		}
		if (line.more) {
			const more = document.createElement('span');
			more.className = 'saga-planning-plotline-more'; more.textContent = `+${line.more}`;
			lineEl.appendChild(more);
		}
		this.footerEl.appendChild(lineEl);
		this.plotlineEl = lineEl;
	}
	metadataChanged(summary?: string, pov?: string): void {
		this.summaryOverride = summary;
		this.povOverride = pov;
		this.paint();
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.wrappedMount && this.node.mountContent === this.wrappedMount) {
			try {
				if (this.mountWasOwn) this.node.mountContent = this.originalMount;
				else delete this.node.mountContent;
			} catch { /* A read-only runtime method simply falls back to native rendering. */ }
		}
		this.clearPresentation();
	}

	private clearPresentation(): void {
		this.editor?.dispose(); this.editor = null;
		this.markedEl?.classList.remove(SCENE_CLASS);
		this.markedEl = null;
		this.summaryEl?.remove();
		this.summaryEl = null;
		this.footerEl?.remove(); this.footerEl = null; this.pillsEl = null;
		this.pillsSignature = '';
		this.plotlineEl = null; this.plotlineSignature = '';
	}

	private wrapMountContent(): void {
		const original = this.node.mountContent;
		if (typeof original !== 'function') return;
		this.originalMount = original as RuntimeMethod;
		this.mountWasOwn = Object.prototype.hasOwnProperty.call(this.node, 'mountContent');
		const wrapped: RuntimeMethod = (...args: unknown[]): unknown => {
			// Keep the class on the native shell before the preview is rebuilt.
			this.paint();
			const result = (original as RuntimeMethod).apply(this.node, args);
			this.paint();
			if (record(result) && typeof record(result)?.then === 'function') {
				void Promise.resolve(result).then(() => this.paint(), () => this.paint());
			}
			return result;
		};
		try { this.node.mountContent = wrapped; this.wrappedMount = wrapped; }
		catch { /* The view observer still handles native content replacement. */ }
	}
}

/**
 * Thread palette: one Saga class on the native node shell, plus the Thread note's color as a CSS variable
 * when it has one. Native `color`, text and data are never touched.
 */
class ThreadCardPresenter {
	private markedEl: HTMLElement | null = null;
	constructor(private node: NativeCanvasNode) {}
	paint(color: string | null): void {
		const nodeEl = element(this.node.nodeEl);
		if (nodeEl !== this.markedEl) { this.clear(); this.markedEl = nodeEl; }
		if (!nodeEl) return;
		nodeEl.classList.add(THREAD_CARD_CLASS);
		if (color) nodeEl.style.setProperty(THREAD_COLOR_PROPERTY, color);
		else nodeEl.style.removeProperty(THREAD_COLOR_PROPERTY);
	}
	dispose(): void { this.clear(); this.markedEl = null; }
	private clear(): void {
		this.markedEl?.classList.remove(THREAD_CARD_CLASS);
		this.markedEl?.style.removeProperty(THREAD_COLOR_PROPERTY);
	}
}

type SummaryEditing = { read: () => Promise<string>; write: (value: string, expected: string) => Promise<void> };
function summaryError(error: unknown): void { new Notice(error instanceof Error ? error.message : String(error)); }

/** Generic native-group presentation; metadata eligibility is supplied by the adapter. */
class GroupSummaryPresenter {
	/** Dedicated header band at the top of the group; the summary text inside it is the editing target. */
	private band: HTMLElement | null = null;
	private element: HTMLElement | null = null;
	private editor: InlineSummaryEditor | null = null;
	constructor(private node: NativeCanvasNode, private read: () => string, private editing: SummaryEditing) { this.paint(); }
	paint(): void {
		const root = element(this.node.nodeEl); if (!root) { this.dispose(); return; }
		if (this.band?.parentElement !== root) {
			this.dispose();
			const document = root.ownerDocument;
			this.band = document.createElement('div'); this.band.className = 'saga-planning-group-summary-band';
			const label = document.createElement('div'); label.className = 'saga-planning-group-summary-label'; label.textContent = 'Summary';
			this.element = document.createElement('div'); this.element.className = 'saga-planning-group-summary';
			this.element.setAttribute('aria-label', 'Group summary');
			this.band.appendChild(label); this.band.appendChild(this.element); root.appendChild(this.band);
			this.editor = new InlineSummaryEditor(this.element, this.editing.read, this.editing.write, summaryError);
		}
		const summary = this.read(); this.editor?.setText(summary); this.element?.classList.toggle('is-empty', !summary);
	}
	dispose(): void { this.editor?.dispose(); this.editor = null; this.band?.remove(); this.band = null; this.element = null; }
}

/** An adapter belongs to one live Canvas view, even when another leaf shows the same file. */
export class PlanningCanvasAdapter {
	private readonly attachedView: WorkspaceLeaf['view'];
	private observer: MutationObserver | null = null;
	private observedRoot: HTMLElement | null = null;
	private presenters = new Map<NativeCanvasNode, SceneSummaryPresenter>();
	private beatChips = new Map<NativeCanvasNode, HTMLElement>();
	private groupPresenters = new Map<NativeCanvasNode, GroupSummaryPresenter>();
	private threadPresenters = new Map<NativeCanvasNode, ThreadCardPresenter>();
	private pendingMetadataSaveIds = new Set<string>();
	private pendingEdgeDefaults = new Set<string>();
	private refreshQueued = false;
	private refreshFrame: number | null = null;
	private disposed = false;
	private creationButtons: HTMLElement[] = [];
	private plotDivider: HTMLElement | null = null;
	private plotButton: HTMLElement | null = null;
	/** The bottom-bar button that adds plot points, or opens the Story Structure Library while no structure is chosen. */
	private plotPointsButton: HTMLElement | null = null;
	private plotPointsLabel = 'Add plot points';
	private wrappedRuntime: NativeCanvas | null = null;
	private originalMethods = new Map<string, { original: RuntimeMethod; own: boolean; wrapped: RuntimeMethod }>();
	private internalRemoval = 0;
	private mirroring = 0;
	private identityFingerprint = '';
	private dragRoot: HTMLElement | null = null;
	private dragDocument: Document | null = null;
	private pointerDragging = false;
	private dropTimer: number | null = null;
	private pendingDropIds = new Set<string>();
	private pendingGeometryIds = new Set<string>();
	private nativeSaves = new Set<Promise<unknown>>();
	private restoreViewSave: (() => void) | null = null;
	private restoreSavingFlag: (() => void) | null = null;
	private saveWaiters = new Set<() => void>();
	/** Elements this view currently carries a Focus class on, so each pass removes exactly what it added. */
	private focusClasses = new Map<Element, string>();
	private focusRoot: HTMLElement | null = null;
	private connectionDropRef: EventRef | null = null;
	private nodeMenuRef: EventRef | null = null;
	private onPointerDown = (event: PointerEvent): void => {
		if (event.button !== 0) return;
		if (this.dropTimer !== null) this.finishDrop();
		this.pointerDragging = true;
		this.pendingDropIds.clear();
		this.pendingGeometryIds.clear();
	};
	private onPointerUp = (): void => {
		if (!this.pointerDragging) return;
		this.pointerDragging = false;
		const window = this.dragDocument?.defaultView;
		if (!window) return;
		if (this.dropTimer !== null) window.clearTimeout(this.dropTimer);
		// Native Canvas can request its final save later in the pointerup event.
		this.dropTimer = window.setTimeout(() => this.finishDrop(), 0);
	};
	private finishDrop(): void {
		const canvas = this.runtime();
		if (canvas) this.checkIdentityChanges(canvas);
		if (this.dropTimer !== null) this.dragDocument?.defaultView?.clearTimeout(this.dropTimer);
		this.dropTimer = null;
		const movedNodeIds = [...this.pendingDropIds]; this.pendingDropIds.clear();
		const geometryNodeIds = [...this.pendingGeometryIds]; this.pendingGeometryIds.clear();
		if (geometryNodeIds.length && !this.disposed) this.onCanvasChanged({
			nodeIds: [], edgeIds: [], movedNodeIds, geometryNodeIds, structural: false,
		});
	}
	private onPointerCancel = (): void => {
		this.pointerDragging = false;
		this.pendingDropIds.clear();
		this.pendingGeometryIds.clear();
		if (this.dropTimer !== null) this.dragDocument?.defaultView?.clearTimeout(this.dropTimer);
		this.dropTimer = null;
	};

	constructor(private app: App, readonly leaf: WorkspaceLeaf, readonly scope: PlanningCanvasScope,
		private onCanvasChanged: (change?: { nodeIds: readonly string[]; edgeIds: readonly string[]; movedNodeIds: readonly string[];
			geometryNodeIds: readonly string[]; colorNodeIds?: readonly string[]; colorEdgeIds?: readonly string[]; structural: boolean }) => void = () => {},
		private onManagedRemove: (nodeId: string, path: string) => void = () => {},
		private isAdopting: (path: string) => boolean = () => false,
		private onAddScene: (origin?: { x: number; y: number }) => void = () => {},
		private actions?: { addChapter: (origin?: { x: number; y: number }) => void;
			addPlotPoints: (origin?: { x: number; y: number }) => void; plot: () => void;
			changeStoryStructure?: (origin?: { x: number; y: number }) => void;
			newThread?: (origin?: { x: number; y: number }) => void; addThreadEvent?: (origin?: { x: number; y: number }) => void;
			addThreadEventFrom?: (sourceNodeId: string, drop: PlanningConnectionDrop) => void; reconcileChapters?: () => void;
			openBeatSheet?: (nodeId: string) => void },
		private onSelectionChanged: () => void = () => {},
		private summaryActions?: { read: (path: string) => Promise<string>; write: (path: string, value: string, expected: string) => Promise<void> },
		private isPlotPanelOpen: () => boolean = () => false,
		private storylines?: PlanningStorylinePresentation,
		private activeStructure: () => StoryStructureId | null = () => null, private resolveStructure?: StoryCatalogueResolver) {
		this.attachedView = leaf.view;
		// Workspace narrows `on` to its documented events; this one is Canvas-internal.
		if (actions?.addThreadEventFrom) this.connectionDropRef = (app.workspace as Events).on(CONNECTION_DROP_MENU,
			(menu, source, edge) => this.connectionDropMenu(menu, source, edge));
		if (actions?.openBeatSheet) this.nodeMenuRef = (app.workspace as Events).on(NODE_MENU, (menu, node) => this.beatCardMenu(menu, node));
		try { this.refresh(); }
		catch { this.dispose(); throw new Error('Planning Canvas view attachment failed.'); }
	}

	get viewIdentity(): unknown { return this.attachedView; }
	get registeredCanvasChanged(): boolean {
		return this.leaf.view !== this.attachedView || record(this.nativeView()?.file)?.path !== this.scope.canvasPath;
	}
	get isDisposed(): boolean { return this.disposed; }
	get isReadOnly(): boolean { return this.runtime()?.readonly === true; }
	get isDragging(): boolean { return this.pointerDragging || this.dropTimer !== null; }
	syncPlotPanelState(): void { this.syncPlotButton(); }
	/** Drain writes already started by this leaf without starting a competing save. */
	async awaitPendingSave(): Promise<void> {
		const view = this.nativeView();
		if (!view || this.disposed) return;
		await this.waitForNativeSave(view);
		while (!this.disposed && this.nativeSaves.size) await Promise.all([...this.nativeSaves]);
	}

	/** Rename link maintenance reads disk, so native geometry must reach disk first. */
	async flushBeforeFileMove(): Promise<void> {
		const canvas = this.runtime(), view = this.nativeView();
		if (this.disposed || this.isDragging || !canvas || !view || typeof view.save !== 'function'
			|| typeof canvas.requestSave !== 'function') throw new Error('Planning: Canvas cannot save the settled drop yet.');
		(canvas.requestSave as RuntimeMethod).call(canvas);
		await this.waitForNativeSave(view);
		while (this.nativeSaves.size) await Promise.all([...this.nativeSaves]);
		if (this.disposed || this.isDragging || this.runtime() !== canvas) throw new Error('Planning: Canvas changed before saving the drop.');
		await (view.save as RuntimeMethod).call(view);
		await this.waitForNativeSave(view);
		while (this.nativeSaves.size) await Promise.all([...this.nativeSaves]);
		if (this.disposed || this.isDragging || this.runtime() !== canvas)
			throw new Error('Planning: Canvas changed before the scene move; manuscript was left in place.');
	}
	private async waitForNativeSave(view: NativeCanvasView): Promise<void> {
		if (view.saving !== true) return;
		if (!this.restoreSavingFlag) throw new Error('Planning: Cannot observe this native save; manuscript was left in place.');
		await new Promise<void>(resolve => this.saveWaiters.add(resolve));
	}

	refresh(): void {
		if (this.disposed) return;
		this.bindObserver();
		const canvas = this.runtime();
		if (!canvas) {
			this.clearPresenters();
			this.removePlanningButtons();
			this.clearFocusClasses();
			return;
		}
		this.wrapRuntime(canvas);
		this.attachAddButton(canvas);
		const current = new Set<NativeCanvasNode>();
		const groups = new Set<NativeCanvasNode>();
		for (const candidate of iterableValues(canvas.nodes)) {
			const node = record(candidate);
			const data = nativeData(node);
			if (node && data?.type === 'group' && readSagaCanvasMetadata(data)?.kind === 'chapter-group') {
				groups.add(node);
				const read = (): string => { const marker = readSagaCanvasMetadata(nativeData(node) ?? {});
					return marker?.kind === 'chapter-group' ? marker.summary ?? '' : ''; };
				if (!this.groupPresenters.has(node)) this.groupPresenters.set(node, new GroupSummaryPresenter(node, read, {
					read: async () => read(), write: async (value, expected) => {
						this.requireCurrentNode(node); this.updateGroupSummary(nativeId(node)!, value, expected);
					} }));
				else this.groupPresenters.get(node)!.paint();
			}
			if (!node || !data || data.type !== 'file') continue;
			const path = nativeFilePath(node, data);
			if (!path || !path.toLocaleLowerCase().endsWith('.md')
				|| !configuredPathContains(this.scope.manuscriptRoot, path)) continue;
			const marker = readSagaCanvasMetadata(data);
			if (!(marker?.kind === 'scene' && validSceneId(marker.sceneId))
				&& !(this.isAdopting(path) && data[SAGA_CANVAS_METADATA_KEY] === undefined)) continue;
			const file = this.app.vault.getAbstractFileByPath(path);
			if (!(file instanceof TFile)) continue;
			current.add(node);
			const presenter = this.presenters.get(node);
			if (presenter?.filePath === path) presenter.paint();
			else {
				presenter?.dispose();
				this.presenters.set(node, new SceneSummaryPresenter(this.app, node, path,
					() => scenePlotPoints(this.snapshot() ?? { projectId: this.scope.projectId, canvasPath: this.scope.canvasPath,
						nodes: [], edges: [], selectedIds: [] }, nativeId(node) ?? '', path, this.scope.manuscriptRoot, this.resolveStructure).map(item => {
						const marker = readSagaCanvasMetadata(item.node.data);
						const active = this.activeStructure(), label = beatAssignmentLabel(item.beat, active);
						return { label, inactive: !!item.beat.storedOnly || item.beat.structure !== active, color: scenePlotPillColor(item.node.data.color, plotPointMarkerColor(marker)),
							inherited: !item.direct, title: scenePlotPointTitle(item, label) };
					}), this.summaryActions ? {
						read: () => this.summaryActions!.read(path), write: (value, expected) => {
							this.requireCurrentNode(node); return this.summaryActions!.write(path, value, expected);
						} } : undefined, () => this.storylines?.plotlineLine(path) ?? null));
			}
		}
		for (const [node, presenter] of this.presenters) if (!current.has(node)) {
			presenter.dispose(); this.presenters.delete(node);
		}
		for (const [node, presenter] of this.groupPresenters) if (!groups.has(node)) { presenter.dispose(); this.groupPresenters.delete(node); }
		this.syncTextPresenters(canvas);
		this.applyFocus(canvas);
		this.checkIdentityChanges(canvas);
	}

	/** The palette follows each native node's current Thread metadata (copies, undo) and its note's color. */
	private syncTextPresenters(canvas: NativeCanvas): void {
		const current = new Set<NativeCanvasNode>(), chips = new Set<NativeCanvasNode>();
		for (const candidate of iterableValues(canvas.nodes)) {
			const node = record(candidate), data = nativeData(node);
			const marker = node && data?.type === 'text' ? readSagaCanvasMetadata(data) : null;
			if (node && data?.type === 'text') {
				const state = beatCardState(data, null, this.resolveStructure);
				const label = state?.status === 'unresolved' ? 'Unresolved plot point'
					: state && beatText(typeof data.text === 'string' ? data.text : '', state.beat.label).nameLine === null ? state.beat.label : null;
				const root = label && element(node.nodeEl);
				if (root) {
					chips.add(node);
					let chip = this.beatChips.get(node);
					if (!chip || chip.parentElement !== root) {
						chip?.remove(); chip = root.ownerDocument.createElement('span');
						chip.className = 'saga-planning-beat-chip'; root.appendChild(chip); this.beatChips.set(node, chip);
					}
					if (chip.textContent !== label) chip.textContent = label;
				}
			}
			if (!node || marker?.kind !== 'thread-event') continue;
			current.add(node);
			let presenter = this.threadPresenters.get(node);
			if (!presenter) { presenter = new ThreadCardPresenter(node); this.threadPresenters.set(node, presenter); }
			presenter.paint(this.storylines?.threadColor?.(marker.threadId) ?? null);
		}
		for (const [node, chip] of this.beatChips) if (!chips.has(node)) { chip.remove(); this.beatChips.delete(node); }
		for (const [node, presenter] of this.threadPresenters) if (!current.has(node)) { presenter.dispose(); this.threadPresenters.delete(node); }
	}

	/** Plotline/Thread index or membership changed: repaint card lines, Thread colors and Focus, nothing else. */
	plotlinesChanged(): void {
		if (this.disposed) return;
		for (const presenter of this.presenters.values()) presenter.paintPlotlines();
		const canvas = this.runtime();
		if (canvas) this.syncTextPresenters(canvas);
		this.focusChanged();
	}

	focusChanged(): void {
		if (this.disposed) return;
		const canvas = this.runtime();
		if (canvas) this.applyFocus(canvas); else this.clearFocusClasses();
	}

	/**
	 * Presentation only: toggles Saga classes on native node/edge elements. Never setData, requestSave,
	 * color, or pointer-events, so Focus creates no history and never marks the Canvas dirty.
	 */
	private applyFocus(canvas: NativeCanvas): void {
		const ids = this.storylines?.focusIds(() => this.snapshot()) ?? null;
		const root = ids ? element(this.nativeView()?.contentEl) : null;
		const desired = new Map<Element, string>();
		let edgesDetected = !!ids;
		if (ids) {
			for (const native of iterableValues(canvas.nodes)) {
				const id = nativeId(native), nodeEl = element(record(native)?.nodeEl);
				if (!id || !nodeEl) continue;
				if (ids.match.has(id)) desired.set(nodeEl, FOCUS_MATCH_CLASS);
				else if (ids.context.has(id)) desired.set(nodeEl, FOCUS_CONTEXT_CLASS);
			}
			for (const native of iterableValues(canvas.edges)) {
				const edge = record(native), id = nativeId(native);
				const line = element(edge?.lineGroupEl), end = element(edge?.lineEndGroupEl);
				if (!line || !end) { edgesDetected = false; continue; }
				if (!id || !ids.edges.has(id)) continue;
				const label = element(record(edge?.labelElement)?.wrapperEl);
				for (const item of label ? [line, end, label] : [line, end]) desired.set(item, FOCUS_MATCH_CLASS);
			}
		}
		for (const [item, name] of this.focusClasses) if (desired.get(item) !== name) item.classList.remove(name);
		for (const [item, name] of desired) if (this.focusClasses.get(item) !== name) item.classList.add(name);
		this.focusClasses = desired;
		if (this.focusRoot && this.focusRoot !== root) this.focusRoot.classList.remove(FOCUS_ACTIVE_CLASS, FOCUS_EDGES_CLASS);
		this.focusRoot = root;
		root?.classList.add(FOCUS_ACTIVE_CLASS);
		root?.classList.toggle(FOCUS_EDGES_CLASS, edgesDetected);
	}

	private clearFocusClasses(): void {
		for (const [item, name] of this.focusClasses) item.classList.remove(name);
		this.focusClasses.clear();
		this.focusRoot?.classList.remove(FOCUS_ACTIVE_CLASS, FOCUS_EDGES_CLASS);
		this.focusRoot = null;
	}

	metadataChanged(path: string, summary?: string, pov?: string): void {
		if (this.disposed) return;
		for (const presenter of this.presenters.values()) if (presenter.filePath === path) presenter.metadataChanged(summary, pov);
	}
	private requireCurrentNode(node: NativeCanvasNode): void {
		if (this.disposed || this.runtime()?.readonly === true || !iterableValues(this.runtime()?.nodes).includes(node))
			throw new Error('The planning object changed or closed. Summary was not saved.');
	}
	updateGroupSummary(nodeId: string, summary: string, expected?: string): void {
		const node = record(iterableValues(this.runtime()?.nodes).find(item => nativeId(item) === nodeId));
		const marker = readSagaCanvasMetadata(nativeData(node) ?? {});
		if (!node || marker?.kind !== 'chapter-group') throw new Error('Select a summary-enabled planning group.');
		this.requireCurrentNode(node);
		if (expected !== undefined && (marker.summary ?? '') !== expected) throw new Error('Group summary changed while editing; reopen the summary.');
		if (!this.writeSagaMetadata(nodeId, { ...marker, summary })) throw new Error('Could not save the group summary.');
	}

	snapshot(): PlanningCanvasSnapshot | null {
		const canvas = this.runtime();
		if (!canvas) return null;
		return {
			projectId: this.scope.projectId,
			canvasPath: this.scope.canvasPath,
			nodes: canvasItems(canvas.nodes, 'node'),
			edges: canvasItems(canvas.edges, 'edge'),
			selectedIds: iterableValues(canvas.selection).map(nativeId).filter((id): id is string => !!id),
		};
	}

	/** Native getContainingNodes takes an outer bbox and returns nodes fully inside it. */
	containedNodeIds(outerNodeId: string): readonly string[] {
		const canvas = this.runtime();
		const method = canvas?.getContainingNodes;
		if (!canvas || typeof method !== 'function') return [];
		const node = record(iterableValues(canvas.nodes).find(candidate => nativeId(candidate) === outerNodeId));
		if (!node || typeof node.getBBox !== 'function') return [];
		try {
			const bbox = (node.getBBox as RuntimeMethod).call(node);
			const result = (method as RuntimeMethod).call(canvas, bbox);
			return iterableValues(result).map(nativeId).filter((id): id is string => !!id && id !== outerNodeId);
		} catch { return []; }
	}

	/** Native edge lookup is read only; incompatible signatures yield an empty result. */
	connectedEdgeIds(nodeId: string): readonly string[] {
		const canvas = this.runtime();
		const method = canvas?.getEdgesForNode;
		if (!canvas || typeof method !== 'function') return [];
		const node = iterableValues(canvas.nodes).find(candidate => nativeId(candidate) === nodeId);
		if (!node) return [];
		try {
			const result = (method as RuntimeMethod).call(canvas, node);
			return [...new Set(iterableValues(result).map(nativeId).filter((id): id is string => !!id))];
		} catch { return []; }
	}

	/** Uses native setData and requestSave so Canvas keeps its own save/history path. */
	writeSagaMetadata(nodeId: string, patch: SagaCanvasMetadata, creationColor?: string, chapterLabel?: string): boolean {
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || typeof canvas.requestSave !== 'function') return false;
		const node = record(iterableValues(canvas.nodes).find(candidate => nativeId(candidate) === nodeId));
		if (!node || typeof node.setData !== 'function') return false;
		const before = nativeData(node);
		const merged = before && mergeSagaCanvasMetadata(before, patch);
		let next = merged && (creationColor ? withCreationColor(merged, creationColor) : merged);
		const previousMarker = before && readSagaCanvasMetadata(before);
		if (next && !creationColor && previousMarker?.kind === 'planning-card' && patch.kind === 'planning-card'
			&& previousMarker.type !== patch.type && before?.color === undefined) {
			next = withCreationColor(next, creationColorForMetadata(patch));
		}
		if (!before || !next) return false;
		if (chapterLabel !== undefined) {
			if (patch.kind !== 'chapter-group' && patch.kind !== 'act-group') return false;
			next = { ...next, label: chapterLabel };
		}
		const nativeType = metadataNativeType(patch.kind);
		if (before.type !== nativeType) return false;
		let unchanged: boolean;
		try { unchanged = JSON.stringify(before) === JSON.stringify(next); }
		catch { return false; }
		if (unchanged && !this.pendingMetadataSaveIds.has(nodeId)) return true;
		if (!unchanged) {
			try {
				(node.setData as RuntimeMethod).call(node, next);
				const after = nativeData(node);
				const written = after && readSagaCanvasMetadata(after);
				if (chapterLabel !== undefined && after?.label !== chapterLabel) throw new Error('Canvas discarded the Chapter label.');
				if (!written || Object.entries(patch).some(([key, value]) => (written as Record<string, unknown>)[key] !== value))
					throw new Error('Canvas discarded Saga metadata.');
			} catch {
				try { (node.setData as RuntimeMethod).call(node, before); }
				catch { /* The native view remains the authority if rollback is unavailable. */ }
				return false;
			}
		}
		// After requestSave, native Canvas may already have captured the new data for
		// persistence/history. Presentation errors must never revert only the live node.
		try { (canvas.requestSave as RuntimeMethod).call(canvas); this.pendingMetadataSaveIds.delete(nodeId); }
		catch {
			// The native save may have captured this live value before throwing.
			// A retry of the same write must still reach requestSave.
			this.pendingMetadataSaveIds.add(nodeId);
			return false;
		}
		try { this.refresh(); }
		catch { /* A later view refresh can still attach the Summary presenter. */ }
		return true;
	}

	/** Create a genuine native file node. A failed save leaves a repairable live node. */
	createSceneCard(file: TFile, sceneId: string, x: number, y: number): string | null {
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || typeof canvas.createFileNode !== 'function' || typeof canvas.requestSave !== 'function') return null;
		try {
			const node = (canvas.createFileNode as RuntimeMethod).call(canvas,
				{ pos: { x, y }, size: { width: 300, height: 220 }, file, save: false, focus: false });
			const id = nativeId(node);
			if (!id) return null;
			if (!this.writeSagaMetadata(id, { kind: 'scene', sceneId }, PLANNING_COLORS.scene)) return null;
			return id;
		} catch { return null; }
	}

	/** Native group/text constructors keep the standard Canvas node model and history. */
	createPlanningNode(kind: 'group' | 'text', title: string, x: number, y: number,
		marker: Extract<SagaCanvasMetadata, { kind: 'chapter-group' | 'act-group' | 'planning-card' | 'thread-event' }>,
		size?: { width: number; height: number }): string | null {
		const canvas = this.runtime();
		const method = kind === 'group' ? canvas?.createGroupNode : canvas?.createTextNode;
		if (!canvas || canvas.readonly === true || typeof method !== 'function') return null;
		try {
			const node = (method as RuntimeMethod).call(canvas, { pos: { x, y },
				size: size ?? (kind === 'group' ? { width: 420, height: 300 } : { width: 260, height: 140 }),
				...(kind === 'group' ? { label: title } : { text: title }), save: false, focus: false });
			const id = nativeId(node);
			const color = creationColorForMetadata(marker);
			if (!id || !this.writeSagaMetadata(id, marker, color)) {
				// Never leave a card behind that lost its identity.
				if (typeof canvas.removeNode === 'function') (canvas.removeNode as RuntimeMethod).call(canvas, node);
				return null;
			}
			return id;
		} catch { return null; }
	}

	updateNodeData(nodeId: string, changes: Readonly<Record<string, unknown>>): boolean {
		const canvas = this.runtime();
		const node = record(iterableValues(canvas?.nodes).find(candidate => nativeId(candidate) === nodeId));
		const before = nativeData(node);
		if (!canvas || canvas.readonly === true || !node || !before || typeof node.setData !== 'function'
			|| typeof canvas.requestSave !== 'function') return false;
		try {
			let next = { ...before, ...changes };
			const oldMarker = readSagaCanvasMetadata(before);
			const newMarker = readSagaCanvasMetadata(next);
			if (oldMarker?.kind === 'planning-card' && newMarker?.kind === 'planning-card'
				&& oldMarker.type !== newMarker.type && before.color === undefined) {
				next = withCreationColor(next, creationColorForMetadata(newMarker));
			}
			(node.setData as RuntimeMethod).call(node, next);
			(canvas.requestSave as RuntimeMethod).call(canvas);
			this.refresh(); return true;
		} catch { try { (node.setData as RuntimeMethod).call(node, before); } catch { /* Native recovery. */ } return false; }
	}

	private relationshipColor(from: PlanningCanvasObject | undefined, to: PlanningCanvasObject | undefined): string | undefined {
		if (!from || !to) return undefined;
		return semanticRelationshipColor({ type: from.type, marker: readSagaCanvasMetadata(from.data), thread: isThreadCanvasData(from.data), unresolvedBeat: beatCardState(from.data, null)?.status === 'unresolved' },
			{ type: to.type, marker: readSagaCanvasMetadata(to.data), thread: isThreadCanvasData(to.data), unresolvedBeat: beatCardState(to.data, null)?.status === 'unresolved' });
	}

	/** Apply defaults to neutral Idea connectors once a native train becomes semantic. */
	private colorSemanticIdeaTrainEdges(canvas: NativeCanvas, nodes = canvasItems(canvas.nodes, 'node')): boolean {
		const edges = canvasItems(canvas.edges, 'edge');
		const trainEdgeIds = semanticIdeaTrainEdgeIds(nodes.map(node => ({ id: node.id, type: node.type,
			marker: readSagaCanvasMetadata(node.data), thread: isThreadCanvasData(node.data), unresolvedBeat: beatCardState(node.data, null)?.status === 'unresolved' })), edges.flatMap(edge => {
			const fromNode = edge.data.fromNode, toNode = edge.data.toNode;
			return typeof fromNode === 'string' && typeof toNode === 'string'
				? [{ id: edge.id, fromNode, toNode }] : [];
		}));
		let changed = false;
		for (const id of trainEdgeIds) {
			const native = record(iterableValues(canvas.edges).find(edge => nativeId(edge) === id));
			const data = nativeData(native);
			if (!native || !data || data.color !== undefined) continue;
			try {
				if (typeof native.setColor === 'function') (native.setColor as RuntimeMethod).call(native, PLANNING_COLORS.promisePayoffTrain);
				else if (typeof native.setData === 'function') (native.setData as RuntimeMethod).call(native,
					{ ...data, color: PLANNING_COLORS.promisePayoffTrain });
				if (nativeData(native)?.color === PLANNING_COLORS.promisePayoffTrain) changed = true;
			} catch { /* Native edge remains available for user coloring. */ }
		}
		return changed;
	}

	/** Native drag edges acquire their final endpoint after addEdge, before requestSave. */
	private colorPendingNativeEdges(canvas: NativeCanvas, finalizing: boolean): boolean {
		if (this.disposed || this.runtime() !== canvas || canvas.readonly === true
			|| this.pointerDragging && !finalizing) return false;
		const nodes = canvasItems(canvas.nodes, 'node');
		const hasPendingEdges = this.pendingEdgeDefaults.size > 0;
		let changed = false;
		for (const id of this.pendingEdgeDefaults) {
			const native = record(iterableValues(canvas.edges).find(edge => nativeId(edge) === id));
			const data = nativeData(native);
			if (!native || !data || data.color !== undefined) { this.pendingEdgeDefaults.delete(id); continue; }
			const from = nodes.find(node => node.id === data.fromNode);
			const to = nodes.find(node => node.id === data.toNode);
			const color = this.relationshipColor(from, to);
			if (!color) {
				if (finalizing && from && to) this.pendingEdgeDefaults.delete(id);
				continue;
			}
			try {
				if (typeof native.setColor === 'function') (native.setColor as RuntimeMethod).call(native, color);
				else if (typeof native.setData === 'function') (native.setData as RuntimeMethod).call(native, { ...data, color });
				if (nativeData(native)?.color === color) { changed = true; this.pendingEdgeDefaults.delete(id); }
			} catch { /* A failed optional default leaves the native edge available as created. */ }
		}
		// A newly completed final connector may make older Idea-to-Idea links part
		// of the Promise→Payoff train. Color only neutral links on that live path.
		if (hasPendingEdges) changed = this.colorSemanticIdeaTrainEdges(canvas, nodes) || changed;
		return changed;
	}

	/** A deliberate Type change establishes a new semantic edge default once. */
	recolorSemanticEdgesForNode(nodeId: string): void {
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || typeof canvas.requestSave !== 'function') return;
		const nodes = canvasItems(canvas.nodes, 'node');
		let changed = false;
		for (const candidate of iterableValues(canvas.edges)) {
			const native = record(candidate), data = nativeData(native);
			if (!native || !data || data.fromNode !== nodeId && data.toNode !== nodeId) continue;
			const color = this.relationshipColor(nodes.find(node => node.id === data.fromNode),
				nodes.find(node => node.id === data.toNode));
			if (!color || data.color === color) continue;
			try {
				if (typeof native.setColor === 'function') (native.setColor as RuntimeMethod).call(native, color);
				else if (typeof native.setData === 'function') (native.setData as RuntimeMethod).call(native, { ...data, color });
				if (nativeData(native)?.color === color) changed = true;
			} catch { /* The card Type remains saved; native edge can be recolored manually. */ }
		}
		changed = this.colorSemanticIdeaTrainEdges(canvas, nodes) || changed;
		if (changed) (canvas.requestSave as RuntimeMethod).call(canvas);
	}

	/**
	 * Native connection drop on empty space, from a valid Thread card of this view: adds Add thread event
	 * next to Add card / Add note. Native removes its temporary edge when the menu closes; Saga's flow
	 * creates the card and its own edge afterwards.
	 */
	private connectionDropMenu(menu: unknown, source: unknown, edge: unknown): void {
		const canvas = this.runtime(), node = record(source), data = nativeData(node), sourceId = nativeId(node);
		if (this.disposed || !canvas || canvas.readonly === true || !node || node.canvas !== canvas || !sourceId
			|| typeof record(menu)?.addItem !== 'function' || data?.type !== 'text' || readSagaCanvasMetadata(data)?.kind !== 'thread-event') return;
		const temporary = record(edge), from = record(temporary?.from), to = record(temporary?.to), end = record(to?.node);
		const x = end?.x, y = end?.y, fromSide = canvasSide(from?.side), toSide = canvasSide(to?.side);
		if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y) || !fromSide || !toSide) return;
		const drop: PlanningConnectionDrop = { x, y, fromSide, toSide };
		(menu as Menu).addItem(item => item.setTitle('Add thread event').setIcon('milestone').setSection('action').onClick(() => {
			if (!this.disposed && this.runtime() === canvas && canvas.readonly !== true) this.actions?.addThreadEventFrom?.(sourceId, { ...drop });
		}));
	}

	/** A canonical beat card's native context menu, in this view only, offers its Beat Sheet entry (read-only views too). */
	private beatCardMenu(menu: unknown, source: unknown): void {
		const canvas = this.runtime(), node = record(source), data = nativeData(node), id = nativeId(node);
		if (this.disposed || !canvas || !node || node.canvas !== canvas || !id || typeof record(menu)?.addItem !== 'function'
			|| data?.type !== 'text') return;
		const state = beatCardState(data, null, this.resolveStructure);
		if (!state || state.status === 'unresolved') return;
		(menu as Menu).addItem(item => item.setTitle('Open in Beat Sheet').setIcon('list-checks').setSection('action').onClick(() => {
			if (!this.disposed) this.actions?.openBeatSheet?.(id);
		}));
	}

	/** Import and verify the entire Payoff before handing it to native save/history or any mirror. */
	addConnectedText(addition: ConnectedTextAddition): void {
		const canvas = this.runtime();
		if (!canvas || this.isDragging || canvas.readonly === true || typeof canvas.importData !== 'function'
			|| typeof canvas.requestSave !== 'function' || typeof canvas.removeNode !== 'function' || typeof canvas.removeEdge !== 'function')
			throw new Error('The Planning Canvas is busy or read-only. Try again when it is editable.');
		const [card] = addition.nodes;
		const edgeIds = new Set(addition.edges.map(edge => edge.id));
		const tinted: { edge: RuntimeRecord; before: RuntimeRecord }[] = [];
		try {
			(canvas.importData as RuntimeMethod).call(canvas, { nodes: addition.nodes, edges: addition.edges }, false);
			const after = this.snapshot();
			const added = after?.nodes.find(node => node.id === card.id);
			const marker = added && readSagaCanvasMetadata(added.data);
			if (added?.data.text !== card.text || marker?.kind !== 'planning-card' || card.saga.kind !== 'planning-card'
				|| marker.cardId !== card.saga.cardId || marker.type !== card.saga.type || marker.title !== card.saga.title
				|| !addition.edges.every(edge => after?.edges.some(item => item.id === edge.id
					&& item.data.fromNode === edge.fromNode && item.data.toNode === edge.toNode)))
				throw new Error('Canvas did not retain the card and its connections.');
			if (addition.trainEdgeIds.size) for (const native of iterableValues(canvas.edges)) {
				const edge = record(native), before = nativeData(edge);
				if (!addition.trainEdgeIds.has(nativeId(edge) ?? '') || !before || before.color !== undefined || typeof edge?.setData !== 'function') continue;
				tinted.push({ edge, before });
				(edge.setData as RuntimeMethod).call(edge, { ...before, color: PLANNING_COLORS.promisePayoffTrain });
			}
			(canvas.requestSave as RuntimeMethod).call(canvas);
		} catch {
			// Native removeNode also removes incident edges, including a partially imported connection.
			const node = iterableValues(canvas.nodes).find(item => nativeId(item) === card.id);
			if (node) (canvas.removeNode as RuntimeMethod).call(canvas, node);
			for (const edge of iterableValues(canvas.edges)) if (edgeIds.has(nativeId(edge) ?? ''))
				(canvas.removeEdge as RuntimeMethod).call(canvas, edge);
			for (const { edge, before } of tinted) (edge.setData as RuntimeMethod).call(edge, before);
			if (iterableValues(canvas.nodes).some(item => nativeId(item) === card.id)
				|| iterableValues(canvas.edges).some(item => edgeIds.has(nativeId(item) ?? '')))
				throw new Error('Canvas could not roll back the new card. Inspect it and its connections before retrying.');
			(canvas.requestSave as RuntimeMethod).call(canvas);
			throw new Error('Could not save the connected card. The addition was rolled back.');
		}
	}

	/** Create a native directed Canvas edge through Canvas.importData's native constructor path. */
	connectEdge(fromNode: string, toNode: string, sides: { fromSide: CanvasSide; toSide: CanvasSide } = { fromSide: 'right', toSide: 'left' }): string | null {
		const canvas = this.runtime();
		const before = this.snapshot();
		if (!canvas || !before || canvas.readonly === true || this.isDragging
			|| typeof canvas.importData !== 'function' || typeof canvas.requestSave !== 'function'
			|| fromNode === toNode || !before.nodes.some(node => node.id === fromNode)
			|| !before.nodes.some(node => node.id === toNode)
			|| before.edges.some(edge => edge.data.fromNode === fromNode && edge.data.toNode === toNode)) return null;
		const id = crypto.randomUUID();
		if (before.nodes.some(node => node.id === id) || before.edges.some(edge => edge.id === id)) return null;
		const semanticColor = this.relationshipColor(before.nodes.find(node => node.id === fromNode),
			before.nodes.find(node => node.id === toNode));
		const edgeData = { id, fromNode, fromSide: sides.fromSide, fromEnd: 'none', toNode, toSide: sides.toSide, toEnd: 'arrow',
			...(semanticColor ? { color: semanticColor } : {}) };
		try {
			// The installed Obsidian runtime constructs native CanvasEdge instances here.
			(canvas.importData as RuntimeMethod).call(canvas, { nodes: [], edges: [edgeData] }, false);
			const afterImport = this.snapshot();
			const created = afterImport?.edges.find(edge => edge.id === id);
			if (!created || created.data.fromNode !== fromNode || created.data.toNode !== toNode) {
				this.rollbackImportedEdge(canvas, id);
				return null;
			}
			this.colorSemanticIdeaTrainEdges(canvas);
			(canvas.requestSave as RuntimeMethod).call(canvas);
			const saved = this.snapshot()?.edges.find(edge => edge.id === id);
			if (!saved || saved.data.fromNode !== fromNode || saved.data.toNode !== toNode) {
				this.rollbackImportedEdge(canvas, id);
				return null;
			}
			return id;
		} catch {
			this.rollbackImportedEdge(canvas, id);
			return null;
		}
	}

	/** Remove one revalidated native edge while retaining native Canvas history and save behavior. */
	removeEdge(edgeId: string, expectedFrom: string, expectedTo: string): boolean {
		const canvas = this.runtime();
		const before = this.snapshot()?.edges.find(edge => edge.id === edgeId);
		if (!canvas || canvas.readonly === true || this.isDragging || typeof canvas.removeEdge !== 'function'
			|| typeof canvas.requestSave !== 'function' || !before
			|| before.data.fromNode !== expectedFrom || before.data.toNode !== expectedTo) return false;
		const native = iterableValues(canvas.edges).find(edge => nativeId(edge) === edgeId);
		if (!native) return false;
		try {
			(canvas.removeEdge as RuntimeMethod).call(canvas, native);
			(canvas.requestSave as RuntimeMethod).call(canvas);
			if (!this.snapshot()?.edges.some(edge => edge.id === edgeId)) return true;
		} catch { /* Restore the serialized edge if native removal/save failed. */ }
		if (this.snapshot()?.edges.some(edge => edge.id === edgeId)) return false;
		try {
			if (typeof canvas.importData !== 'function') return false;
			(canvas.importData as RuntimeMethod).call(canvas, { nodes: [], edges: [{ ...before.data }] }, false);
			(canvas.requestSave as RuntimeMethod).call(canvas);
		} catch { /* The live Canvas remains the recovery authority. */ }
		return false;
	}

	/** Mirror one explicit Plot relationship without copying unrelated native Canvas edits. */
	mirrorExplicitEdgeMutation(source: PlanningCanvasSnapshot, edgeId: string, expectedFrom: string,
		expectedTo: string, adding: boolean): void {
		const canvas = this.runtime();
		const local = this.snapshot();
		if (!canvas || !local || canvas.readonly === true || this.isDragging || source.projectId !== local.projectId
			|| source.canvasPath !== local.canvasPath || source.projectId !== this.scope.projectId
			|| source.canvasPath !== this.scope.canvasPath) return;
		const sourceEdge = source.edges.find(edge => edge.id === edgeId);
		const localEdge = local.edges.find(edge => edge.id === edgeId);
		if (adding) {
			if (!sourceEdge || sourceEdge.data.fromNode !== expectedFrom || sourceEdge.data.toNode !== expectedTo
				|| !local.nodes.some(node => node.id === expectedFrom) || !local.nodes.some(node => node.id === expectedTo)
				|| localEdge || typeof canvas.importData !== 'function') return;
			if (local.edges.some(edge => edge.data.fromNode === expectedFrom && edge.data.toNode === expectedTo)) return;
			try {
				this.mirroring++;
				(canvas.importData as RuntimeMethod).call(canvas, { nodes: [], edges: [{ ...sourceEdge.data }] }, false);
				const mirrored = this.snapshot()?.edges.find(edge => edge.id === edgeId);
				if (!mirrored || mirrored.data.fromNode !== expectedFrom || mirrored.data.toNode !== expectedTo) {
					const native = iterableValues(canvas.edges).find(edge => nativeId(edge) === edgeId);
					if (native && typeof canvas.removeEdge === 'function') (canvas.removeEdge as RuntimeMethod).call(canvas, native);
					return;
				}
				this.syncNativeData(canvas);
			} catch { /* The source leaf remains authoritative. */ }
			finally { this.mirroring--; }
		} else {
			if (sourceEdge || !localEdge || localEdge.data.fromNode !== expectedFrom || localEdge.data.toNode !== expectedTo
				|| typeof canvas.removeEdge !== 'function') return;
			const native = iterableValues(canvas.edges).find(edge => nativeId(edge) === edgeId);
			if (!native) return;
			try {
				this.mirroring++;
				(canvas.removeEdge as RuntimeMethod).call(canvas, native);
				if (this.snapshot()?.edges.some(edge => edge.id === edgeId)) return;
				this.syncNativeData(canvas);
			} catch { /* The source leaf remains authoritative. */ }
			finally { this.mirroring--; }
		}
	}

	private syncNativeData(canvas: NativeCanvas): void {
		if (typeof canvas.getData === 'function') canvas.data = (canvas.getData as RuntimeMethod).call(canvas);
		this.identityFingerprint = this.identityOf(canvas);
		this.refresh();
	}

	private rollbackImportedEdge(canvas: NativeCanvas, edgeId: string): void {
		try {
			const native = iterableValues(canvas.edges).find(edge => nativeId(edge) === edgeId);
			if (native && typeof canvas.removeEdge === 'function') (canvas.removeEdge as RuntimeMethod).call(canvas, native);
			if (native && typeof canvas.requestSave === 'function') (canvas.requestSave as RuntimeMethod).call(canvas);
		} catch { /* Keep native Canvas state available for recovery. */ }
	}

	/** Apply one preflighted insertion plan through native nodes, with one save. */
	applyGeometry(changes: readonly PlanningGeometryChange[]): boolean {
		if (!changes.length) return true;
		const canvas = this.runtime();
		if (!canvas || this.isDragging || canvas.readonly === true || typeof canvas.requestSave !== 'function') return false;
		const targets = changes.map(change => {
			const node = record(iterableValues(canvas.nodes).find(item => nativeId(item) === change.id));
			const data = nativeData(node);
			return { change, node, data };
		});
		if (targets.some(({ change, node, data }) => !node || !data || typeof node.setData !== 'function'
			|| (['x', 'y', 'width', 'height'] as const).some(key => data[key] !== change.before[key]))) return false;
		try {
			for (const { change, node, data } of targets) (node!.setData as RuntimeMethod).call(node, { ...data!, ...change.after, ...followedPlacement(data!, change) });
			(canvas.requestSave as RuntimeMethod).call(canvas);
			this.refresh(); return true;
		} catch {
			for (const { node, data } of targets) try { (node!.setData as RuntimeMethod).call(node, data); } catch { /* Native content remains recoverable. */ }
			return false;
		}
	}

	/** Removes a group Saga just created, only while it still carries exactly that marker; for rolling back an addition. */
	removeMarkedGroup(nodeId: string, expected: SagaCanvasMetadata): boolean {
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || typeof canvas.removeNode !== 'function' || typeof canvas.requestSave !== 'function') return false;
		const node = iterableValues(canvas.nodes).find(item => nativeId(item) === nodeId), data = nativeData(record(node));
		if (!node || data?.type !== 'group' || JSON.stringify(readSagaCanvasMetadata(data)) !== JSON.stringify(expected)) return false;
		try {
			(canvas.removeNode as RuntimeMethod).call(canvas, node);
			(canvas.requestSave as RuntimeMethod).call(canvas);
			return !iterableValues(canvas.nodes).some(item => nativeId(item) === nodeId);
		} catch { return false; }
	}

	/**
	 * New sides for existing connections after Saga moved one of their cards, with one save. A connection whose sides
	 * changed since they were planned is left alone. Best effort: sides are presentation only.
	 */
	applyEdgeSides(changes: readonly { id: string; before: { fromSide: CanvasSide; toSide: CanvasSide }; after: { fromSide: CanvasSide; toSide: CanvasSide } }[]): boolean {
		if (!changes.length) return true;
		const canvas = this.runtime();
		if (!canvas || this.isDragging || canvas.readonly === true || typeof canvas.requestSave !== 'function') return false;
		let changed = false;
		for (const change of changes) {
			const edge = record(iterableValues(canvas.edges).find(item => nativeId(item) === change.id)), data = nativeData(edge);
			if (!edge || !data || typeof edge.setData !== 'function' || data.fromSide !== change.before.fromSide || data.toSide !== change.before.toSide) continue;
			try { (edge.setData as RuntimeMethod).call(edge, { ...data, fromSide: change.after.fromSide, toSide: change.after.toSide }); changed = true; }
			catch { /* The connection keeps its sides. */ }
		}
		if (!changed) return false;
		try { (canvas.requestSave as RuntimeMethod).call(canvas); } catch { /* The native debounced save follows. */ }
		this.refresh();
		return true;
	}

	focusObject(id: string): boolean {
		const canvas = this.runtime();
		const node = iterableValues(canvas?.nodes).find(candidate => nativeId(candidate) === id)
			?? iterableValues(canvas?.edges).find(candidate => nativeId(candidate) === id);
		if (!canvas || !node || typeof canvas.selectOnly !== 'function') return false;
		try {
			(canvas.selectOnly as RuntimeMethod).call(canvas, node);
			if (typeof canvas.zoomToSelection === 'function') (canvas.zoomToSelection as RuntimeMethod).call(canvas);
			this.onSelectionChanged(); return true;
		} catch { return false; }
	}

	/** Retain the native node ID, geometry, edges, and ordinary file association. */
	reassignSceneCard(nodeId: string, file: TFile, sceneId: string): boolean {
		const canvas = this.runtime();
		const node = record(iterableValues(canvas?.nodes).find(candidate => nativeId(candidate) === nodeId));
		if (!canvas || canvas.readonly === true || !node || typeof node.setFile !== 'function' || typeof node.setData !== 'function'
			|| typeof canvas.requestSave !== 'function') return false;
		const before = nativeData(node);
		try {
			(node.setFile as RuntimeMethod).call(node, file);
			const after = nativeData(node);
			if (!after || after.type !== 'file') throw new Error('File card changed type.');
			(node.setData as RuntimeMethod).call(node, { ...after, saga: { kind: 'scene', sceneId } });
			(canvas.requestSave as RuntimeMethod).call(canvas);
			this.refresh();
			return true;
		} catch {
			if (before && typeof node.setData === 'function') try { (node.setData as RuntimeMethod).call(node, before); } catch { /* Reconciliation retries. */ }
			return false;
		}
	}

	/** Demotion preserves ordinary Canvas content when a scene leaves scope. */
	demoteSceneCard(nodeId: string, save = true): boolean {
		const canvas = this.runtime();
		const node = record(iterableValues(canvas?.nodes).find(candidate => nativeId(candidate) === nodeId));
		const before = nativeData(node);
		if (!canvas || canvas.readonly === true || !node || !before || typeof node.setData !== 'function'
			|| (save && typeof canvas.requestSave !== 'function')) return false;
		if (readSagaCanvasMetadata(before)?.kind !== 'scene') return true;
		try {
			const next = { ...before }; delete next[SAGA_CANVAS_METADATA_KEY];
			(node.setData as RuntimeMethod).call(node, next);
			if (save) (canvas.requestSave as RuntimeMethod).call(canvas);
			else this.identityFingerprint = this.identityOf(canvas);
			this.refresh();
			return true;
		} catch { return false; }
	}

	/**
	 * One live mutation of Thread nodes (Saga metadata + Saga-owned text) and one save, so native undo sees
	 * one change. Every node is revalidated against the metadata the caller read; any mismatch refuses all.
	 */
	updateThreadNodes(changes: readonly { nodeId: string; expected: SagaCanvasMetadata; saga: SagaCanvasMetadata; text: string }[]): boolean {
		return this.updateMarkedTextNodes(changes);
	}

	updateMarkedTextNodes(changes: readonly { nodeId: string; expected: SagaCanvasMetadata; saga: SagaCanvasMetadata; text: string;
		expectedText?: string; expectedColor?: unknown; color?: string }[]): boolean {
		if (!changes.length) return true;
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || this.isDragging || typeof canvas.requestSave !== 'function') return false;
		const targets = changes.map(change => {
			const node = record(iterableValues(canvas.nodes).find(item => nativeId(item) === change.nodeId));
			return { change, node, before: nativeData(node) };
		});
		if (targets.some(({ change, node, before }) => !node || !before || typeof node.setData !== 'function' || before.type !== 'text'
			|| change.expectedText !== undefined && (before.text !== change.expectedText || before.color !== change.expectedColor)
			|| JSON.stringify(readSagaCanvasMetadata(before)) !== JSON.stringify(change.expected)
			|| readSagaCanvasMetadata({ [SAGA_CANVAS_METADATA_KEY]: change.saga })?.kind !== change.expected.kind)) return false;
		try {
			for (const { change, node, before } of targets) {
				(node!.setData as RuntimeMethod).call(node, { ...before, text: change.text, ...(change.color && { color: change.color }), [SAGA_CANVAS_METADATA_KEY]: change.saga });
				const after = nativeData(node);
				if (after?.text !== change.text || change.color !== undefined && after.color !== change.color || JSON.stringify(after[SAGA_CANVAS_METADATA_KEY]) !== JSON.stringify(change.saga))
					throw new Error('Canvas discarded the planning card change.');
			}
			(canvas.requestSave as RuntimeMethod).call(canvas);
		} catch {
			for (const { node, before } of targets) try { (node!.setData as RuntimeMethod).call(node, before); } catch { /* Native recovery. */ }
			return false;
		}
		try { this.refresh(); } catch { /* A later refresh repaints the Thread palette. */ }
		return true;
	}

	/**
	 * Delete Thread: removes the cards (native removal also drops their edges) and saves once, so native
	 * undo sees one change. Every node is revalidated first; any mismatch refuses all. The identity check
	 * reports the removal, which mirrors other live views.
	 */
	/** Removes Saga-marked text cards (Thread cards, canonical Plot points) in one mutation + save; all or nothing. */
	removeMarkedTextNodes(targets: readonly { nodeId: string; expected: SagaCanvasMetadata }[], recoverOnFailure = false): boolean {
		if (!targets.length) return true;
		const canvas = this.runtime();
		if (!canvas || canvas.readonly === true || this.isDragging || typeof canvas.removeNode !== 'function'
			|| typeof canvas.requestSave !== 'function') return false;
		if (recoverOnFailure && typeof canvas.importData !== 'function') return false;
		const ids = new Set(targets.map(target => target.nodeId));
		const before = recoverOnFailure ? this.snapshot() : null;
		const backup = before && {
			nodes: before.nodes.filter(node => ids.has(node.id)),
			edges: before.edges.filter(edge => ids.has(String(edge.data.fromNode)) || ids.has(String(edge.data.toNode))),
		};
		const nodes = targets.map(target => {
			const node = iterableValues(canvas.nodes).find(item => nativeId(item) === target.nodeId);
			const data = nativeData(record(node));
			return node && data?.type === 'text' && JSON.stringify(readSagaCanvasMetadata(data)) === JSON.stringify(target.expected) ? node : null;
		});
		if (nodes.some(node => !node)) return false;
		try {
			for (const node of nodes) (canvas.removeNode as RuntimeMethod).call(canvas, node);
			if (backup && (iterableValues(canvas.nodes).some(node => ids.has(nativeId(node) ?? ''))
				|| iterableValues(canvas.edges).some(edge => {
					const data = nativeData(record(edge));
					return ids.has(String(data?.fromNode)) || ids.has(String(data?.toNode));
				})))
				throw new Error('Incomplete native removal.');
			(canvas.requestSave as RuntimeMethod).call(canvas);
		} catch {
			if (backup) {
				const current = this.snapshot();
				if (!current) throw new Error('Canvas closed during removal. Inspect the previous cards before continuing.');
				const missing = (saved: PlanningCanvasObject[], remaining: readonly PlanningCanvasObject[]) => {
					const present = new Set(remaining.map(object => object.id));
					return saved.filter(object => !present.has(object.id)).map(object => object.data);
				};
				const restore = { nodes: missing(backup.nodes, current.nodes), edges: missing(backup.edges, current.edges) };
				if (restore.nodes.length || restore.edges.length) {
					(canvas.importData as RuntimeMethod).call(canvas, restore, false);
					(canvas.requestSave as RuntimeMethod).call(canvas);
					const restored = this.snapshot();
					if (!restored || missing(backup.nodes, restored.nodes).length || missing(backup.edges, restored.edges).length)
						throw new Error('Native recovery was incomplete. Inspect the previous cards and use Canvas undo.');
				}
			}
			return false;
		}
		try { this.refresh(); } catch { /* A later refresh repaints. */ }
		return true;
	}

	removeSceneCard(nodeId: string, save = true): boolean {
		const canvas = this.runtime();
		const node = iterableValues(canvas?.nodes).find(candidate => nativeId(candidate) === nodeId);
		if (!canvas || canvas.readonly === true || !node || typeof canvas.removeNode !== 'function'
			|| (save && typeof canvas.requestSave !== 'function')) return false;
		try {
			this.internalRemoval++;
			(canvas.removeNode as RuntimeMethod).call(canvas, node);
			if (save) (canvas.requestSave as RuntimeMethod).call(canvas);
			else { this.identityFingerprint = this.identityOf(canvas); this.refresh(); }
			return true;
		} catch { return false; }
		finally { this.internalRemoval--; }
	}

	/** Copy only missing native managed objects into another live view of this same file. */
	mirrorManagedObjects(source: PlanningCanvasSnapshot,
		removedIds: { nodeIds: readonly string[]; edgeIds: readonly string[]; geometryNodeIds?: readonly string[];
			contentNodeIds?: readonly string[]; colorNodeIds?: readonly string[]; onlyContentNodes?: boolean; trainEdgeIds?: ReadonlySet<string> } = { nodeIds: [], edgeIds: [] }): void {
		const canvas = this.runtime();
		if (!canvas || this.isDragging || canvas.readonly === true || typeof canvas.importData !== 'function') return;
		let local = this.snapshot();
		if (!local || local.canvasPath !== source.canvasPath) return;
		if (removedIds.onlyContentNodes) {
			const ids = new Set(removedIds.contentNodeIds);
			source = { ...source, nodes: source.nodes.filter(node => ids.has(node.id)), edges: [] };
			local = { ...local, nodes: local.nodes.filter(node => ids.has(node.id)), edges: [] };
		}
		const sourceManaged = new Set(source.nodes.filter(node => readSagaCanvasMetadata(node.data)).map(node => node.id));
		const localManaged = new Set(local.nodes.filter(node => readSagaCanvasMetadata(node.data)).map(node => node.id));
		const ordinary = (items: readonly PlanningCanvasObject[]) => items.filter(node => !sourceManaged.has(node.id)
			&& !localManaged.has(node.id) && !readSagaCanvasMetadata(node.data))
			.map(node => node.id).sort().join('\u0000');
		if (ordinary(source.nodes) !== ordinary(local.nodes)) return;
		const ordinaryEdges = (items: readonly PlanningCanvasObject[]) => items.filter(edge =>
			!sourceManaged.has(String(edge.data.fromNode)) && !sourceManaged.has(String(edge.data.toNode))
			&& !localManaged.has(String(edge.data.fromNode)) && !localManaged.has(String(edge.data.toNode)))
			.map(edge => edge.id).sort().join('\u0000');
		if (ordinaryEdges(source.edges) !== ordinaryEdges(local.edges)) return;
		const known = new Set(local.nodes.map(node => node.id));
		const missing = source.nodes.filter(node => sourceManaged.has(node.id) && !known.has(node.id)
			&& (node.type !== 'file' || !local.nodes.some(other => other.filePath === node.filePath)));
		const updates = source.nodes.filter(node => {
			if ((!sourceManaged.has(node.id) && !removedIds.geometryNodeIds?.includes(node.id)
				&& !removedIds.contentNodeIds?.includes(node.id) && !removedIds.colorNodeIds?.includes(node.id)) || !known.has(node.id)) return false;
			const other = local.nodes.find(candidate => candidate.id === node.id);
			const otherMarker = other && readSagaCanvasMetadata(other.data);
			const sourceMarker = readSagaCanvasMetadata(node.data);
			return !!other && ((!sourceMarker && !otherMarker) || (!!sourceMarker && (!otherMarker || otherMarker.kind === sourceMarker.kind)))
				&& (other.filePath !== node.filePath || JSON.stringify(other.data.saga) !== JSON.stringify(node.data.saga)
					|| !!removedIds.geometryNodeIds?.includes(node.id)
					|| !!removedIds.contentNodeIds?.includes(node.id) && (sourceMarker?.kind === 'chapter-group' || sourceMarker?.kind === 'act-group'
						? other.data.label !== node.data.label : other.data.text !== node.data.text)
					|| !!removedIds.colorNodeIds?.includes(node.id) && other.data.color !== node.data.color);
		});
		const localEdges = new Set(local.edges.map(edge => edge.id));
		const updatedEdges = source.edges.filter(edge => localEdges.has(edge.id)
			&& (sourceManaged.has(String(edge.data.fromNode)) || sourceManaged.has(String(edge.data.toNode))
				|| local.edges.some(item => item.id === edge.id && (localManaged.has(String(item.data.fromNode)) || localManaged.has(String(item.data.toNode)))))
			&& JSON.stringify(edge.data) !== JSON.stringify(local.edges.find(item => item.id === edge.id)?.data));
		const available = new Set([...known, ...missing.map(node => node.id)]);
		const edges = source.edges.filter(edge => !localEdges.has(edge.id)
			&& available.has(String(edge.data.fromNode)) && available.has(String(edge.data.toNode))
			&& (sourceManaged.has(String(edge.data.fromNode)) || sourceManaged.has(String(edge.data.toNode))));
		const deletedNodes = new Set(removedIds.nodeIds), deletedEdges = new Set(removedIds.edgeIds);
		const removed = local.nodes.filter(node => deletedNodes.has(node.id) && localManaged.has(node.id) && !sourceManaged.has(node.id)
			&& readSagaCanvasMetadata(node.data)?.kind !== 'scene');
		const sourceEdgeIds = new Set(source.edges.map(edge => edge.id));
		const removedEdges = local.edges.filter(edge => deletedEdges.has(edge.id) && !sourceEdgeIds.has(edge.id)
			&& (localManaged.has(String(edge.data.fromNode)) || localManaged.has(String(edge.data.toNode))));
		if (!missing.length && !edges.length && !updatedEdges.length && !updates.length && !removed.length && !removedEdges.length) return;
		try {
			this.mirroring++;
			this.internalRemoval++;
			try {
				for (const edge of removedEdges) {
					const native = iterableValues(canvas.edges).find(item => nativeId(item) === edge.id);
					if (native && typeof canvas.removeEdge === 'function') (canvas.removeEdge as RuntimeMethod).call(canvas, native);
				}
				for (const node of removed) {
					const native = iterableValues(canvas.nodes).find(item => nativeId(item) === node.id);
					if (native && typeof canvas.removeNode === 'function') (canvas.removeNode as RuntimeMethod).call(canvas, native);
				}
			} finally { this.internalRemoval--; }
			for (const update of updatedEdges) {
				const edge = record(iterableValues(canvas.edges).find(item => nativeId(item) === update.id));
				if (edge && typeof edge.setData === 'function') (edge.setData as RuntimeMethod).call(edge, { ...update.data });
			}
			if (removedIds.trainEdgeIds?.size) for (const native of iterableValues(canvas.edges)) {
				const edge = record(native), data = nativeData(edge);
				if (!data || data.color !== undefined || typeof edge?.setData !== 'function' || !removedIds.trainEdgeIds.has(nativeId(edge) ?? '')) continue;
				const original = source.edges.find(item => item.id === data.id);
				if (original?.data.color === PLANNING_COLORS.promisePayoffTrain && original.data.fromNode === data.fromNode && original.data.toNode === data.toNode)
					(edge.setData as RuntimeMethod).call(edge, { ...data, color: PLANNING_COLORS.promisePayoffTrain });
			}
			for (const update of updates) {
				const node = record(iterableValues(canvas.nodes).find(candidate => nativeId(candidate) === update.id));
				const data = nativeData(node);
				if (node && data && typeof node.setData === 'function') {
					if (update.filePath && nativeFilePath(node, data) !== update.filePath && typeof node.setFile === 'function') {
						const file = this.app.vault.getAbstractFileByPath(update.filePath);
						if (file instanceof TFile) (node.setFile as RuntimeMethod).call(node, file);
					}
					const geometry = removedIds.geometryNodeIds?.includes(update.id)
						? { x: update.data.x, y: update.data.y, width: update.data.width, height: update.data.height } : {};
					const content = !removedIds.contentNodeIds?.includes(update.id) ? {}
						: ['chapter-group', 'act-group'].includes(readSagaCanvasMetadata(update.data)?.kind ?? '') ? { label: update.data.label } : { text: update.data.text };
					const color = removedIds.colorNodeIds?.includes(update.id) ? { color: update.data.color } : {};
					(node.setData as RuntimeMethod).call(node, { ...(nativeData(node) ?? data), ...geometry, ...content, ...color,
						saga: update.data.saga });
				}
			}
			if (missing.length || edges.length) (canvas.importData as RuntimeMethod).call(canvas, { nodes: missing.map(node => ({ ...node.data })),
				edges: edges.map(edge => ({ ...edge.data })) }, false);
			// The originating leaf owns the save. A mirror must not write its potentially
			// older whole-file snapshot back over the user's active Canvas.
			if (typeof canvas.getData === 'function') canvas.data = (canvas.getData as RuntimeMethod).call(canvas);
			this.identityFingerprint = this.identityOf(canvas);
			this.refresh();
		} catch { /* The authoritative view remains intact; native reload can repair this leaf. */ }
		finally { this.mirroring--; }
	}

	dispose(): void {
		if (this.disposed) return;
		this.disposed = true;
		if (this.connectionDropRef) this.app.workspace.offref(this.connectionDropRef);
		if (this.nodeMenuRef) this.app.workspace.offref(this.nodeMenuRef);
		this.connectionDropRef = this.nodeMenuRef = null;
		this.observer?.disconnect(); this.observer = null;
		this.unbindDragEvents();
		const window = this.observedRoot?.ownerDocument.defaultView;
		this.observedRoot = null;
		if (this.refreshFrame !== null) window?.cancelAnimationFrame(this.refreshFrame);
		this.refreshFrame = null;
		this.clearPresenters();
		this.removePlanningButtons();
		this.clearFocusClasses();
		this.pendingMetadataSaveIds.clear();
		this.unwrapRuntime();
	}

	private nativeView(): NativeCanvasView | null { return record(this.leaf.view); }
	private runtime(): NativeCanvas | null {
		const view = this.nativeView();
		return view ? canvasRuntime(view) : null;
	}
	private wrapRuntime(canvas: NativeCanvas): void {
		if (canvas === this.wrappedRuntime) return;
		this.unwrapRuntime();
		this.wrappedRuntime = canvas;
		const view = this.nativeView();
		if (view && typeof view.save === 'function') {
			// TextFileView binds its debounced save before adapter attachment. Observe
			// that instance's completion flag too, rather than relying on the method wrapper.
			const descriptor = Object.getOwnPropertyDescriptor(view, 'saving');
			if (descriptor?.configurable && typeof descriptor.value === 'boolean') {
				let saving = descriptor.value;
				const getSaving = (): boolean => saving;
				Object.defineProperty(view, 'saving', { configurable: true, enumerable: descriptor.enumerable,
					get: getSaving, set: (value: boolean) => {
						saving = value;
						if (!value) { for (const resolve of this.saveWaiters) resolve(); this.saveWaiters.clear(); }
					} });
				this.restoreSavingFlag = () => {
					if (Object.getOwnPropertyDescriptor(view, 'saving')?.get === getSaving)
						Object.defineProperty(view, 'saving', { ...descriptor, value: saving });
				};
			}
			const original = view.save as RuntimeMethod;
			const own = Object.prototype.hasOwnProperty.call(view, 'save');
			const wrapped = (...args: unknown[]): Promise<unknown> => {
				const pending = Promise.resolve(original.apply(view, args));
				this.nativeSaves.add(pending);
				void pending.then(() => this.nativeSaves.delete(pending), () => this.nativeSaves.delete(pending));
				return pending;
			};
			view.save = wrapped;
			this.restoreViewSave = () => { if (view.save === wrapped) { if (own) view.save = original; else delete view.save; } };
		}
		const wrap = (name: string, factory: (original: RuntimeMethod) => RuntimeMethod): void => {
			const original = canvas[name];
			if (typeof original !== 'function') return;
			const wrapped = factory(original as RuntimeMethod);
			const own = Object.prototype.hasOwnProperty.call(canvas, name);
			try { canvas[name] = wrapped; this.originalMethods.set(name, { original: original as RuntimeMethod, own, wrapped }); }
			catch { /* Unsupported runtime remains native. */ }
		};
		for (const name of ['importData', 'clear', 'unload', 'setData', 'applyHistory']) wrap(name, original => (...args) => {
			this.internalRemoval++;
			try { return original.apply(canvas, args); }
			finally { this.internalRemoval--; if (name === 'importData' || name === 'applyHistory') queueMicrotask(() => this.checkIdentityChanges(canvas)); }
		});
		wrap('removeNode', original => (...args) => {
			const node = record(args[0]); const data = nativeData(node);
			const marker = data && readSagaCanvasMetadata(data);
			const path = node && data ? nativeFilePath(node, data) : null;
			if (!this.internalRemoval && marker?.kind === 'scene' && path && nativeId(node)) {
				this.onManagedRemove(nativeId(node)!, path);
				return undefined;
			}
			return original.apply(canvas, args);
		});
		wrap('requestSave', original => (...args) => {
			if (this.mirroring) return undefined;
			this.colorPendingNativeEdges(canvas, !this.pointerDragging);
			const result = original.apply(canvas, args);
			queueMicrotask(() => this.checkIdentityChanges(canvas));
			return result;
		});
		for (const name of ['updateSelection', 'select', 'deselect', 'selectOnly', 'deselectAll']) wrap(name, original => (...args) => {
			const result = original.apply(canvas, args);
			queueMicrotask(() => this.onSelectionChanged());
			return result;
		});
		for (const name of ['addEdge', 'removeEdge']) wrap(name, original => (...args) => {
			const trackCreation = name === 'addEdge' && !this.internalRemoval && !this.mirroring;
			const existingIds = trackCreation
				? new Set(canvasItems(canvas.edges, 'edge').map(edge => edge.id)) : null;
			const result = original.apply(canvas, args);
			if (existingIds) {
				for (const edge of canvasItems(canvas.edges, 'edge')) if (!existingIds.has(edge.id)) this.pendingEdgeDefaults.add(edge.id);
				queueMicrotask(() => {
					if (this.colorPendingNativeEdges(canvas, false) && typeof canvas.requestSave === 'function')
						try { (canvas.requestSave as RuntimeMethod).call(canvas); }
						catch { /* The native Canvas still owns recovery of a failed save. */ }
				});
			}
			if (name === 'removeEdge') for (const id of [...this.pendingEdgeDefaults])
				if (!canvasItems(canvas.edges, 'edge').some(edge => edge.id === id)) this.pendingEdgeDefaults.delete(id);
			queueMicrotask(() => this.checkIdentityChanges(canvas));
			return result;
		});
		// Native Canvas calls this only for its writable empty-background menu,
		// passing a point already transformed for pan and zoom.
		wrap('showCreationMenu', original => (...args) => {
			const result = original.apply(canvas, args);
			const menu = record(args[0]);
			const position = record(args[1]);
			if (this.disposed || this.runtime() !== canvas || canvas.readonly === true
				|| typeof menu?.addItem !== 'function' || typeof position?.x !== 'number'
				|| typeof position.y !== 'number' || !Number.isFinite(position.x) || !Number.isFinite(position.y)) return result;
			const origin = { x: position.x, y: position.y };
			const invoke = (action: (origin: { x: number; y: number }) => void): void => {
				if (!this.disposed && this.runtime() === canvas && canvas.readonly !== true) action({ ...origin });
			};
			const nativeMenu = args[0] as Menu;
			nativeMenu.addSeparator();
			nativeMenu.addItem(item => item.setTitle('Add scene').setIcon('file-plus').onClick(() => invoke(this.onAddScene)));
			if (this.actions) {
				nativeMenu.addItem(item => item.setTitle('Add chapter').setIcon('folder-plus').onClick(() => invoke(this.actions!.addChapter)));
				nativeMenu.addItem(item => item.setTitle('Add plot points').setIcon('list-plus').onClick(() => invoke(this.actions!.addPlotPoints)));
				const { changeStoryStructure } = this.actions;
				if (changeStoryStructure) nativeMenu.addItem(item => item.setTitle('Story Structure Library').setIcon('list-restart')
					.onClick(() => invoke(changeStoryStructure)));
				const { newThread, addThreadEvent } = this.actions;
				if (newThread) nativeMenu.addItem(item => item.setTitle('New thread').setIcon('git-branch-plus').onClick(() => invoke(newThread)));
				if (addThreadEvent) nativeMenu.addItem(item => item.setTitle('Add thread event').setIcon('milestone').onClick(() => invoke(addThreadEvent)));
				const { reconcileChapters } = this.actions;
				if (reconcileChapters) nativeMenu.addItem(item => item.setTitle('Reconcile chapters with folders').setIcon('folder-sync')
					.onClick(() => invoke(() => reconcileChapters())));
			}
			return result;
		});
		this.identityFingerprint = this.identityOf(canvas);
	}
	private identityOf(canvas: NativeCanvas): string {
		return JSON.stringify({ nodes: canvasItems(canvas.nodes, 'node').map(node => [node.id, node.type, node.filePath,
			node.linkedFilePath, node.data[SAGA_CANVAS_METADATA_KEY], node.data.x, node.data.y,
			node.data.width, node.data.height, node.data.label, node.data.text, node.data.color])
			.sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
			edges: canvasItems(canvas.edges, 'edge').map(edge => [edge.id, edge.data.fromNode, edge.data.toNode,
				edge.data.label, edge.data.color])
				.sort((a, b) => String(a[0]).localeCompare(String(b[0]))) });
	}
	private checkIdentityChanges(canvas: NativeCanvas): void {
		if (this.disposed || this.runtime() !== canvas) return;
		const next = this.identityOf(canvas);
		if (next === this.identityFingerprint) return;
		let change: { nodeIds: string[]; edgeIds: string[]; movedNodeIds: string[]; geometryNodeIds: string[];
			colorNodeIds: string[]; colorEdgeIds: string[]; structural: boolean } =
			{ nodeIds: [], edgeIds: [], movedNodeIds: [], geometryNodeIds: [], colorNodeIds: [], colorEdgeIds: [], structural: true };
		try {
			const previous = JSON.parse(this.identityFingerprint) as { nodes: [string, unknown, unknown, unknown, unknown, ...unknown[]][]; edges: [string, ...unknown[]][] };
			const current = JSON.parse(next) as typeof previous;
			const nodeIds = new Set(current.nodes.map(node => node[0])), edgeIds = new Set(current.edges.map(edge => edge[0]));
			const previousById = new Map(previous.nodes.map(node => [node[0], node]));
			const previousEdges = new Map(previous.edges.map(edge => [edge[0], edge]));
			change = { nodeIds: previous.nodes.filter(node => !nodeIds.has(node[0])
				&& !!record(node[4]) && ['chapter-group', 'act-group', 'planning-card', 'thread-event'].includes(String(record(node[4])?.kind)))
				.map(node => node[0]), edgeIds: previous.edges.filter(edge => !edgeIds.has(edge[0])).map(edge => edge[0]),
				movedNodeIds: current.nodes.filter(node => {
					const old = previousById.get(node[0]);
					return old && (old[5] !== node[5] || old[6] !== node[6]);
				}).map(node => node[0]),
				geometryNodeIds: current.nodes.filter(node => {
					const old = previousById.get(node[0]);
					return old && [5, 6, 7, 8].some(index => old[index] !== node[index]);
				}).map(node => node[0]),
				colorNodeIds: current.nodes.filter(node => {
					const old = previousById.get(node[0]);
					return old && old[11] !== node[11];
				}).map(node => node[0]),
				colorEdgeIds: current.edges.filter(edge => {
					const old = previousEdges.get(edge[0]);
					return old && old[4] !== edge[4];
				}).map(edge => edge[0]),
				structural: JSON.stringify(previous.nodes.map(node => node.slice(0, 5))) !== JSON.stringify(current.nodes.map(node => node.slice(0, 5)))
					|| JSON.stringify(previous.edges.map(edge => edge.slice(0, 3))) !== JSON.stringify(current.edges.map(edge => edge.slice(0, 3))) };
		} catch { /* Fingerprints are private and rebuilt on the next native change. */ }
		this.identityFingerprint = next;
		if (this.pointerDragging || this.dropTimer !== null) {
			for (const id of change.movedNodeIds) this.pendingDropIds.add(id);
			for (const id of change.geometryNodeIds) this.pendingGeometryIds.add(id);
			change.movedNodeIds = [];
			change.geometryNodeIds = [];
		}
		else change.movedNodeIds = []; // Saves, history, and mirrors are not pointer drops.
		for (const presenter of this.presenters.values()) presenter.paint();
		this.syncTextPresenters(canvas);
		this.applyFocus(canvas);
		this.onCanvasChanged(change);
	}
	private attachAddButton(canvas: NativeCanvas): void {
		const cardMenu = element(canvas.cardMenuEl);
		if (!cardMenu || canvas.readonly === true) {
			this.removePlanningButtons();
			return;
		}
		if (!this.creationButtons.length) {
			const addScene = this.createPlanningButton(cardMenu, 'file-plus', 'Add scene', this.onAddScene, 'saga-planning-add-scene', true);
			// Thread actions sit at the far left of the bar (owner decision), before the structural actions.
			this.creationButtons = this.actions ? [
				...(this.actions.newThread ? [this.createPlanningButton(cardMenu, 'git-branch-plus', 'New thread',
					() => this.actions?.newThread?.(), 'saga-planning-new-thread', true)] : []),
				...(this.actions.addThreadEvent ? [this.createPlanningButton(cardMenu, 'milestone', 'Add thread event',
					() => this.actions?.addThreadEvent?.(), 'saga-planning-add-thread-event', true)] : []),
				this.plotPointsButton = this.createPlanningButton(cardMenu, 'list-plus', 'Add plot points', this.actions?.addPlotPoints ?? (() => {}), 'saga-planning-add-plot-points'),
				addScene,
				this.createPlanningButton(cardMenu, 'folder-plus', 'Add chapter', this.actions?.addChapter ?? (() => {}), 'saga-planning-add-chapter', true),
			] : [addScene];
			if (this.actions) {
				this.plotDivider = cardMenu.ownerDocument.createElement('span');
				this.plotDivider.className = 'saga-planning-plot-divider';
				this.plotDivider.setAttribute('aria-hidden', 'true');
				this.plotButton = cardMenu.ownerDocument.createElement('div');
				this.plotButton.className = 'canvas-card-menu-button saga-planning-plot-toggle';
				this.plotButton.setAttribute('role', 'button');
				this.plotButton.setAttribute('tabindex', '0');
				this.plotButton.setAttribute('aria-label', 'Plot panel');
				setTooltip(this.plotButton, 'Plot panel', { placement: 'top' });
				setIcon(this.plotButton, 'network');
				const label = cardMenu.ownerDocument.createElement('span');
				label.className = 'saga-planning-plot-label';
				label.textContent = 'Plot panel';
				this.plotButton.appendChild(label);
				this.plotButton.addEventListener('click', event => { event.stopPropagation(); this.actions?.plot(); });
				this.plotButton.addEventListener('keydown', (event: KeyboardEvent) => {
					if (event.key !== 'Enter' && event.key !== ' ') return;
					event.preventDefault(); event.stopPropagation();
					if (!event.repeat) this.actions?.plot();
				});
			}
		}
		const children = Array.from(cardMenu.children);
		const nativeButtons = children.filter(child => child.classList.contains('canvas-card-menu-button')
			&& !child.classList.contains('saga-planning-add-plot-points')
			&& !child.classList.contains('saga-planning-add-scene')
			&& !child.classList.contains('saga-planning-add-chapter')
			&& !child.classList.contains('saga-planning-new-thread')
			&& !child.classList.contains('saga-planning-add-thread-event')
			&& !child.classList.contains('saga-planning-plot-toggle'));
		const orderedButtons = [...this.creationButtons, ...nativeButtons, ...(this.plotButton ? [this.plotButton] : [])];
		const currentButtons = children.filter(child => child.classList.contains('canvas-card-menu-button'));
		const dividerIndex = this.plotDivider ? children.indexOf(this.plotDivider) : -1;
		const plotIndex = this.plotButton ? children.indexOf(this.plotButton) : -1;
		const plotOrdered = this.plotButton ? dividerIndex >= 0 && plotIndex === dividerIndex + 1 && plotIndex === children.length - 1 : true;
		const alreadyOrdered = orderedButtons.length === currentButtons.length
			&& orderedButtons.every((button, index) => currentButtons[index] === button)
			&& plotOrdered;
		this.syncStructureButton();
		if (alreadyOrdered) { this.syncPlotButton(); return; }
		const firstNativeButton = nativeButtons[0] ?? null;
		for (const button of this.creationButtons) cardMenu.insertBefore(button, firstNativeButton);
		if (this.plotDivider && this.plotButton) {
			cardMenu.appendChild(this.plotDivider);
			cardMenu.appendChild(this.plotButton);
		}
		this.syncPlotButton();
	}
	private createPlanningButton(parent: HTMLElement, icon: string, label: string, action: () => void, extraClass: string, blurOnActivate = false): HTMLElement {
		// Canvas uses div-based menu controls. Matching that markup keeps Saga's
		// controls on the same native styling path instead of inheriting button UI.
		const button = parent.ownerDocument.createElement('div');
		button.className = `canvas-card-menu-button ${extraClass}`;
		button.setAttribute('role', 'button');
		button.setAttribute('tabindex', '0');
		button.setAttribute('aria-label', label);
		setTooltip(button, label, { placement: 'top' });
		setIcon(button, icon);
		button.addEventListener('click', event => { event.stopPropagation(); if (blurOnActivate) button.blur(); action(); });
		button.addEventListener('keydown', (event: KeyboardEvent) => {
			if (event.key !== 'Enter' && event.key !== ' ') return;
			event.preventDefault(); event.stopPropagation();
			if (!event.repeat) { if (blurOnActivate) button.blur(); action(); }
		});
		return button;
	}
	/**
	 * Add plot points needs a chosen story structure. Until one is chosen the same button opens the Story Structure Library
	 * (its action already does), so it is named and drawn as that, like the right-click menu item. Runs whenever the bar is attached and after a structure choice.
	 */
	syncStructureButton(): void {
		const button = this.plotPointsButton;
		if (!button) return;
		const chosen = this.activeStructure() !== null, label = chosen ? 'Add plot points' : 'Story Structure Library';
		if (this.plotPointsLabel === label) return;
		this.plotPointsLabel = label;
		button.setAttribute('aria-label', label);
		setTooltip(button, label, { placement: 'top' });
		setIcon(button, chosen ? 'list-plus' : 'list-restart');
	}
	private syncPlotButton(): void {
		if (!this.plotButton) return;
		const isOpen = this.isPlotPanelOpen();
		this.plotButton.classList.toggle('is-active', isOpen);
		this.plotButton.setAttribute('aria-pressed', String(isOpen));
	}
	private removePlanningButtons(): void {
		for (const button of this.creationButtons) button.remove();
		this.creationButtons = []; this.plotPointsButton = null; this.plotPointsLabel = 'Add plot points';
		this.plotDivider?.remove(); this.plotDivider = null;
		this.plotButton?.remove(); this.plotButton = null;
	}
	private unwrapRuntime(): void {
		this.pendingEdgeDefaults.clear();
		this.restoreViewSave?.(); this.restoreViewSave = null;
		this.restoreSavingFlag?.(); this.restoreSavingFlag = null;
		for (const resolve of this.saveWaiters) resolve(); this.saveWaiters.clear();
		const canvas = this.wrappedRuntime;
		if (canvas) for (const [name, entry] of this.originalMethods) if (canvas[name] === entry.wrapped) {
			try { if (entry.own) canvas[name] = entry.original; else delete canvas[name]; } catch { /* Native fallback. */ }
		}
		this.originalMethods.clear(); this.wrappedRuntime = null;
	}
	private clearPresenters(): void {
		for (const chip of this.beatChips.values()) chip.remove();
		this.beatChips.clear();
		for (const presenter of this.groupPresenters.values()) presenter.dispose(); this.groupPresenters.clear();
		for (const presenter of this.presenters.values()) presenter.dispose();
		this.presenters.clear();
		for (const presenter of this.threadPresenters.values()) presenter.dispose();
		this.threadPresenters.clear();
	}
	private bindObserver(): void {
		const root = element(this.nativeView()?.contentEl);
		if (root === this.observedRoot) return;
		this.observer?.disconnect(); this.observer = null;
		this.unbindDragEvents();
		this.observedRoot = root;
		if (root) {
			this.dragRoot = root; this.dragDocument = root.ownerDocument;
			root.addEventListener('pointerdown', this.onPointerDown, true);
			this.dragDocument.addEventListener('pointerup', this.onPointerUp, true);
			this.dragDocument.addEventListener('pointercancel', this.onPointerCancel, true);
			this.dragDocument.defaultView?.addEventListener('blur', this.onPointerCancel);
		}
		const Observer = root?.ownerDocument.defaultView?.MutationObserver;
		if (!root || !Observer) return;
		try {
			this.observer = new Observer(() => this.scheduleRefresh());
			this.observer.observe(root, { childList: true, subtree: true });
		} catch { this.observer?.disconnect(); this.observer = null; }
	}
	private unbindDragEvents(): void {
		this.onPointerCancel();
		this.dragRoot?.removeEventListener('pointerdown', this.onPointerDown, true);
		this.dragDocument?.removeEventListener('pointerup', this.onPointerUp, true);
		this.dragDocument?.removeEventListener('pointercancel', this.onPointerCancel, true);
		this.dragDocument?.defaultView?.removeEventListener('blur', this.onPointerCancel);
		this.dragRoot = null; this.dragDocument = null;
	}
	private scheduleRefresh(): void {
		if (this.disposed || this.refreshQueued) return;
		this.refreshQueued = true;
		const run = (): void => {
			this.refreshQueued = false;
			this.refreshFrame = null;
			if (!this.disposed) {
				try { this.refresh(); }
				catch { this.dispose(); }
			}
		};
		const window = element(this.nativeView()?.contentEl)?.ownerDocument.defaultView;
		if (window?.requestAnimationFrame) this.refreshFrame = window.requestAnimationFrame(run);
		else queueMicrotask(run);
	}
}

/**
 * A plot point Saga placed keeps that status when Saga moves it: its placed numbers follow the move (CL-06). A card the
 * author moved, or without the numbers, is left as it is.
 */
export function followedPlacement(data: Readonly<Record<string, unknown>>, change: PlanningGeometryChange): { saga?: Record<string, unknown> } {
	const saga = data[SAGA_CANVAS_METADATA_KEY] as Record<string, unknown> | undefined;
	if (!saga || saga.kind !== 'planning-card' || saga.plotPointPlacedX !== change.before.x || saga.plotPointPlacedY !== change.before.y) return {};
	return { saga: { ...saga, plotPointPlacedX: change.after.x, plotPointPlacedY: change.after.y } };
}

function metadataNativeType(kind: SagaCanvasMetadata['kind']): 'file' | 'group' | 'text' {
	switch (kind) {
		case 'scene': return 'file';
		case 'chapter-group':
		case 'act-group': return 'group';
		case 'planning-card':
		case 'thread-event': return 'text';
	}
}
