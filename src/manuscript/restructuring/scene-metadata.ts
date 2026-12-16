import { isDeepStrictEqual } from 'node:util';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { measureText } from '../manuscript-metrics';
import { buildFrontmatterPropertyEdit, buildSceneFieldEdit, parseEditableFrontmatter, readSceneList, SCENE_FIELDS,
	SCENE_WORD_GOAL_MAX, sceneTension, sceneWordGoal, type SceneFieldRef, type SceneFieldValue } from '../../planning/scenes/planning-scene-fields';
import { buildSceneIdEdit, SAGA_SCENE_ID_PROPERTY } from '../../planning/scenes/planning-scene-identity';
import { manuscriptTitle, type ManuscriptImpacts } from './impact';

const words = (body: string) => measureText(body, { bodyOnly: true }).words;
const narrative = new Set(['summary', 'goal', 'conflict', 'outcome']);
const lists = new Set(['characters', 'locations', 'lore', 'plotlines', 'threads']);
const fieldEntries = Object.entries(SCENE_FIELDS) as [keyof typeof SCENE_FIELDS, string][];
const known = new Set<string>([...Object.values(SCENE_FIELDS), SAGA_SCENE_ID_PROPERTY]);

export function splitExplicitGoal(goal: number | null, leftWords: number, rightWords: number, subject: string, review: ManuscriptImpacts): [number | null, number | null] {
	if (goal === null) return [null, null];
	if (goal === 1) {
		const choice = review.choose({ key: 'goal/' + subject, group: 'Word goals', subject: manuscriptTitle(subject),
			consequence: 'A one-word goal can only belong to one result.',
			options: [{ value: 'original', label: 'Keep on original' }, { value: 'new', label: 'Move to continuation' }, { value: 'clear', label: 'Clear goal' }] });
		return [choice === 'original' ? 1 : null, choice === 'new' ? 1 : null];
	}
	const total = leftWords + rightWords;
	const left = Math.max(1, Math.min(goal - 1, Math.round(goal * (total ? leftWords / total : 0.5))));
	return [left, goal - left];
}

export function mergeExplicitGoals(goals: readonly (number | null)[], max: number, subject: string, review: ManuscriptImpacts) {
	const explicit = goals.filter((g): g is number => g !== null);
	if (!explicit.length) return null;
	const sum = explicit.reduce((a, b) => a + b, 0);
	if (sum <= max) return sum;
	const choice = review.choose({ key: 'goal/' + subject, group: 'Word goals', subject: manuscriptTitle(subject), consequence: 'The combined goal of ' + sum + ' exceeds the limit of ' + max + '.',
		options: [...new Set(explicit)].map(g => ({ value: String(g), label: 'Keep ' + g })).concat({ value: '', label: 'Clear goal' }) });
	return choice ? Number(choice) : null;
}

function readGoal(value: unknown): number | null {
	if (value === undefined) return null;
	const goal = sceneWordGoal(value);
	if (goal === null) throw new Error('Correct the invalid explicit scene word goal before restructuring.');
	return goal;
}

interface SceneSource { path: string; content: string; id: string }
type ResolveAssignment = (property: string, value: string, sourcePath: string, destination: string) => { identity: string; value: string };
const write = (raw: string, field: SceneFieldRef, value: SceneFieldValue) => buildSceneFieldEdit(raw, field, value)?.content ?? raw;
const withId = (raw: string, id: string) => buildSceneIdEdit(raw, id)?.content ?? raw;
const assignments = (custom: readonly string[]): [SceneFieldRef, string][] => [
	...fieldEntries.filter(([name]) => lists.has(name)), ...[...new Set(custom)].filter(key => !known.has(key)).map(key => [{ loreProperty: key }, key] as [SceneFieldRef, string])];

export function splitSceneMetadata(source: SceneSource, continuation: { id: string; path: string }, prefix: string, suffix: string,
	custom: readonly string[], resolve: ResolveAssignment, review: ManuscriptImpacts) {
	const { values } = parseEditableFrontmatter(source.content);
	const parts = splitFrontmatter(source.content);
	if (parts.body !== prefix + suffix || source.id === continuation.id) throw new Error('The split source or scene identity changed.');
	let original = splitFrontmatter(withId(source.content, source.id)).frontmatter + prefix;
	// Generate the header independently. A suffix beginning with a thematic break is still manuscript prose.
	let header = withId('', continuation.id);
	if (source.content.includes('\r\n')) header = header.replace(/\n/gu, '\r\n');
	for (const [field, key] of assignments(custom)) {
		if (!(key in values)) continue;
		if (values[key] === null) {
			header = buildFrontmatterPropertyEdit(header, key, [key + ':'])!.content;
			continue;
		}
		header = write(header, field, readSceneList(source.content, field).map(value => resolve(key, value, source.path, continuation.path).value));
	}
	for (const field of ['pov', 'type', 'tension'] as const) {
		const key = SCENE_FIELDS[field], value = values[key];
		if (value === undefined) continue;
		if (value === null) { header = buildFrontmatterPropertyEdit(header, key, [key + ':'])!.content; continue; }
		if (field === 'tension') {
			const n = sceneTension(value);
			if (n === null) throw new Error('Correct the invalid tension in ' + source.path);
			header = write(header, field, n);
		} else {
			if (typeof value !== 'string') throw new Error('Invalid ' + key + ' in ' + source.path);
			header = write(header, field, field === 'pov' && value ? resolve(key, value, source.path, continuation.path).value : value);
		}
	}
	const goal = readGoal(values[SCENE_FIELDS.wordGoal]);
	if (goal !== null) {
		const [first, second] = splitExplicitGoal(goal, words(prefix), words(suffix), source.path, review);
		if (first !== goal) original = write(original, 'wordGoal', first);
		if (second !== null) header = write(header, 'wordGoal', second);
	}
	return { original, continuation: header + suffix };
}

