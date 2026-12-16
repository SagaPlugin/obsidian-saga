import { Annotation, EditorSelection, type SelectionRange } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import type { VerticalSceneNavigationIntent } from '../manuscript-navigation';

const navigationSelection = Annotation.define<boolean>();

/** Hit-test the actual edge row, rather than counting characters in a source paragraph. */
export function verticalDestinationSelection(view: EditorView, intent: VerticalSceneNavigationIntent): SelectionRange | null {
	const first = intent.edge === 'first';
	const edge = first ? 0 : view.state.doc.length;
	const coords = view.coordsAtPos(edge, first ? 1 : -1);
	if (!coords) return null;
	const hit = view.posAtCoords({
		x: view.contentDOM.getBoundingClientRect().left + intent.goalColumn,
		y: (coords.top + coords.bottom) / 2,
	});
	if (hit == null) return null;
	let position = hit;

	// posAtCoords is a hit test, not a movement command: unlike moveVertically it
	// doesn't skip atomic ranges. Keep hidden link targets/markers out of the caret.
	for (;;) {
		const before = position;
		for (const ranges of view.state.facet(EditorView.atomicRanges)) {
			ranges(view).between(position, position, (from, to) => {
				if (from < position && to > position) position = first ? to : from;
			});
		}
		if (position === before) break;
	}

	// At a wrap point the same offset belongs to two visual rows. Retain the
	// association on the row we hit, including when a short row clamps the goal.
	const preceding = view.coordsAtPos(position, -1);
	const following = view.coordsAtPos(position, 1);
	const onRow = (rect: { top: number; bottom: number } | null) => !!rect && rect.top < coords.bottom && rect.bottom > coords.top;
	const assoc = onRow(preceding) && !onRow(following) ? -1 : onRow(following) && !onRow(preceding) ? 1 : first ? 1 : -1;
	return EditorSelection.cursor(position, assoc, undefined, intent.goalColumn);
}

/** Only a just-requested vertical handoff owns work; all other selections cancel it. */
export class VerticalSceneNavigation {
	private pending: VerticalSceneNavigationIntent | undefined;
	private frame: number | undefined;
	private attempts = 0;
	private readonly window: Window;

	constructor(private readonly view: EditorView) { this.window = view.dom.ownerDocument.defaultView ?? window; }

	apply(intent: VerticalSceneNavigationIntent): void {
		this.cancel();
		this.view.focus();
		// Engaging the actual edge first reveals any HTML source there before
		// measuring. This also gives unrendered destinations a real scroll target.
		this.select(EditorSelection.cursor(intent.edge === 'first' ? 0 : this.view.state.doc.length,
			intent.edge === 'first' ? 1 : -1, undefined, intent.goalColumn));
		this.pending = intent;
		this.attempts = 0;
		this.refine();
	}

	update(update: ViewUpdate): void {
		if (update.docChanged || (update.selectionSet && !update.transactions.every(transaction => transaction.annotation(navigationSelection)))
			|| (update.focusChanged && !update.view.hasFocus)) this.cancel();
	}

	cancel(): void {
		this.pending = undefined;
		if (this.frame !== undefined) this.window.cancelAnimationFrame(this.frame);
		this.frame = undefined;
	}

	destroy(): void { this.cancel(); }

	private select(selection: SelectionRange): void {
		this.view.dispatch({ selection: EditorSelection.create([selection]), annotations: navigationSelection.of(true),
			effects: EditorView.scrollIntoView(selection, { y: 'nearest' }) });
	}

	private refine(): void {
		this.frame = undefined;
		const intent = this.pending;
		if (!intent || !this.view.hasFocus || !this.view.dom.isConnected) { this.cancel(); return; }
		const selection = verticalDestinationSelection(this.view, intent);
		if (selection) {
			const current = this.view.state.selection.main;
			if (current.head !== selection.head || current.assoc !== selection.assoc || current.goalColumn !== selection.goalColumn)
				this.select(selection);
		} else {
			// A distant edge can still be represented by estimated height. Reveal it
			// in the outer stack without Find's centring, then remeasure next frame.
			const scroller = this.view.dom.closest<HTMLElement>('.scrivenings-scrollable-stack');
			if (scroller) {
				const edge = intent.edge === 'first' ? 0 : this.view.state.doc.length;
				const block = this.view.lineBlockAt(edge), box = scroller.getBoundingClientRect();
				const y = this.view.documentTop + (intent.edge === 'first' ? block.top : block.bottom);
				if (y < box.top) scroller.scrollTop += y - box.top;
				else if (y > box.bottom) scroller.scrollTop += y - box.bottom;
			}
		}
		// One verification also accounts for selection-dependent source revealing.
		// No idle work or unbounded layout/scroll loop survives the handoff.
		if (++this.attempts < 3) this.frame = this.window.requestAnimationFrame(() => this.refine());
		else this.pending = undefined;
	}
}

export const manuscriptVerticalNavigation = ViewPlugin.fromClass(VerticalSceneNavigation, {
	eventHandlers: {
		keydown() { this.cancel(); },
		mousedown() { this.cancel(); },
		wheel() { this.cancel(); },
	},
});
