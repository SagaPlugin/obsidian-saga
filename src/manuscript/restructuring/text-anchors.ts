import type { StoredComment } from '../../core/settings';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { snapshotOffsetForEditorPosition } from '../../lore/linking/lore-link-documents';
import { manuscriptTitle, type ManuscriptImpacts } from './impact';

/** Source ranges and destination offsets are exact, body-relative UTF-16 offsets. */
export interface TransferredText { from: number; to: number; path: string; start: number }
export interface Replacement { from: number; to: number; text: string }
const normalized = (s: string) => s.replace(/\r\n?/gu, '\n');

/** Position in the final body after link-preserving rewrites. A range cutting
 * through rewritten markup has no exact endpoint and requires detachment.
 */
function mappedOffset(offset: number, edits: readonly Replacement[]) {
	let delta = 0;
	for (const edit of edits) {
		if (offset <= edit.from) break;
		if (offset < edit.to) return null;
		delta += edit.text.length - (edit.to - edit.from);
	}
	return offset + delta;
}

function originalRange(comment: StoredComment, raw: string) {
	const { frontmatter, body } = splitFrontmatter(raw), quote = comment.text;
	if (!quote || comment.detached) return null;
	const text = normalized(body);
	const candidates = new Set<number>();
	// Older rows can use either editor's coordinates. Only accept an exact, unambiguous reading.
	for (const from of [comment.from, comment.from - normalized(frontmatter).length]) {
		if (from >= 0 && comment.to - comment.from === quote.length && text.slice(from, from + quote.length) === quote) candidates.add(from);
	}
	if (!candidates.size) {
		const first = text.indexOf(quote);
		if (first >= 0 && text.indexOf(quote, first + 1) < 0 && !normalized(frontmatter).includes(quote)) candidates.add(first);
	}
	if (candidates.size !== 1) return null;
	const [from] = candidates;
	const lo = snapshotOffsetForEditorPosition(body, 0, text, from!);
	const hi = snapshotOffsetForEditorPosition(body, 0, text, from! + quote.length);
	return lo === null || hi === null ? null : { from: lo, to: hi };
}

export function transferComment(comment: StoredComment, raw: string, segments: readonly TransferredText[], fallback: string,
	finalBodies: ReadonlyMap<string, string>, rewrites: ReadonlyMap<string, readonly Replacement[]>, review: ManuscriptImpacts): StoredComment {
	const range = originalRange(comment, raw);
	const target = range && segments.find(s => s.from <= range.from && range.to <= s.to);
	if (target && range) {
		const edits = rewrites.get(target.path) ?? [];
		const from = mappedOffset(target.start + range.from - target.from, edits);
		const to = mappedOffset(target.start + range.to - target.from, edits);
		const body = finalBodies.get(target.path);
		if (body === undefined) throw new Error('Missing final comment destination ' + target.path);
		if (from !== null && to !== null && normalized(body.slice(from, to)) === comment.text) {
			const start = normalized(body.slice(0, from)).length;
			return { ...comment, path: target.path, from: start, to: start + comment.text.length };
		}
	}
	if (!comment.detached) review.add({ key: 'comment/' + comment.id, group: 'Comments', subject: comment.body || comment.text,
		consequence: 'The quoted text crosses the new boundary in “' + manuscriptTitle(comment.path) + '”. The comment and its quote stay on “' + manuscriptTitle(target?.path ?? fallback) + '”, detached.' });
	// A zero-width detached anchor never reattaches to an unrelated equal quote at the old offsets.
	return { ...comment, path: target?.path ?? fallback, detached: true, from: 0, to: 0 };
}
