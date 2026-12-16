import type { Text } from '@codemirror/state';
import type { EditorView } from '@codemirror/view';

export type BoundaryNavigationDirection = 'up' | 'down' | 'left' | 'right';
export type VerticalNavigationDirection = 'up' | 'down';
export type HorizontalNavigationDirection = 'left' | 'right';
export type DestinationEdge = 'first' | 'last';

export interface SceneEdgeNavigationIntent {
	edge: DestinationEdge;
	column: number | 'end';
}

export interface VerticalSceneNavigationIntent {
	edge: DestinationEdge;
	/** CodeMirror's preferred horizontal distance from the content's left edge, in pixels. */
	goalColumn: number;
}

export type SceneNavigationIntent = SceneEdgeNavigationIntent | VerticalSceneNavigationIntent;

export interface SceneRange {
	from: number;
	to: number;
}

/** `missing`: the scene is mounted but `resolve` found no range in its live document. */
export type SceneRevealResult = 'revealed' | 'missing' | 'unavailable';
/** A stack-level reveal adds `unstacked`: the scene is not part of that stack's selection. */
export type StackRevealResult = SceneRevealResult | 'unstacked';

export interface SceneNavigationTarget {
	applyNavigation(intent: SceneNavigationIntent): boolean;
	/** Focus the editor, select the resolved range and scroll it into view in the stack. */
	revealRange(resolve: (doc: Text) => SceneRange | null): boolean;
}

interface PendingNavigation {
	intent: SceneNavigationIntent;
	id: number;
	sourcePath: string;
	destinationPath: string;
	direction: BoundaryNavigationDirection;
}

/**
 * Return a transfer intent only when an unmodified single caret is on the
 * first or last visual line of the document. Including wrap boundaries keeps
 * ArrowUp/ArrowDown movement within wrapped lines under CodeMirror's control.
 */
export function boundaryNavigationIntent(
	view: EditorView,
	direction: VerticalNavigationDirection,
): VerticalSceneNavigationIntent | null {
	const selection = view.state.selection;
	if (selection.ranges.length !== 1 || !selection.main.empty) return null;

	const forward = direction === 'down';
	const visualBoundary = view.moveToLineBoundary(selection.main, forward, true);
	const documentBoundary = forward ? view.state.doc.length : 0;
	const caret = selection.main;
	let coords: ReturnType<EditorView['coordsAtPos']> = null;
	if (visualBoundary.head !== documentBoundary) {
		// Hit-testing the horizontal edge can stop before trailing whitespace or
		// indented/overflowing text. Check the actual edge row before declining.
		coords = view.coordsAtPos(caret.head, caret.assoc || -1);
		const edgeCoords = view.coordsAtPos(documentBoundary, forward ? -1 : 1);
		if (!coords || !edgeCoords || coords.top >= edgeCoords.bottom || coords.bottom <= edgeCoords.top) return null;
	}
	coords ??= caret.goalColumn == null ? view.coordsAtPos(caret.head, caret.assoc || -1) : null;
	const goalColumn = caret.goalColumn ?? (coords ? coords.left - view.contentDOM.getBoundingClientRect().left : undefined);
	if (goalColumn == null || !Number.isFinite(goalColumn)) return null;
	return {
		edge: forward ? 'first' : 'last',
		goalColumn,
	};
}

/** Return a transfer intent only at the absolute horizontal document edges. */
export function horizontalBoundaryNavigationIntent(
	view: EditorView,
	direction: HorizontalNavigationDirection,
): SceneNavigationIntent | null {
	const selection = view.state.selection;
	if (selection.ranges.length !== 1 || !selection.main.empty) return null;

	if (direction === 'left') {
		return selection.main.head === 0 ? { edge: 'last', column: 'end' } : null;
	}
	return selection.main.head === view.state.doc.length ? { edge: 'first', column: 0 } : null;
}

/** Resolve a requested logical column on the first/last destination line. */
export function destinationPosition(doc: Text, intent: SceneEdgeNavigationIntent): number {
	const line = doc.line(intent.edge === 'first' ? 1 : doc.lines);
	if (intent.column === 'end') return line.to;
	return line.from + Math.min(Math.max(0, intent.column), line.length);
}

export function adjacentScenePath(
	paths: readonly string[],
	sourcePath: string,
	direction: BoundaryNavigationDirection,
): string | undefined {
	const sourceIndex = paths.indexOf(sourcePath);
	if (sourceIndex < 0) return undefined;
	return paths[sourceIndex + (direction === 'down' || direction === 'right' ? 1 : -1)];
}

/**
 * Stack-owned bridge between boundary requests and asynchronously initialized
 * editors. It retains only the latest undelivered request.
 */
export class ManuscriptNavigationCoordinator {
	private targets = new Map<string, SceneNavigationTarget>();
	private pending: PendingNavigation | undefined;
	private nextRequestId = 0;

	constructor(private readonly getPaths: () => readonly string[],
		private readonly isUnavailable: (path: string) => boolean = () => false) {}

	/** Scenes boundary navigation can enter: an editor that failed to start never registers, so it is stepped over. */
	private navigablePaths(): readonly string[] {
		const paths = this.getPaths();
		return paths.some(this.isUnavailable) ? paths.filter(path => !this.isUnavailable(path)) : paths;
	}

	request(
		sourcePath: string,
		direction: BoundaryNavigationDirection,
		intent: SceneNavigationIntent,
	): boolean {
		const destinationPath = adjacentScenePath(this.navigablePaths(), sourcePath, direction);
		if (!destinationPath) {
			if (this.pending?.sourcePath === sourcePath) this.pending = undefined;
			return false;
		}

		this.pending = {
			intent: { ...intent },
			id: ++this.nextRequestId,
			sourcePath,
			destinationPath,
			direction,
		};
		this.deliverPending();
		return true;
	}

	registerTarget(path: string, target: SceneNavigationTarget): () => void {
		this.targets.set(path, target);
		this.deliverPending();
		return () => {
			if (this.targets.get(path) === target) this.targets.delete(path);
		};
	}

	activate(path: string, intent: SceneNavigationIntent): boolean {
		this.pending = undefined;
		return this.targets.get(path)?.applyNavigation(intent) ?? false;
	}

	/** Reveal a range in a mounted scene editor; `unavailable` when that scene is not mounted (yet). */
	reveal(path: string, resolve: (doc: Text) => SceneRange | null): SceneRevealResult {
		const target = this.targets.get(path);
		if (!target) return 'unavailable';
		this.pending = undefined;
		return target.revealRange(resolve) ? 'revealed' : 'missing';
	}

	activePathChanged(path: string): void {
		if (this.pending && path !== this.pending.sourcePath) {
			this.pending = undefined;
		}
	}

	cancelPendingFromSource(path: string): void {
		if (this.pending?.sourcePath === path) this.pending = undefined;
	}

	selectionChanged(): void {
		if (!this.pending) return;
		if (adjacentScenePath(this.navigablePaths(), this.pending.sourcePath, this.pending.direction) !== this.pending.destinationPath) {
			this.pending = undefined;
		}
	}

	dispose(): void {
		this.pending = undefined;
		this.targets.clear();
	}

	private deliverPending(): void {
		const request = this.pending;
		if (!request) return;
		const target = this.targets.get(request.destinationPath);
		if (!target) return;
		if (target.applyNavigation(request.intent) && this.pending?.id === request.id) {
			this.pending = undefined;
		}
	}
}