export function mergeSceneMetadata(scenes: readonly SceneSource[], destination: SceneSource, joined: string, finalPath: string,
	custom: readonly string[], resolve: ResolveAssignment, review: ManuscriptImpacts) {
	const rows = scenes.map(source => ({ ...source, ...parseEditableFrontmatter(source.content) }));
	const survivor = rows.find(row => row.path === destination.path);
	if (!survivor || survivor.id !== destination.id) throw new Error('The merge destination changed.');
	let content = splitFrontmatter(withId(destination.content, destination.id)).frontmatter + joined;
	const set = (field: SceneFieldRef, key: string, value: SceneFieldValue) => {
		if (!isDeepStrictEqual(survivor.values[key], value)) content = write(content, field, value);
	};
	for (const [field, key] of assignments(custom)) {
		const union = new Map<string, string>();
		const active = rows.filter(row => row.values[key] != null);
		for (const row of active) for (const item of readSceneList(row.content, field)) {
			const resolved = resolve(key, item, row.path, finalPath);
			if (!union.has(resolved.identity)) union.set(resolved.identity, resolved.value);
		}
		if (active.length) set(field, key, [...union.values()]);
	}
	for (const [field, key] of fieldEntries) {
		if (lists.has(field) || field === 'wordGoal') continue;
		const distinct = new Map<string, string | number>();
		for (const row of rows) {
			const v = row.values[key];
			if (v === undefined || v === null || v === '') continue;
			if (field === 'tension') {
				const n = sceneTension(v);
				if (n === null) throw new Error('Invalid tension in ' + row.path);
				distinct.set(String(n), n);
			} else if (typeof v === 'string') {
				const item = field === 'pov' ? resolve(key, v, row.path, finalPath) : { identity: v, value: v };
				if (!distinct.has(item.identity)) distinct.set(item.identity, item.value);
			} else throw new Error('Invalid ' + key + ' in ' + row.path);
		}
		const values = [...distinct.values()];
		if (!values.length) continue;
		if (narrative.has(field)) set(field, key, values.join('\n\n'));
		else if (values.length === 1) set(field, key, values[0]!);
		else {
			const options = [...distinct].map(([value, label]) => ({ value, label: String(label) }));
			const selected = review.choose({ group: 'Scene properties', subject: key, key: 'field/' + key,
				consequence: 'Choose the value for “' + manuscriptTitle(finalPath) + '”.', options: [...options, { value: '', label: 'Unset' }] });
			set(field, key, distinct.get(selected) ?? (field === 'tension' ? null : ''));
		}
	}
	const goals = rows.map(row => readGoal(row.values[SCENE_FIELDS.wordGoal]));
	const goal = mergeExplicitGoals(goals, SCENE_WORD_GOAL_MAX, finalPath, review);
	if (goals.some(value => value !== null)) set('wordGoal', SCENE_FIELDS.wordGoal, goal);
	const keys = new Set(rows.flatMap(row => Object.keys(row.values)));
	for (const key of keys) {
		if (known.has(key) || custom.includes(key)) continue;
		const present = rows.filter(row => Object.prototype.hasOwnProperty.call(row.values, key));
		if (present.every(row => isDeepStrictEqual(row.values[key], survivor.values[key]))) continue;
		if (!/^[\w-]+$/u.test(key) || /(?:^|[-_])id(?:$|[-_])|^saga-/iu.test(key)) throw new Error('Resolve the identity-bearing or unsupported property ' + key + ' before merging.');
		const options = new Map(present.map(row => [JSON.stringify(row.values[key]), row.values[key]]));
		const scalar = [...options.values()].every(value => value === null || ['string', 'number', 'boolean'].includes(typeof value));
		if (!scalar) throw new Error('Resolve the structured property ' + key + ' before merging.');
		const selected = review.choose({ key: 'custom/' + key, group: 'Custom properties', subject: key,
			consequence: 'Choose the value to keep on “' + manuscriptTitle(finalPath) + '”.', options: [...options.keys()].map(value => ({ value, label: value })).concat({ value: '', label: 'Unset' }) });
		if (selected !== JSON.stringify(survivor.values[key])) content = buildFrontmatterPropertyEdit(content, key, selected ? [key + ': ' + selected] : null)?.content ?? content;
	}
	return { content, partialGoals: goals.includes(null) && goals.some(value => value !== null) };
}
