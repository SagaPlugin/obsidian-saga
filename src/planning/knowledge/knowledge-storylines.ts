import { getFrontMatterInfo, parseYaml } from 'obsidian';
import { isMap, isScalar, isSeq, parseDocument } from 'yaml';
import { assertOnlyPropertyChanged } from '../../shared/frontmatter-property';
import type { MemberStorylineNotes, SeriesStorylineEntry } from '../storylines/planning-series-storylines';
import { isKnowledgeId, requireKnowledge, type KnowledgeItem } from './knowledge-model';

export const KNOWLEDGE_FIELD = 'saga-knowledge';
export interface StorylineKnowledge { knowledge?: { raw: unknown; ids: string[]; issues: string[] } }
export function readStorylineKnowledge(values: Readonly<Record<string, unknown>>): StorylineKnowledge {
	const keys = Object.keys(values).filter(key => key.toLowerCase() === KNOWLEDGE_FIELD);
	if (!keys.length) return {};
	const raw = values[keys[0]!], ids = new Set<string>(), issues: string[] = [];
	if (keys.length !== 1 || keys[0] !== KNOWLEDGE_FIELD || !Array.isArray(raw)) issues.push('Expected one saga-knowledge list.');
	else for (const token of raw) {
		if (!isKnowledgeId(token)) issues.push('Invalid Knowledge reference.');
		else if (ids.has(token)) issues.push('Duplicate Knowledge reference: ' + token);
		else ids.add(token);
	}
	return { knowledge: { raw, ids: [...ids], issues } };
}
export function storylineKnowledgeAssociations(notes: ReadonlyMap<string, MemberStorylineNotes>, entries: readonly SeriesStorylineEntry[], items: readonly KnowledgeItem[]) {
	const known = new Set(items.map(item => item.id)), reverse = new Map<string, { projectId: string; id: string; path: string }[]>();
	const issues: string[] = [], chains = new Map<string, Set<string>>();
	for (const [projectId, member] of notes) {
		issues.push(...member.noteIssues ?? []);
		if (member.status !== 'ready') issues.push(projectId + ': storyline folder ' + member.status);
		for (const record of [...member.plotlines, ...member.threads]) {
			for (const issue of record.knowledge?.issues ?? []) issues.push(record.path + ': ' + issue);
			for (const id of record.knowledge?.ids ?? []) {
				if (!known.has(id)) { issues.push(record.path + ': unresolved ' + id); continue; }
				const list = reverse.get(id) ?? []; list.push({ projectId, id: record.id, path: record.path }); reverse.set(id, list);
			}
		}
	}
	for (const entry of entries) {
		const ids = new Set<string>();
		for (const segment of entry.segments) if (!entry.chain?.conflictProjectIds.includes(segment.projectId))
			for (const id of segment.record.knowledge?.ids ?? []) if (known.has(id)) ids.add(id);
		chains.set(entry.key, ids);
	}
	return { reverse, chains, issues };
}
/** A single explicit attachment or detachment. Preserve unrelated keys and prose byte-for-byte. */
export function editStorylineKnowledge(source: string, expected: unknown, id: string, attach: boolean) {
	requireKnowledge(isKnowledgeId(id), 'Invalid Knowledge item ID.');
	const info = getFrontMatterInfo(source);
	requireKnowledge(info.exists, 'Storyline frontmatter is missing.');
	const raw = source.slice(info.from, info.to), doc = parseDocument(raw, { uniqueKeys: true });
	requireKnowledge(!doc.errors.length && isMap(doc.contents) && !doc.contents.flow, 'Repair unsupported storyline YAML before editing Knowledge.');
	const values = parseYaml(raw) as Record<string, unknown>, association = readStorylineKnowledge(values).knowledge;
	requireKnowledge(JSON.stringify(association?.raw) === JSON.stringify(expected), 'Storyline Knowledge assignments changed since review.');
	const matches = doc.contents.items.filter(p => isScalar(p.key) && typeof p.key.value === 'string' && p.key.value.toLowerCase() === KNOWLEDGE_FIELD);
	requireKnowledge(!matches.length || matches.length === 1 && isScalar(matches[0]!.key) && matches[0]!.key.value === KNOWLEDGE_FIELD,
		'Repair ambiguous or noncanonical saga-knowledge keys before editing.');
	const pair = matches[0];
	requireKnowledge(!association || pair && isScalar(pair.key) && !pair.key.tag && !pair.key.anchor && isSeq(pair.value) && !pair.value.anchor && !pair.value.tag
		&& pair.value.items.every(i => isScalar(i) && !i.anchor && !i.tag && typeof i.value === 'string'), 'Repair unsupported saga-knowledge YAML before editing.');
	const tokens = (association?.raw ?? []) as string[];
	if (tokens.includes(id) === attach) return { content: source, values };
	const next = attach ? [...tokens, id] : tokens.filter(token => token !== id);
	const replacement = KNOWLEDGE_FIELD + ': ' + JSON.stringify(next), eol = source.includes('\r\n') ? '\r\n' : '\n';
	let content: string;
	if (pair && isScalar(pair.key) && pair.key.range && isSeq(pair.value) && pair.value.range) {
		const start = pair.key.range[0], end = pair.value.range[1];
		requireKnowledge(start === 0 || raw[start - 1] === '\n', 'Repair indented saga-knowledge keys before editing.');
		requireKnowledge(!raw.slice(start, end).includes('#'), 'Preserve the comments on this list by editing its note.');
		content = source.slice(0, info.from + start) + replacement + (raw.slice(start, end).endsWith('\n') ? eol : '') + source.slice(info.from + end);
	} else content = source.slice(0, info.to) + replacement + eol + source.slice(info.to);
	assertOnlyPropertyChanged(source, content, replacement, key => key === KNOWLEDGE_FIELD, KNOWLEDGE_FIELD);
	return { content, values: { ...values, [KNOWLEDGE_FIELD]: next } };
}
