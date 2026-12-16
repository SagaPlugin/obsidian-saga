import { isolateHistory } from '@codemirror/commands';
import type { EditorState, Transaction } from '@codemirror/state';
import { markdownSyntaxSpans, type BodySyntax } from '../../shared/markdown-syntax-spans';
import { normalizeVisibleText, splitFrontmatter } from '../../shared/markdown-visible-text';
import type { ComparisonHunk } from '../snapshot-compare';
import { RECOVERY_USER_EVENT, recoveryProvenance } from './recovery-provenance';

/**
 * Selective passage recovery (docs/architecture.md › Stack review, Recovery): one reviewed difference becomes one exact edit of the live scene body.
 * Planning is pure and refuses anything it cannot prove: a coarse, ambiguous-in-effect or unmapped hunk, an edit that
 * cuts through Markdown structure on either side, unrelated syntax that would change, a restored link (its target may
 * resolve differently now), or text that would turn the body's start into frontmatter. A refusal leaves copy available.
 */

export type RecoveryAction = 'remove' | 'recover' | 'restore' | 'format';
export const RECOVERY_LABELS: Record<RecoveryAction, string> = {
	remove: 'Remove addition', recover: 'Recover passage', restore: 'Restore original wording', format: 'Restore original formatting',
};

export interface RecoveryPlan { action: RecoveryAction; from: number; to: number; insert: string; result: string }
export type RecoveryCheck = { plan: RecoveryPlan } | { refused: string };

const editorText = (text: string) => text.replace(/\r\n?/gu, '\n');

export function recoveryAction(hunk: ComparisonHunk): RecoveryAction {
	if (hunk.formatting) return 'format';
	return hunk.kind === 'insert' ? 'remove' : hunk.kind === 'delete' ? 'recover' : 'restore';
}

/**
 * The basic formatting of the formatting toolbar (owner decision 2026-12-06): emphasis, strong, strikethrough,
 * highlight, inline code, headings, lists, task markers, quotes and `<u>` underline. Links are never formatting.
 */
const FORMATTING = /^(?:Emphasis|StrongEmphasis|EmphasisMark|Strikethrough|StrikethroughMark|Highlight|HighlightMark|InlineCode|CodeMark|ATXHeading\d|SetextHeading\d|HeaderMark|BulletList|OrderedList|ListItem|ListMark|Task|TaskMarker|Blockquote|QuoteMark|HTMLTag|html-element|open-html-element)$/u;
const formattingSpan = (span: BodySyntax) => FORMATTING.test(span.kind);

/** Spans that partly overlap [from, to): one end inside the edit, the other outside. */
const crossing = (spans: readonly BodySyntax[], from: number, to: number) => spans.some(span =>
	(span.from < from && span.to > from && span.to < to) || (span.from > from && span.from < to && span.to > to)
	|| (from === to && span.from < from && span.to > from && /^(?:link|exclusion|comment|math|HTMLTag|InlineCode|CodeText|URL|LinkMark)$/u.test(span.kind)));
const key = (span: BodySyntax, shift = 0) => `${span.kind}:${span.from + shift}:${span.to + shift}:${span.value ?? ''}`;

type Range = { from: number; to: number };

/**
 * Unrelated syntax is unchanged, spans around the edit keep their kind and grow by the edit, and the restored text
 * parses in place as it did in the snapshot. `include` limits the comparison to the span kinds that must hold.
 */
function structureKept(live: readonly BodySyntax[], old: readonly BodySyntax[], result: readonly BodySyntax[], target: Range, source: Range,
	delta: number, inserted: boolean, include: (span: BodySyntax) => boolean): boolean {
	const outside = new Set([
		...live.filter(span => include(span) && span.to <= target.from).map(span => key(span)),
		...live.filter(span => include(span) && span.from >= target.to && !(span.to <= target.from)).map(span => key(span, delta)),
		...live.filter(span => include(span) && span.from <= target.from && span.to >= target.to && !(span.to <= target.from) && !(span.from >= target.to))
			.map(span => `${span.kind}:${span.from}:${span.to + delta}:${span.value ?? ''}`),
		...old.filter(span => include(span) && inserted && span.from >= source.from && span.to <= source.to && span.from !== span.to)
			.map(span => key(span, target.from - source.from)),
	]);
	const produced = new Set(result.filter(include).map(span => key(span)));
	return outside.size === produced.size && [...outside].every(entry => produced.has(entry));
}

/**
 * Plans the edit for one hunk. `live` is the scene body as the originating editor holds it (the text the hunk was
 * computed from); `historical` is the captured body the hunk's old side refers to.
 */
