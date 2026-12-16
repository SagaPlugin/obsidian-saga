import { EditorState, StateEffect, type Extension, type Transaction } from '@codemirror/state';
import { EditorView, ViewPlugin, type ViewUpdate } from '@codemirror/view';
import { editorInfoField } from 'obsidian';
import type SagaPlugin from '../../main';

export const HEMINGWAY_ANCHOR_MIN = -4;
export const HEMINGWAY_ANCHOR_MAX = 4;
export const DEFAULT_HEMINGWAY_ANCHOR = 0;

export const refreshHemingwayEffect = StateEffect.define<void>();
export const refreshHemingwayLayoutEffect = StateEffect.define<void>();
/** Stacked scenes: position the shared stack scroller; the value is the anchor margin in pixels. */
export const hemingwayStackPositionEffect = StateEffect.define<number>();

export function normalizeHemingwayAnchor(value: unknown): number {
	if (typeof value !== 'number' || !Number.isFinite(value)) return DEFAULT_HEMINGWAY_ANCHOR;
	return Math.max(HEMINGWAY_ANCHOR_MIN, Math.min(HEMINGWAY_ANCHOR_MAX, Math.round(value)));
}

export function hemingwayAnchorPercent(value: unknown): number {
	return 50 + normalizeHemingwayAnchor(value) * 10;
}

export function hemingwayAnchorLabel(value: unknown): string {
	const percent = hemingwayAnchorPercent(value);
	if (percent === 50) return 'Centered (50% from top)';
	return `${percent < 50 ? 'Above' : 'Below'} center (${percent}% from top)`;
}

export function hemingwayScrollMargin(viewportHeight: number, anchor: unknown): number | null {
	if (!Number.isFinite(viewportHeight) || viewportHeight <= 1) return null;
	return Math.max(0, Math.min(viewportHeight - 1, Math.round(viewportHeight * hemingwayAnchorPercent(anchor) / 100)));
}

export function hemingwayBottomSpaceHeight(viewportHeight: number, anchor: unknown, lineHeight: number): number {
	const margin = hemingwayScrollMargin(viewportHeight, anchor);
	if (margin === null || !Number.isFinite(lineHeight)) return 0;
	return Math.max(0, Math.round(viewportHeight - margin - Math.max(0, lineHeight)));
}

/**
 * The stack scroll offset that puts a caret at the anchor. The stack is one writing surface: the caret's
 * offset is measured from the stack's top, so earlier scenes count and the top of the manuscript clamps.
 */
export function hemingwayStackScrollTop(scrollTop: number, caretOffset: number, yMargin: number, maxScrollTop: number): number {
	const target = scrollTop + caretOffset - yMargin;
	return Math.max(0, Math.min(Math.max(0, maxScrollTop), Math.round(target)));
}

export interface HemingwayRepositionReason {
	docChanged: boolean;
	settingsChanged: boolean;
	hasFocus: boolean;
	isSelectedEditor: boolean;
	enabled: boolean;
	eligible: boolean;
}

export function shouldRepositionHemingway(reason: HemingwayRepositionReason): boolean {
	if (!reason.enabled || !reason.eligible) return false;
	if (!reason.docChanged && !reason.settingsChanged) return false;
	return reason.settingsChanged ? reason.isSelectedEditor : reason.hasFocus;
}

function viewportHeight(view: EditorView, manuscript: boolean): number {
	if (manuscript) {
		const stack = view.dom.closest<HTMLElement>('.scrivenings-scrollable-stack');
		if (stack) return stack.clientHeight;
	}
	return view.scrollDOM.clientHeight;
}

/** Exported separately so the transaction contract can be tested without a browser DOM. */
export function hemingwayTransactionExtension(
	plugin: SagaPlugin,
	manuscript: boolean,
	scenePath: string | undefined,
	getView: () => EditorView | null,
): Extension {
	return EditorState.transactionExtender.of((transaction: Transaction) => {
		const view = getView();
		if (!view) return null;
		const settingsChanged = transaction.effects.some(effect => effect.is(refreshHemingwayEffect));
		const path = manuscript ? scenePath : transaction.startState.field(editorInfoField, false)?.file?.path;
		if (!shouldRepositionHemingway({
			docChanged: transaction.docChanged,
			settingsChanged,
			hasFocus: view.hasFocus,
			isSelectedEditor: plugin.analysis.formattingEditor() === view,
			enabled: plugin.settings.hemingwayMode,
			eligible: !!path && plugin.isPathInActiveManuscript(path),
		})) return null;

		const yMargin = hemingwayScrollMargin(viewportHeight(view, manuscript), plugin.settings.hemingwayAnchor);
		if (yMargin === null) return null;
		// CodeMirror clamps scrollIntoView margins to the editor's own height, which in the stack is one
		// auto-height scene; a short scene would then anchor near the viewport top. Stacked scenes position
		// the stack scroller directly instead.
		if (manuscript) return { effects: hemingwayStackPositionEffect.of(yMargin) };
		return {
			effects: EditorView.scrollIntoView(transaction.newSelection.main, { y: 'start', yMargin }),
		};
	});
}

/** One positioning extension shared by eligible native and stacked writing surfaces. */
export function hemingwayModeExtension(plugin: SagaPlugin, manuscript = false, scenePath?: string,
	isLastManuscriptScene: () => boolean = () => true): Extension {
	let view: EditorView | null = null;
	class HemingwayViewRegistration {
		constructor(readonly editor: EditorView) { view = editor; }
		update(update: ViewUpdate): void {
			if (!manuscript) return;
			let yMargin: number | null = null;
			for (const transaction of update.transactions) {
				for (const effect of transaction.effects) if (effect.is(hemingwayStackPositionEffect)) yMargin = effect.value;
			}
			if (yMargin !== null) this.positionStack(yMargin);
		}
		private positionStack(yMargin: number): void {
			this.editor.requestMeasure({
				key: this,
				read: editor => {
					const stack = editor.dom.closest<HTMLElement>('.scrivenings-scrollable-stack');
					const caret = editor.state.selection.main;
					const coords = stack ? editor.coordsAtPos(caret.head, caret.assoc < 0 ? -1 : 1) : null;
					if (!stack || !coords) return null;
					const offset = coords.top - stack.getBoundingClientRect().top - stack.clientTop;
					return { stack, scrollTop: hemingwayStackScrollTop(stack.scrollTop, offset, yMargin, stack.scrollHeight - stack.clientHeight) };
				},
				write: measured => {
					if (measured && Math.abs(measured.stack.scrollTop - measured.scrollTop) >= 1) measured.stack.scrollTop = measured.scrollTop;
				},
			});
		}
		destroy(): void { if (view === this.editor) view = null; }
	}
	const viewRegistration = ViewPlugin.define(editor => new HemingwayViewRegistration(editor));
	const bottomSpace = EditorView.contentAttributes.of(editor => {
		const path = manuscript ? scenePath : editor.state.field(editorInfoField, false)?.file?.path;
		if (!plugin.settings.hemingwayMode || !path || !plugin.isPathInActiveManuscript(path)
			|| (manuscript && !isLastManuscriptScene())) return null;
		const height = hemingwayBottomSpaceHeight(
			viewportHeight(editor, manuscript),
			plugin.settings.hemingwayAnchor,
			editor.defaultLineHeight,
		);
		return height ? {
			class: 'saga-hemingway-bottom-space',
			style: `padding-bottom: ${height}px !important`,
		} : null;
	});
	return [
		viewRegistration,
		hemingwayTransactionExtension(plugin, manuscript, scenePath, () => view),
		bottomSpace,
	];
}
