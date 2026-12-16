// The Formatting rail's controls. Each applies one shared formatting edit to the analysed surface's
// writing target; a pointer press keeps the editor's focus and selection.
import { setIcon } from 'obsidian';
import type { EditorView } from '@codemirror/view';
import { applyFormattingAction, type FormattingAction } from '../manuscript/editor/formatting-actions';
import { isDomInstance } from '../shared/dom-instance';
import type { RailContent, RailContext } from './writing-rails';
import { RAIL_RETRACT_DELAY } from './writing-rail-model';

export interface FormattingRailAction { readonly icon: string; readonly title: string; readonly action: FormattingAction }
export type FormattingRailEntry =
	| ({ readonly kind: 'action' } & FormattingRailAction)
	| { readonly kind: 'separator' }
	| { readonly kind: 'flyout'; readonly title: string; readonly text?: string; readonly icon?: string; readonly items: readonly FormattingRailAction[] };

const action = (icon: string, title: string, formatting: FormattingAction): FormattingRailAction => ({ icon, title, action: formatting });

/** The rail's controls, groups and flyouts, top to bottom. */
export const FORMATTING_RAIL: readonly FormattingRailEntry[] = [
	{ kind: 'action', ...action('undo-2', 'Undo', 'undo') },
	{ kind: 'action', ...action('redo-2', 'Redo', 'redo') },
	{ kind: 'separator' },
	{ kind: 'action', ...action('eraser', 'Clear formatting', 'clear') },
	{ kind: 'separator' },
	{ kind: 'action', ...action('heading-2', 'Heading 2', 'heading-2') },
	{ kind: 'action', ...action('heading-3', 'Heading 3', 'heading-3') },
	{ kind: 'flyout', title: 'More headings', text: 'Hn', items: [
		action('heading-1', 'Heading 1', 'heading-1'),
		action('heading-4', 'Heading 4', 'heading-4'),
		action('heading-5', 'Heading 5', 'heading-5'),
		action('heading-6', 'Heading 6', 'heading-6'),
	] },
	{ kind: 'separator' },
	{ kind: 'action', ...action('bold', 'Bold', 'bold') },
	{ kind: 'action', ...action('italic', 'Italic', 'italic') },
	{ kind: 'action', ...action('strikethrough', 'Strikethrough', 'strikethrough') },
	{ kind: 'action', ...action('underline', 'Underline', 'underline') },
	{ kind: 'action', ...action('highlighter', 'Highlight', 'highlight') },
	{ kind: 'separator' },
	{ kind: 'flyout', title: 'Lists and indentation', icon: 'list', items: [
		action('list-checks', 'Checklist', 'checklist'),
		action('list-ordered', 'Numbered list', 'numbered-list'),
		action('list', 'Bulleted list', 'bulleted-list'),
		action('indent-decrease', 'Outdent', 'outdent'),
		action('indent-increase', 'Indent', 'indent'),
	] },
];

/** A press keeps the editor's focus and selection; activation follows on click (pointer or Enter/Space). */
function keepEditorSelection(element: HTMLElement): void {
	element.addEventListener('mousedown', event => { event.preventDefault(); event.stopPropagation(); });
}

function actionButton(parent: HTMLElement, spec: FormattingRailAction, apply: (action: FormattingAction) => void, after?: () => void): HTMLButtonElement {
	const button = parent.createEl('button', { cls: 'saga-rail-button', attr: { type: 'button', 'aria-label': spec.title, title: spec.title } });
	setIcon(button, spec.icon);
	keepEditorSelection(button);
	button.addEventListener('click', event => {
		event.preventDefault(); event.stopPropagation();
		apply(spec.action);
		after?.();
	});
	return button;
}

/**
 * A flyout of related actions, opened inward from the rail. It shows while the pointer is over its
 * trigger or panel (with a short grace to cross the gap), while focus is inside it, or when pinned
 * by clicking its trigger. Its panel stays after the trigger in the DOM, so Tab moves into it.
 */
class FormattingFlyout {
	private readonly wrapper: HTMLElement;
	private readonly trigger: HTMLButtonElement;
	private readonly panel: HTMLElement;
	private readonly doc: Document;
	private hovered = false;
	private focused = false;
	private pinned = false;
	private dismissed = false;
	private shown = false;
	private leaveTimer: number | undefined;

