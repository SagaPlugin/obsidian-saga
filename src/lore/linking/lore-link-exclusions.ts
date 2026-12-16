/**
 * Occurrence-level automatic-linking exclusions live in the prose itself, as an
 * HTML comment immediately after the excluded wording:
 *
 *     Bear<!-- saga-nolink: Bear -->
 *
 * The marker travels with its text through edits, moves, renames, reloads and
 * other editors, so it needs no offset bookmark or settings record. It applies
 * only while exactly its recorded wording precedes it; otherwise it is inert and
 * protects nothing, so it can never drift onto other text. (Wording joined to a
 * preceding word stays protected; the matcher never links inside a word anyway.)
 * It follows the wording rather than preceding it because a line beginning with `<!--` would turn that whole line into a CommonMark HTML
 * block, changing how the paragraph renders and what may be linked.
 */
export const EXCLUSION_PREFIX = '<!-- saga-nolink: ';
const EXCLUSION_SUFFIX = ' -->';

export interface LinkExclusion {
	/** Start of the protected wording when valid, otherwise the marker start. Snapshot-relative. */
	from: number;
	/** Marker start, which is also the end of the protected wording. */
	markerFrom: number;
	/** Marker end. */
	to: number;
	/** Wording recorded in the marker. */
	text: string;
	/** False when the recorded wording no longer precedes the marker. */
	valid: boolean;
}

/** HTML comments cannot contain `--` or end in `-`; a marker is also single-line. */
export function canExcludeText(text: string): boolean {
	return text.length > 0 && !/--|[\r\n]/u.test(text) && !text.endsWith('-');
}

export function exclusionMarker(text: string): string {
	if (!canExcludeText(text)) throw new Error('This wording cannot be kept unlinked. Unlink it without keeping it unlinked instead.');
	return EXCLUSION_PREFIX + text + EXCLUSION_SUFFIX;
}

/** Every marker in `source`, in order. Plain string search, no Markdown parse. */
export function linkExclusions(source: string): LinkExclusion[] {
	const exclusions: LinkExclusion[] = [];
	for (let markerFrom = source.indexOf(EXCLUSION_PREFIX); markerFrom >= 0; markerFrom = source.indexOf(EXCLUSION_PREFIX, markerFrom + 1)) {
		const lineEnd = source.indexOf('\n', markerFrom), close = source.indexOf(EXCLUSION_SUFFIX, markerFrom + EXCLUSION_PREFIX.length);
		if (close < 0 || (lineEnd >= 0 && close > lineEnd)) continue;
		const text = source.slice(markerFrom + EXCLUSION_PREFIX.length, close), to = close + EXCLUSION_SUFFIX.length;
		const start = markerFrom - text.length;
		const valid = canExcludeText(text) && start >= 0 && source.slice(start, markerFrom) === text;
		exclusions.push({ from: valid ? start : markerFrom, markerFrom, to, text, valid });
		markerFrom = to - 1;
	}
	return exclusions;
}
