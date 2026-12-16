// Editorial and Echo Finder numeric options: optional settings fields (absent on older data) with their
// defaults and accepted ranges (contract D3/D4). Pure, so analysis, views and Settings share one definition.
export interface EditorialNumberSettings {
	editorialReadingSpeed?: number;
	editorialMattrWindow?: number;
	echoPhraseMinWords?: number;
	echoPhraseMaxWords?: number;
	echoPhraseDistance?: number;
}

/** Editorial and Echo Finder numeric options with their defaults and accepted ranges (contract D3/D4). */
export const EDITORIAL_NUMBER_SETTINGS = {
	editorialReadingSpeed: { name: 'Reading speed', desc: 'Words per minute for Editorial’s estimated reading time.', fallback: 250, min: 50, max: 1000 },
	editorialMattrWindow: { name: 'Vocabulary diversity window', desc: 'Words per moving window for vocabulary diversity (MATTR). Windows never cross a scene.', fallback: 100, min: 10, max: 1000 },
	echoPhraseMinWords: { name: 'Shortest echo phrase', desc: 'Fewest consecutive words Echo Finder reports as a phrase (2–6).', fallback: 3, min: 2, max: 6 },
	echoPhraseMaxWords: { name: 'Longest echo phrase', desc: 'Most consecutive words Echo Finder reports as a phrase (2–6).', fallback: 5, min: 2, max: 6 },
	echoPhraseDistance: { name: 'Nearby phrase distance', desc: 'Words between two occurrences for a phrase to count as a nearby repeat.', fallback: 150, min: 10, max: 5000 },
} as const;
export type EditorialNumberSetting = keyof typeof EDITORIAL_NUMBER_SETTINGS;

/** The sentence and paragraph length thresholds of the Pacing highlights, in words. */
export const PACING_WORD_RANGE = { min: 1, max: 10000 } as const;

/** A whole number typed into Settings, or null when the text is not one within `min`–`max` (no partial parse: `12abc` is refused). */
export function settingWholeNumber(text: string, min: number, max: number): number | null {
	const trimmed = text.trim();
	if (!/^[+-]?\d+$/u.test(trimmed)) return null;
	const value = Number(trimmed);
	return Number.isSafeInteger(value) && value >= min && value <= max ? value : null;
}

/** The resolved option: the stored whole number when it is in range, otherwise the default. */
export function editorialNumber(settings: EditorialNumberSettings, key: EditorialNumberSetting): number {
	const { fallback, min, max } = EDITORIAL_NUMBER_SETTINGS[key];
	const value = settings[key];
	return typeof value === 'number' && Number.isInteger(value) && value >= min && value <= max ? value : fallback;
}

/** The phrase range, with a maximum below the minimum treated as the minimum. */
export function echoPhraseRange(settings: EditorialNumberSettings): { minWords: number; maxWords: number } {
	const minWords = editorialNumber(settings, 'echoPhraseMinWords');
	return { minWords, maxWords: Math.max(minWords, editorialNumber(settings, 'echoPhraseMaxWords')) };
}