	constructor(parent: HTMLElement, spec: Extract<FormattingRailEntry, { kind: 'flyout' }>, private readonly rail: RailContext,
		apply: (action: FormattingAction) => void, private readonly siblings: FormattingFlyout[]) {
		this.doc = parent.ownerDocument;
		this.wrapper = parent.createDiv('saga-rail-flyout');
		this.trigger = this.wrapper.createEl('button', { cls: `saga-rail-button${spec.text ? ' mod-text' : ''}`,
			attr: { type: 'button', 'aria-label': spec.title, title: spec.title, 'aria-haspopup': 'true', 'aria-expanded': 'false' } });
		if (spec.text) this.trigger.setText(spec.text);
		else if (spec.icon) setIcon(this.trigger, spec.icon);
		this.panel = this.wrapper.createDiv({ cls: 'saga-rail-flyout-panel', attr: { role: 'group', 'aria-label': spec.title } });
		for (const item of spec.items) actionButton(this.panel, item, apply, () => { this.pinned = false; this.update(); });

		keepEditorSelection(this.trigger);
		this.trigger.addEventListener('click', event => {
			event.preventDefault(); event.stopPropagation();
			const pin = !this.pinned || this.dismissed;
			for (const other of this.siblings) if (other !== this) other.unpin();
			this.pinned = pin;
			this.dismissed = false;
			this.update();
		});
		this.wrapper.addEventListener('pointerenter', () => {
			this.win.clearTimeout(this.leaveTimer); this.leaveTimer = undefined;
			this.hovered = true; this.dismissed = false; this.update();
		});
		this.wrapper.addEventListener('pointerleave', () => {
			this.win.clearTimeout(this.leaveTimer);
			this.leaveTimer = this.win.setTimeout(() => { this.leaveTimer = undefined; this.hovered = false; this.update(); }, RAIL_RETRACT_DELAY);
		});
		this.wrapper.addEventListener('focusin', () => { this.focused = true; this.update(); });
		this.wrapper.addEventListener('focusout', event => {
			if (isDomInstance(event.relatedTarget, Node) && this.wrapper.contains(event.relatedTarget)) return;
			this.focused = false; this.dismissed = false; this.update();
		});
		this.wrapper.addEventListener('keydown', event => {
			if (event.key !== 'Escape' || !this.shown) return;
			event.preventDefault(); event.stopPropagation();
			const returnFocus = this.panel.contains(this.doc.activeElement);
			this.pinned = false; this.dismissed = true; this.update();
			if (returnFocus) this.trigger.focus();
		});
	}

	private get win(): Window { return this.doc.defaultView ?? window; }

	get open(): boolean { return this.shown; }

	unpin(): void { if (this.pinned) { this.pinned = false; this.update(); } }

	reposition(): void { if (this.shown) this.rail.placeFlyout(this.trigger, this.panel); }

	dispose(): void {
		this.win.clearTimeout(this.leaveTimer); this.leaveTimer = undefined;
		this.doc.removeEventListener('pointerdown', this.onOutsidePointer, true);
	}

	private update(): void {
		const shown = !this.dismissed && (this.hovered || this.focused || this.pinned);
		if (this.pinned) this.doc.addEventListener('pointerdown', this.onOutsidePointer, true);
		else this.doc.removeEventListener('pointerdown', this.onOutsidePointer, true);
		if (shown === this.shown) return;
		this.shown = shown;
		this.wrapper.toggleClass('is-open', shown);
		this.trigger.setAttr('aria-expanded', String(shown));
		if (shown) this.rail.placeFlyout(this.trigger, this.panel);
		else this.rail.released();
	}

	private readonly onOutsidePointer = (event: PointerEvent): void => {
		if (isDomInstance(event.target, Node) && this.wrapper.contains(event.target)) return;
		this.unpin();
	};
}

/** Builds the Formatting rail's controls into `list`. */
export function buildFormattingRail(list: HTMLElement, rail: RailContext, editor: () => EditorView | null): RailContent {
	const apply = (formatting: FormattingAction): void => {
		const view = editor();
		if (view) applyFormattingAction(view, formatting);
	};
	const flyouts: FormattingFlyout[] = [];
	for (const entry of FORMATTING_RAIL) {
		if (entry.kind === 'separator') list.createDiv({ cls: 'saga-rail-separator', attr: { 'aria-hidden': 'true' } });
		else if (entry.kind === 'action') actionButton(list, entry, apply);
		else flyouts.push(new FormattingFlyout(list, entry, rail, apply, flyouts));
	}
	return {
		sync: () => {},
		holding: () => flyouts.some(flyout => flyout.open),
		reposition: () => { for (const flyout of flyouts) flyout.reposition(); },
		dispose: () => { for (const flyout of flyouts) flyout.dispose(); },
	};
}
