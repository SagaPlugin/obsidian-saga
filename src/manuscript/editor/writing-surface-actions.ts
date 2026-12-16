export type LookupKind = 'dictionary' | 'thesaurus';

export interface LookupRequest {
	kind: LookupKind;
	query: string;
	url: string;
}

export type LookupRequestResult =
	| { request: LookupRequest; error?: never }
	| { request?: never; error: string };

const WORD_CHARACTER = /[A-Za-z\u007f-\u00ff-]/;
const ADVERB = /^[A-Za-z\u007f-\u00ff-]+$/;

export function normalizeAdverb(value: string): string {
	return value.trim().toLowerCase();
}

export function wordAtPosition(text: string, position: number): string {
	const safePosition = Math.max(0, Math.min(position, text.length));
	let from = safePosition;
	let to = safePosition;
	while (from > 0 && WORD_CHARACTER.test(text[from - 1] ?? '')) from--;
	while (to < text.length && WORD_CHARACTER.test(text[to] ?? '')) to++;
	return text.slice(from, to);
}

export function adverbAtPosition(text: string, position: number, selectedText = ''): string | null {
	const selected = normalizeAdverb(selectedText);
	const candidate = selected && ADVERB.test(selected)
		? selected
		: normalizeAdverb(wordAtPosition(text, position));
	return ADVERB.test(candidate) && candidate.endsWith('ly') && candidate.length > 3 ? candidate : null;
}

export function isIgnoredAdverb(
	word: string,
	adverbExceptions: readonly string[],
	forbiddenWords: readonly string[],
): boolean {
	const normalized = normalizeAdverb(word);
	return forbiddenWords.some(entry => normalizeAdverb(entry) === normalized)
		|| adverbExceptions.some(entry => normalizeAdverb(entry) === normalized);
}

export function addNormalizedAdverbException(
	adverbExceptions: readonly string[],
	word: string,
): { entries: string[]; changed: boolean } {
	const normalizedWord = normalizeAdverb(word);
	const entries: string[] = [];
	const seen = new Set<string>();
	for (const entry of adverbExceptions) {
		const normalized = normalizeAdverb(entry);
		if (!normalized || seen.has(normalized)) continue;
		seen.add(normalized);
		entries.push(normalized);
	}
	const hadNormalizedWord = seen.has(normalizedWord);
	if (normalizedWord && !hadNormalizedWord) entries.push(normalizedWord);
	const changed = !hadNormalizedWord
		|| entries.length !== adverbExceptions.length
		|| entries.some((entry, index) => entry !== adverbExceptions[index]);
	return { entries, changed };
}

export async function persistAdverbException(
	host: {
		settings: { adverbExceptions: string[] };
		refreshEditor(): void;
		saveSettings(): Promise<void>;
	},
	word: string,
): Promise<boolean> {
	const result = addNormalizedAdverbException(host.settings.adverbExceptions, word);
	if (!result.changed) return false;
	host.settings.adverbExceptions = result.entries;
	// Remove the highlight before waiting for settings I/O.
	host.refreshEditor();
	await host.saveSettings();
	return true;
}

export function normalizeLookupSelection(value: string): string {
	return value.trim();
}

export function encodeLookupQuery(value: string): string {
	return encodeURIComponent(value).replace(/[!'()*]/g, character =>
		`%${character.charCodeAt(0).toString(16).toUpperCase()}`);
}

export function createLookupRequest(
	kind: LookupKind,
	template: string,
	selectedText: string,
): LookupRequestResult {
	const query = normalizeLookupSelection(selectedText);
	if (!query) return { error: `Select text before opening the ${kind}.` };
	const normalizedTemplate = template.trim();
	if (!normalizedTemplate.includes('{query}')) {
		return { error: `The ${kind} URL template must contain {query}.` };
	}
	const url = normalizedTemplate.split('{query}').join(encodeLookupQuery(query));
	try {
		const parsed = new URL(url);
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			return { error: `The ${kind} URL template must use HTTP or HTTPS.` };
		}
	} catch {
		return { error: `The ${kind} URL template is not a valid URL.` };
	}
	return { request: { kind, query, url } };
}

export function createLookupHomeRequest(kind: LookupKind, template: string): LookupRequestResult {
	const normalizedTemplate = template.trim();
	if (!normalizedTemplate.includes('{query}')) {
		return { error: `The ${kind} URL template must contain {query}.` };
	}
	try {
		const parsed = new URL(normalizedTemplate.split('{query}').join('saga-query'));
		if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
			return { error: `The ${kind} URL template must use HTTP or HTTPS.` };
		}
		return { request: { kind, query: '', url: `${parsed.protocol}//${parsed.host}/` } };
	} catch {
		return { error: `The ${kind} URL template is not a valid URL.` };
	}
}

export function isSafeLookupUrl(value: string): boolean {
	try {
		const url = new URL(value);
		return url.protocol === 'https:' || url.protocol === 'http:';
	} catch {
		return false;
	}
}
