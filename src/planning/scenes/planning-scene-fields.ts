import { getFrontMatterInfo, parseYaml } from 'obsidian';
import type { SafeLoreEdit } from '../../lore/lore-preparation';
import { validLoreTypeProperty } from '../../lore/types/lore-type-properties';
import { assertOnlyPropertyChanged, frontmatterPropertyEnd } from '../../shared/frontmatter-property';

export const SCENE_FIELDS = {
	summary: 'saga-summary', type: 'saga-scene-type',
	goal: 'saga-scene-goal', conflict: 'saga-scene-conflict', outcome: 'saga-scene-outcome',
	pov: 'saga-pov', characters: 'saga-characters', locations: 'saga-locations', lore: 'saga-lore',
	plotlines: 'saga-scene-plotlines', threads: 'saga-scene-threads', tension: 'saga-scene-tension',
	wordGoal: 'saga-scene-word-goal',
} as const;
export type SceneField = keyof typeof SCENE_FIELDS;
/**
 * One Lore type's explicit planning assignments, stored under that type's stable property
 * (`lore-type-properties.ts`). Always a list of wikilinks; Character/Location resolve to the same
 * `saga-characters`/`saga-locations` lists as their named fields. `saga-lore` (the `lore` field) holds
 * only explicit assignments of unclassified lore, so it is never a type's property.
 */
export interface SceneLoreField { readonly loreProperty: string }
export type SceneFieldRef = SceneField | SceneLoreField;
const LIST_FIELDS = new Set<SceneField>(['characters', 'locations', 'lore', 'plotlines', 'threads']);
const LORE_LIST_PROPERTIES = new Set<string>([SCENE_FIELDS.characters, SCENE_FIELDS.locations]);
const OTHER_SCENE_PROPERTIES = new Set<string>(Object.values(SCENE_FIELDS).filter(key => !LORE_LIST_PROPERTIES.has(key)));

function sceneFieldKey(field: SceneFieldRef): string {
	if (typeof field === 'string') return SCENE_FIELDS[field];
	if (!validLoreTypeProperty(field.loreProperty) || OTHER_SCENE_PROPERTIES.has(field.loreProperty))
		throw new Error(`${String(field.loreProperty)} is not a lore assignment property.`);
	return field.loreProperty;
}
function isListField(field: SceneFieldRef): boolean { return typeof field !== 'string' || LIST_FIELDS.has(field); }
function isNumberField(field: SceneFieldRef): boolean { return typeof field === 'string' && NUMBER_FIELDS.has(field); }
function listValue(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string') : [];
}
/** Scalar fields holding a number, each with its validator; `null` removes the property (missing = unset). */
const NUMBER_FIELDS = new Map<SceneField, (value: unknown) => number | null>([['tension', value => sceneTension(value)], ['wordGoal', value => sceneWordGoal(value)]]);
export type SceneFieldValue = string | readonly string[] | number | null;

export const SCENE_TENSION_MIN = 1;
export const SCENE_TENSION_MAX = 10;
/** Scene Tension is an integer 1–10; anything else (missing, empty, out of range, text) is unset. */
export function sceneTension(value: unknown): number | null {
	const number = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+\s*$/u.test(value) ? Number(value) : NaN;
	return Number.isInteger(number) && number >= SCENE_TENSION_MIN && number <= SCENE_TENSION_MAX ? number : null;
}

export const SCENE_WORD_GOAL_MAX = 1_000_000;
/**
 * A scene's word-count goal (Scene overview, Narrative tab): a positive whole number up to
 * `SCENE_WORD_GOAL_MAX`; anything else (missing, empty, zero, text) is no goal.
 */
export function sceneWordGoal(value: unknown): number | null {
	const number = typeof value === 'number' ? value : typeof value === 'string' && /^\s*\d+\s*$/u.test(value) ? Number(value) : NaN;
	return Number.isInteger(number) && number >= 1 && number <= SCENE_WORD_GOAL_MAX ? number : null;
}

