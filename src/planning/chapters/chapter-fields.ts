/**
 * A Chapter's own planning fields. They live on its Canvas group's `saga` marker beside Summary
 * (`SagaCanvasMetadata`, kind `chapter-group`) and nowhere else; absent means unset. Reading never repairs: a value
 * that is not text reads as unset, and an ending type Saga doesn't know is kept as stored.
 */
import { readSagaCanvasMetadata, type PlanningCanvasSnapshot, type SagaCanvasMetadata } from '../canvas/planning-canvas-adapter';

export type ChapterMarker = Extract<SagaCanvasMetadata, { kind: 'chapter-group' }>;
export type ChapterTextField = 'summary' | 'purpose' | 'hook' | 'ending' | 'change';
export type ChapterField = ChapterTextField | 'endingType' | 'tone';
export type ChapterFields = Readonly<Record<ChapterField, string>>;

/** The planning fields below Summary, in the order the Chapter plays out, each with the question it answers. */
export const CHAPTER_PLANNING_FIELDS: readonly { key: Exclude<ChapterTextField, 'summary'>; label: string; prompt: string }[] = [
	{ key: 'purpose', label: 'Purpose', prompt: 'Why does this chapter exist? What would be lost without it?' },
	{ key: 'hook', label: 'Hook', prompt: 'What pulls the reader in at the start?' },
	{ key: 'ending', label: 'Ending', prompt: 'What makes the reader turn the page, or lets them rest?' },
	{ key: 'change', label: 'Change', prompt: 'What’s different by the end?' },
];
export const CHAPTER_TONE_PROMPT = 'What should the reader feel?';

/** Ending types by stored key. */
export const CHAPTER_ENDING_TYPES: readonly { key: string; label: string }[] = [
	{ key: 'cliffhanger', label: 'Cliffhanger' }, { key: 'reveal', label: 'Reveal' }, { key: 'decision', label: 'Decision' },
	{ key: 'question', label: 'Question' }, { key: 'resolution', label: 'Resolution' },
];
export function chapterEndingLabel(value: string): string {
	return CHAPTER_ENDING_TYPES.find(type => type.key === value)?.label ?? value;
}

/** Suggested emotional tones. The stored tone is its own text, so the author's words are as good as a suggestion. */
export const CHAPTER_TONE_SUGGESTIONS = ['Fear', 'Unease', 'Curiosity', 'Excitement', 'Wonder', 'Joy', 'Amusement', 'Tenderness', 'Longing', 'Hope',
	'Triumph', 'Sadness', 'Anger', 'Relief'] as const;
const toneKey = (value: string) => value.normalize('NFKC').toLocaleLowerCase();

/** Whether two tones are the same in another spelling. */
export function sameChapterTone(left: string, right: string): boolean { return toneKey(normalizeChapterTone(left)) === toneKey(normalizeChapterTone(right)); }

/** One line of tone text; a different spelling of a known tone takes that tone's spelling, so one tone never splits in two. */
export function normalizeChapterTone(value: string, known: readonly string[] = CHAPTER_TONE_SUGGESTIONS): string {
	const text = value.replace(/\s+/gu, ' ').trim();
	return known.find(tone => toneKey(tone) === toneKey(text)) ?? text;
}

/** The tones offered for a book: the suggestions, then the author's own tones already used on its Planning Canvas. */
export function chapterToneChoices(snapshot: Pick<PlanningCanvasSnapshot, 'nodes'>): string[] {
	const tones = new Map<string, string>(CHAPTER_TONE_SUGGESTIONS.map(tone => [toneKey(tone), tone]));
	const own: string[] = [];
	for (const node of snapshot.nodes) {
		const marker = readSagaCanvasMetadata(node.data);
		const tone = marker?.kind === 'chapter-group' ? normalizeChapterTone(readChapterFields(marker).tone) : '';
		if (!tone || tones.has(toneKey(tone))) continue;
		tones.set(toneKey(tone), tone); own.push(tone);
	}
	return [...CHAPTER_TONE_SUGGESTIONS, ...own.sort((left, right) => left.localeCompare(right))];
}

export const CHAPTER_FIELD_KEYS: readonly ChapterField[] = ['summary', 'purpose', 'hook', 'ending', 'endingType', 'change', 'tone'];

export function readChapterFields(marker: ChapterMarker): ChapterFields {
	const raw = marker as Readonly<Record<string, unknown>>;
	return Object.fromEntries(CHAPTER_FIELD_KEYS.map(key => [key, typeof raw[key] === 'string' ? raw[key] : ''])) as ChapterFields;
}

/** A field's stored text, or undefined for an unset one, which leaves the marker. */
export function chapterFieldValue(field: ChapterField, value: string): string | undefined {
	const text = field === 'tone' ? normalizeChapterTone(value) : field === 'endingType' ? value.trim() : value;
	return text || undefined;
}