export function planRecovery(live: string, historical: string, hunk: ComparisonHunk): RecoveryCheck {
	const action = recoveryAction(hunk);
	if (hunk.confidence === 'coarse') return { refused: 'This part differs too much for a detailed comparison. Copy the text from Original instead.' };
	// A formatting hunk comes from the exact Markdown comparison; it is never a prose proposal, so `writable` is false.
	if (!hunk.writable && action !== 'format') return { refused: 'The exact place of this text cannot be proven (hidden markup inside it). Copy it instead.' };
	const target = hunk.newSource.kind === 'range' ? { from: hunk.newSource.from, to: hunk.newSource.to }
		: hunk.newSource.kind === 'anchor' ? { from: hunk.newSource.at, to: hunk.newSource.at } : null;
	const source = hunk.oldSource.kind === 'range' ? { from: hunk.oldSource.from, to: hunk.oldSource.to }
		: hunk.oldSource.kind === 'anchor' ? { from: hunk.oldSource.at, to: hunk.oldSource.at } : null;
	if (!target || !source || target.to > live.length || source.to > historical.length) return { refused: 'The text has changed; review the difference again.' };
	const insert = action === 'remove' ? '' : editorText(historical.slice(source.from, source.to));
	const removed = live.slice(target.from, target.to);
	if (!insert && !removed) return { refused: 'Nothing to change here.' };
	const result = live.slice(0, target.from) + insert + live.slice(target.to);
	const delta = insert.length - (target.to - target.from);
	if (!splitFrontmatter(live).frontmatter && splitFrontmatter(result).frontmatter) return { refused: 'The text would turn the scene\'s start into properties. Copy it and paste it yourself.' };
	const liveSpans = markdownSyntaxSpans(live), oldSpans = markdownSyntaxSpans(historical), resultSpans = markdownSyntaxSpans(result);
	if (action === 'format') {
		// Only formatting markup may change: the visible prose stays exactly the same, any HTML is `<u>` underline, and
		// every other span (links, comments, exclusion markers, math, block IDs, code blocks) is unchanged and uncut.
		const visible = (body: string) => normalizeVisibleText(body, { bodyOnly: true }).text;
		if (visible(result) !== visible(live)) return { refused: 'Restoring this formatting would change the prose. Copy the text instead.' };
		if (/<(?!\/?u\s*>)[^>]*>/iu.test(removed + insert)) return { refused: 'Only basic formatting is restored; this change involves other markup.' };
		const other = (span: BodySyntax) => !formattingSpan(span);
		if (crossing(liveSpans.filter(other), target.from, target.to) || crossing(oldSpans.filter(other), source.from, source.to)
			|| !structureKept(liveSpans, oldSpans, resultSpans, target, source, delta, true, other))
			return { refused: 'This formatting change touches a link or other markup. Copy the text and format it yourself.' };
		return { plan: { action, from: target.from, to: target.to, insert, result } };
	}
	if (crossing(liveSpans, target.from, target.to)) return { refused: 'The change cuts through formatting or a link in the current text. Copy the text and edit it yourself.' };
	if (action !== 'remove' && crossing(oldSpans, source.from, source.to)) return { refused: 'The earlier text cuts through formatting or a link. Copy it and edit it yourself.' };
	if (action !== 'remove' && oldSpans.some(span => span.kind === 'link' && span.from >= source.from && span.to <= source.to))
		return { refused: 'The earlier text contains a link, which may point elsewhere now. Copy it and add the link yourself.' };
	if (!structureKept(liveSpans, oldSpans, resultSpans, target, source, delta, action !== 'remove', () => true))
		return { refused: 'The change would alter Markdown structure around it. Copy the text and edit it yourself.' };
	return { plan: { action, from: target.from, to: target.to, insert, result } };
}

/** The part of an `EditorView` recovery uses. */
export interface RecoveryEditor { readonly state: EditorState; dispatch(transaction: Transaction): void; readonly composing?: boolean }

/**
 * One isolated, ordinary undoable transaction carrying recovery provenance, dispatched only when the editor's own
 * filters leave exactly the planned body. Never through `applyStructural` (which restarts history).
 */
export function applyRecovery(editor: RecoveryEditor, plan: RecoveryPlan, token: number): string | null {
	const state = editor.state;
	if (state.readOnly) return 'The scene is read-only right now.';
	if (editor.composing) return 'Text is being composed in this scene.';
	const transaction = state.update({
		changes: { from: plan.from, to: plan.to, insert: plan.insert },
		effects: recoveryProvenance.of({ token, direction: 'apply' }),
		userEvent: RECOVERY_USER_EVENT,
		annotations: isolateHistory.of('full'),
	});
	if (transaction.newDoc.toString() !== plan.result) return 'An editor rule would alter the recovered text, so nothing was changed.';
	editor.dispatch(transaction);
	return null;
}
