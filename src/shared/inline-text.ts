import { actionButton } from './action-button';
import { DRAFT_SAVE_LABEL, DRAFT_USE_SAVED_LABEL, type DraftTarget, type SessionDrafts } from '../core/session-drafts';

export interface InlineTextOptions {
	/** The saved text the field shows and edits from. */
	value: string;
	/** Accessible name, such as "Hook of The Return". */
	label: string;
	/** The question the field answers: its tooltip while empty and its placeholder while editing. */
	prompt?: string;
	drafts: SessionDrafts;
	target: DraftTarget;
	/** The note the text belongs to. A draft kept for another note at the same path is not this field's. */
	file?: object;
	/** Guarded write against `expected`. Resolves once the owner holds the saved value. */
	save(value: string, expected: string): Promise<void>;
	/** The owner must not re-render this field between `opened` and `closed`. */
	opened(field: InlineText): void;
	/** `refocus`: the author stayed on the keyboard, so the field's resting button should take focus once it is rendered. */
	closed(field: InlineText, refocus: boolean): void;
	/** Starts in editing (a new item); an empty result then saves nothing. */
	create?: boolean;
	/** Custom resting content instead of the clamped text. */
	display?(button: HTMLButtonElement): void;
}

/**
 * A multiline text edited in place: a quiet button showing the text, replaced by a textarea of the same width while
 * editing. Enter or leaving it saves, Shift+Enter is a new line, Escape restores. A refused save keeps the text as
 * a session draft with **Save my text** and **Use saved text**; while one is kept, editing changes only the draft.
 */
export class InlineText {
	private input: HTMLTextAreaElement | null = null;
	private saving = false;

	constructor(private readonly host: HTMLElement, private readonly options: InlineTextOptions) {
		if (options.create && !this.draft()) this.edit();
		else this.show();
	}

	get editing(): boolean { return this.input !== null; }

	private draft() {
		const { drafts, target, file } = this.options, draft = drafts.get(target);
		return draft?.file !== undefined && file !== undefined && draft.file !== file ? undefined : draft;
	}

	edit(): void {
		if (this.input) return;
		const { options } = this;
		this.host.empty();
		const input = this.input = this.host.createEl('textarea', { cls: 'saga-inline-text-input',
			attr: { 'aria-label': options.label, rows: '2', ...(options.prompt ? { placeholder: options.prompt } : {}) } });
		input.value = this.draft()?.value ?? options.value;
		options.opened(this);
		input.addEventListener('blur', () => { void this.commit(); });
		input.addEventListener('keydown', event => {
			event.stopPropagation();
			if (event.isComposing) return;
			if (event.key === 'Escape') { event.preventDefault(); this.close(true); }
			else if (event.key === 'Enter' && !event.shiftKey) { event.preventDefault(); void this.commit(true); }
		});
		input.focus();
		input.setSelectionRange(input.value.length, input.value.length);
	}

	/** Saves what was typed. Also called by the owner before it has to move or remove the field. */
	async commit(refocus = false): Promise<void> {
		const { input, options } = this;
		if (!input || this.saving) return;
		const value = input.value;
		if (this.draft()) { options.drafts.edit(options.target, value); this.close(refocus); return; }
		if (value === options.value || options.create && !value.trim()) { this.close(refocus); return; }
		await this.write(value, refocus);
	}

	private async write(value: string, refocus: boolean, attempt?: number): Promise<void> {
		const { options } = this;
		this.saving = true;
		if (this.input) { this.input.readOnly = true; this.input.addClass('is-saving'); }
		try {
			await options.save(value, options.value);
			options.value = value;
			if (attempt !== undefined) options.drafts.resolve(options.target, attempt);
		} catch (error) {
			options.drafts.refuse(options.target, value, options.value, error instanceof Error ? error.message : String(error), { attempt, file: options.file });
		}
		this.saving = false;
		this.close(refocus);
	}

	private close(refocus: boolean): void {
		const wasEditing = this.input !== null;
		this.input = null;
		this.show();
		if (wasEditing) this.options.closed(this, refocus);
	}

	private show(): void {
		const { options } = this, draft = this.draft();
		this.host.empty();
		const text = draft?.value ?? options.value;
		const button = this.host.createEl('button', { cls: `saga-inline-text${text ? '' : ' is-empty'}${draft ? ' is-draft' : ''}`,
			attr: { type: 'button', 'aria-label': `Edit ${options.label}`, title: text || options.prompt || '' } });
		if (options.display && !draft) options.display(button);
		else button.createSpan({ cls: 'saga-inline-text-value', text: text || '—' });
		button.addEventListener('click', () => this.edit());
		if (!draft) return;
		const recovery = this.host.createDiv({ cls: 'saga-inline-text-recovery', attr: { role: 'status' } });
		recovery.createDiv({ cls: 'saga-inline-text-problem', text: draft.message });
		recovery.createDiv({ cls: 'saga-inline-text-saved', text: `Saved value: ${options.value || '(empty)'}` });
		actionButton(recovery, { text: DRAFT_SAVE_LABEL, icon: 'save', accent: true }).addEventListener('click', () => {
			if (this.saving) return;
			options.opened(this);
			void this.write(draft.value, false, draft.revision).then(() => options.closed(this, false));
		});
		actionButton(recovery, { text: DRAFT_USE_SAVED_LABEL, icon: 'rotate-ccw' }).addEventListener('click', () => {
			options.drafts.discard(options.target);
			this.show();
			options.opened(this);
			options.closed(this, false);
		});
	}
}

/**
 * The editors open in a table, by row. The table leaves such a row alone, and saves its text before it moves or removes
 * the row, which would otherwise drop the focus and what was typed.
 */
export class OpenEditors {
	private readonly rows = new Map<object, string>();

	open(editor: object, row: string): void { this.rows.set(editor, row); }
	close(editor: object): void { this.rows.delete(editor); }
	clear(): void { this.rows.clear(); }
	/** Rows with an open editor. */
	held(): Set<string> { return new Set(this.rows.values()); }
	/** Saves open texts as if they lost focus: those of one row, or all. */
	commit(row?: string): void {
		for (const [editor, key] of [...this.rows]) if (editor instanceof InlineText && (row === undefined || key === row)) void editor.commit();
	}
}

/** The `data-field` that has focus inside a row, and its return after the row was rendered anew. */
export function focusedField(row: HTMLElement): string | undefined {
	const active = row.ownerDocument.activeElement;
	return active && row.contains(active) ? active.closest<HTMLElement>('[data-field]')?.dataset.field : undefined;
}
export function focusField(row: HTMLElement | undefined, field: string | undefined): void {
	if (field) row?.querySelector<HTMLElement>(`button[data-field="${field}"], [data-field="${field}"] button`)?.focus({ preventScroll: true });
}
