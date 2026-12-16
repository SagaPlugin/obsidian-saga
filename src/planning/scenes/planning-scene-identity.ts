import { getFrontMatterInfo, parseYaml } from 'obsidian';
import type { SafeLoreEdit } from '../../lore/lore-preparation';
import { assertOnlyPropertyChanged } from '../../shared/frontmatter-property';

export const SAGA_SCENE_ID_PROPERTY = 'saga-scene-id';
const ID_PATTERN = /^scene-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;

export type SceneIdInspection = { kind: 'missing' | 'valid' | 'malformed'; id?: string; message?: string };

export function validSceneId(value: unknown): value is string {
	return typeof value === 'string' && ID_PATTERN.test(value);
}

export function newSceneId(): string { return `scene-${crypto.randomUUID()}`; }

/** The scalar is deliberately strict: ambiguous YAML is never silently rewritten. */
export function inspectSceneId(content: string): SceneIdInspection {
	const info = getFrontMatterInfo(content);
	if (!info.exists) return /^(?:\uFEFF)?---(?:\r\n|\n)/u.test(content)
		? { kind: 'malformed', message: 'Frontmatter has no closing delimiter.' } : { kind: 'missing' };
	let parsed: unknown;
	try { parsed = parseYaml(info.frontmatter) ?? {}; }
	catch { return { kind: 'malformed', message: 'Frontmatter cannot be parsed.' }; }
	if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed))
		return { kind: 'malformed', message: 'Frontmatter must be a mapping.' };
	const keys = Object.keys(parsed).filter(key => key.toLocaleLowerCase() === SAGA_SCENE_ID_PROPERTY);
	const lines = info.frontmatter.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
	const literalKeys = lines.filter(line => /^saga-scene-id\s*:/iu.test(line));
	const candidateKeys = lines.filter(line => /^(?:saga-scene-id|['"]saga-scene-id['"])\s*:/iu.test(line));
	if (keys.length > 1 || candidateKeys.length > 1 || (keys.length && literalKeys.length !== 1))
		return { kind: 'malformed', message: 'Scene ID uses duplicate or unsupported YAML keys.' };
	if (!keys.length) return { kind: 'missing' };
	const id = (parsed as Record<string, unknown>)[keys[0]!];
	return validSceneId(id) ? { kind: 'valid', id }
		: { kind: 'malformed', message: 'Scene ID must be a canonical scene UUID.' };
}

/**
 * `checked: false` skips the parse-back check of an ID added to existing frontmatter. Only recovery uses it, to
 * reproduce exactly what a journal written before that check holds.
 */
export function buildSceneIdEdit(content: string, id: string, replaceValid = false, checked = true): SafeLoreEdit | null {
	if (!validSceneId(id)) throw new Error('Invalid scene ID.');
	const current = inspectSceneId(content);
	if (current.kind === 'malformed') throw new Error(current.message);
	if (current.kind === 'valid' && current.id === id) return null;
	if (current.kind === 'valid' && !replaceValid) throw new Error('The scene already has a different ID.');
	const info = getFrontMatterInfo(content), eol = content.includes('\r\n') ? '\r\n' : '\n';
	let from: number, to: number, text: string;
	if (!info.exists) { from = to = 0; text = `---${eol}${SAGA_SCENE_ID_PROPERTY}: ${id}${eol}---${eol}`; }
	else if (current.kind === 'missing') {
		from = to = info.to;
		text = `${content.slice(0, from).endsWith('\n') ? '' : eol}${SAGA_SCENE_ID_PROPERTY}: ${id}${eol}`;
		// A line added at the margin is invalid YAML below a flow or indented mapping.
		if (checked) assertOnlyPropertyChanged(content, content.slice(0, from) + text + content.slice(to), text,
			key => key.toLocaleLowerCase() === SAGA_SCENE_ID_PROPERTY, SAGA_SCENE_ID_PROPERTY);
	} else {
		const lines = info.frontmatter.match(/[^\n]*\n|[^\n]+$/gu) ?? [];
		let offset = 0;
		for (const line of lines) {
			if (/^saga-scene-id\s*:/iu.test(line)) {
				const position = line.indexOf(current.id!);
				if (position < 0) throw new Error('This scene ID uses unsupported YAML syntax; edit it in Properties first.');
				from = info.from + offset + position; to = from + current.id!.length; text = id;
				const edit = { from, to, text };
				return { edit, content: content.slice(0, from) + text + content.slice(to) };
			}
			offset += line.length;
		}
		throw new Error('Scene ID location changed.');
	}
	const edit = { from, to, text };
	return { edit, content: content.slice(0, from) + text + content.slice(to) };
}