/** Frontmatter of a note Saga edits property by property; `noun` names the note kind in refusals. */
export function parseEditableFrontmatter(content: string, noun = 'Scene'): { info: ReturnType<typeof getFrontMatterInfo>; values: Record<string, unknown> } {
	const info = getFrontMatterInfo(content);
	if (!info.exists && /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)) throw new Error(`${noun} frontmatter is incomplete.`);
	if (!info.exists) return { info, values: {} };
	let value: unknown;
	try { value = parseYaml(info.frontmatter) ?? {}; }
	catch { throw new Error(`${noun} frontmatter cannot be parsed.`); }
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${noun} frontmatter must be a mapping.`);
	return { info, values: value as Record<string, unknown> };
}
const parsed = (content: string) => parseEditableFrontmatter(content);

export type SceneFields = Record<Exclude<SceneField, 'tension' | 'wordGoal'>, string | string[]> & {
	/** Valid Tension, else null; `tensionRaw` keeps a present but invalid value visible. */
	tension: number | null;
	tensionRaw: unknown;
	/** Valid word-count goal, else null. */
	wordGoal: number | null;
	/** Per-Lore-type assignment lists, keyed by the requested stable properties. */
	loreAssignments: Record<string, string[]>;
};

export function readSceneFields(content: string, loreProperties: readonly string[] = []): SceneFields {
	const { values } = parsed(content);
	const result = {} as Record<SceneField, string | string[]>;
	for (const [field, key] of Object.entries(SCENE_FIELDS) as [SceneField, string][]) {
		if (NUMBER_FIELDS.has(field)) continue;
		const value = values[key];
		result[field] = LIST_FIELDS.has(field) ? listValue(value) : typeof value === 'string' ? value : '';
	}
	const loreAssignments: Record<string, string[]> = {};
	for (const property of loreProperties) loreAssignments[property] = listValue(values[sceneFieldKey({ loreProperty: property })]);
	const tension = values[SCENE_FIELDS.tension];
	return { ...result, tension: sceneTension(tension), tensionRaw: tension ?? null, wordGoal: sceneWordGoal(values[SCENE_FIELDS.wordGoal]), loreAssignments };
}

/**
 * Strict list read for fields Saga edits by transformation: a value that is present but not a list of
 * strings is refused, so an edit never silently drops what the user wrote there.
 */
export function readSceneList(content: string, field: SceneFieldRef): string[] {
	const key = sceneFieldKey(field);
	if (!isListField(field)) throw new Error(`${key} is not a list property.`);
	const value = parsed(content).values[key];
	if (value === undefined || value === null) return [];
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string'))
		throw new Error(`${key} is not a list of links; edit it in Properties first.`);
	return value as string[];
}

/**
 * Strict POV read for edits that depend on the current value (Scene overview's Fill missing): absent/null is
 * empty; a present value that is not a single string is refused rather than treated as empty.
 */
export function readScenePov(content: string): string {
	const value = parsed(content).values[SCENE_FIELDS.pov];
	if (value === undefined || value === null) return '';
	if (typeof value !== 'string') throw new Error(`${SCENE_FIELDS.pov} is not a single link; edit it in Properties first.`);
	return value;
}

/** Replace exactly one canonical top-level property; preserve other YAML and all prose. */
export function buildSceneFieldEdit(content: string, field: SceneFieldRef, value: SceneFieldValue): SafeLoreEdit | null {
	const key = sceneFieldKey(field);
	if (isNumberField(field) ? value !== null && NUMBER_FIELDS.get(field as SceneField)?.(value) !== value
		: value === null || typeof value === 'number' || isListField(field) !== Array.isArray(value)) throw new Error(`Invalid value for ${key}.`);
	return buildFrontmatterPropertyEdit(content, key, value === null ? null : [`${key}: ${JSON.stringify(value)}`]);
}

/**
 * Replace exactly one top-level property with `lines` (its complete YAML: `key: value`, plus any indented
 * continuation lines), or remove it for `null`; preserve other YAML and all prose. A key present under another
 * capitalization, repeated, or in YAML this line-based edit can't delimit is refused, never normalized: the
 * result must parse as the note with only this property changed (`shared/frontmatter-property.ts`).
 */
export function buildFrontmatterPropertyEdit(content: string, key: string, property: readonly string[] | null, noun = 'Scene', after?: string): SafeLoreEdit | null {
	const { info, values } = parseEditableFrontmatter(content, noun);
	const existingKeys = Object.keys(values).filter(item => item.toLocaleLowerCase() === key.toLocaleLowerCase());
	if (existingKeys.length > 1 || (existingKeys.length && existingKeys[0] !== key))
		throw new Error(`${key} uses an unsupported property key.`);
	const eol = content.includes('\r\n') ? '\r\n' : '\n';
	const line = property ? `${property.join(eol)}${eol}` : '';
	const value = property;
	const pattern = key.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&');
	if (!info.exists) {
		if (value === null) return null;
		const edit = { from: 0, to: 0, text: `---${eol}${line}---${eol}` };
		return { edit, content: edit.text + content };
	}
	const raw = content.slice(info.from, info.to), lines = raw.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
	let offset = 0, start = -1, end = -1, count = 0;
	for (let index = 0; index < lines.length; index++) {
		if (new RegExp(`^${pattern}\\s*:`, 'iu').test(lines[index] ?? '')) {
			count++; start = offset; end = frontmatterPropertyEnd(raw, offset, key);
		}
		offset += lines[index]?.length ?? 0;
	}
	if (count > 1 || (existingKeys.length && count !== 1)) throw new Error(`${key} has duplicate or unsupported YAML; edit it in Properties first.`);
	if (value === null && !count) return null;
	// A missing key is added at the end of the frontmatter, or right after `after` when that property is there exactly once.
	let insertAt = info.to;
	if (!count && after) {
		const afterPattern = new RegExp(`^${after.replace(/[.*+?^${}()|[\]\\]/gu, '\\$&')}\\s*:`, 'iu');
		const found: number[] = [];
		for (let index = 0, at = 0; index < lines.length; at += lines[index]!.length, index++) if (afterPattern.test(lines[index]!)) found.push(at);
		if (found.length === 1) insertAt = info.from + frontmatterPropertyEnd(raw, found[0]!, after);
	}
	const from = count ? info.from + start : insertAt;
	const to = count ? info.from + end : insertAt;
	// Unsetting removes the property's whole line(s); the frontmatter block itself stays.
	const text = value === null ? '' : count ? line : `${from > info.from && content[from - 1] !== '\n' ? eol : ''}${line}`;
	const updated = content.slice(0, from) + text + content.slice(to);
	assertOnlyPropertyChanged(content, updated, line, item => item === key, key);
	return updated === content ? null : { edit: { from, to, text }, content: updated };
}
