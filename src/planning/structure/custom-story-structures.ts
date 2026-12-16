import type { SagaProject } from '../../core/projects';
import { builtInStoryCatalogue, type BeatDefinition, type CustomStructureId, type StoryStructureDefinition } from './planning-plot-structures';

export interface CustomStructure {
	id: CustomStructureId;
	revision: number;
	name: string;
	description: string;
	/** Drawn clockwise around a wheel; absent means linear. */
	layout?: 'circle';
	/** Optional hub labels for a circular structure's upper and lower halves; at least one is nonblank. */
	halves?: [string, string];
	beats: BeatDefinition[];
}

const uuid = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const structureId = new RegExp('^custom-' + uuid + '$', 'u');
const beatId = new RegExp('^beat-' + uuid + '$', 'u');
export const isCustomId = (id: unknown): id is CustomStructureId => typeof id === 'string' && structureId.test(id);
export const isCustomBeatId = (id: unknown): id is string => typeof id === 'string' && beatId.test(id);
export const newBeatId = () => 'beat-' + crypto.randomUUID();

function fields(value: unknown, allowed: string, where: string): Record<string, unknown> {
	if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`Expected an object for ${where}.`);
	const keys = allowed.split(' ');
	const extra = Object.keys(value).find(key => !keys.includes(key));
	if (extra !== undefined) throw new Error(`Unexpected field "${extra}" in ${where}.`);
	return value as Record<string, unknown>;
}
function string(value: unknown, field: string, required = false): string {
	if (value === undefined && !required) return '';
	if (typeof value !== 'string' || (required && !value.trim())) throw new Error(`Enter valid text for ${field}.`);
	return value;
}
function name(value: unknown, field: string) {
	const result = string(value, field, true).trim();
	if (/[\r\n]/u.test(result)) throw new Error(`Use a single line for ${field}.`);
	return result;
}
function line(value: unknown, field: string) {
	const result = string(value, field).trim();
	if (/[\r\n]/u.test(result)) throw new Error(`Use a single line for ${field}.`);
	return result;
}
function questions(value: unknown, field: string) {
	if (value === undefined) return [];
	if (!Array.isArray(value)) throw new Error(`Expected a list for ${field}.`);
	return value.map(q => string(q, field, true));
}
function readBeat(value: unknown, index: number): BeatDefinition {
	const where = `beat ${index + 1}`;
	const b = fields(value, 'subtype label kind purpose development review section placement placementNote related', where);
	if (!isCustomBeatId(b.subtype)) throw new Error(`Invalid generated ID for ${where}.`);
	const kind = b.kind === undefined ? 'Moment' : b.kind;
	if (kind !== 'Moment' && kind !== 'Phase') throw new Error(`Choose Moment or Phase for ${where}.`);
	let placement: BeatDefinition['placement'];
	if (b.placement !== undefined) {
		const { start, end, source } = fields(b.placement, 'start end source', where + ' placement');
		if (typeof start !== 'number' || typeof end !== 'number' || !Number.isFinite(start) || !Number.isFinite(end)
			|| start < 0 || end > 100 || start > end) throw new Error(`Placement for ${where} needs an ordered range from 0 to 100.`);
		if (source !== undefined && source !== 'Author' && source !== 'Framework' && source !== 'Saga') throw new Error(`Unknown placement source for ${where}.`);
		placement = { start, end };
	}
	const section = string(b.section, where + ' section'), placementNote = string(b.placementNote, where + ' placement note');
	if (b.related !== undefined && !Array.isArray(b.related)) throw new Error(`Expected a list of related beats for ${where}.`);
	const related = (b.related ?? []).map((ref: unknown) => {
		const r = fields(ref, 'subtype reason', where + ' related beat');
		if (!isCustomBeatId(r.subtype)) throw new Error(`Invalid related beat ID for ${where}.`);
		return { subtype: r.subtype, reason: string(r.reason, where + ' comparison') };
	});
	return { subtype: b.subtype, label: name(b.label, where + ' name'), kind, purpose: string(b.purpose, where + ' purpose'),
		development: questions(b.development, where + ' development questions'), review: questions(b.review, where + ' review questions'),
		...(section && { section }), ...(placement && { placement }), ...(placementNote && { placementNote }), ...(related.length && { related }) };
}

export function validateCustomStructure(value: unknown): CustomStructure {
	const s = fields(value, 'id revision name description layout halves beats', 'structure');
	if (!isCustomId(s.id)) throw new Error('Invalid custom structure ID.');
	if (typeof s.revision !== 'number' || !Number.isSafeInteger(s.revision) || s.revision < 1) throw new Error('Invalid structure revision.');
	if (s.layout !== undefined && s.layout !== 'linear' && s.layout !== 'circle') throw new Error('Choose a linear or circular layout.');
	const circle = s.layout === 'circle';
	let halves: [string, string] | undefined;
	if (s.halves !== undefined) {
		if (!circle) throw new Error('Wheel half labels need a circular layout.');
		if (!Array.isArray(s.halves) || s.halves.length !== 2) throw new Error('Expected an upper and a lower wheel half label.');
		const labels: [string, string] = [line(s.halves[0], 'the upper half label'), line(s.halves[1], 'the lower half label')];
		if (labels.some(Boolean)) halves = labels;
	}
	if (!Array.isArray(s.beats) || !s.beats.length) throw new Error('Add at least one named beat.');
	const beats = s.beats.map(readBeat);
	const ids = new Set(beats.map(b => b.subtype));
	if (ids.size !== beats.length) throw new Error('Each beat must have a unique ID.');
	for (const b of beats) {
		const seen = new Set([b.subtype]);
		for (const ref of b.related ?? []) {
			if (!ids.has(ref.subtype) || seen.has(ref.subtype)) throw new Error(`Check missing, repeated or self-related beats in "${b.label}".`);
			seen.add(ref.subtype);
		}
	}
	return { id: s.id, revision: s.revision, name: name(s.name, 'structure name'), description: string(s.description, 'description'),
		...(circle && { layout: 'circle' as const }), ...(halves && { halves }), beats };
}

/** Card-local display data survives removal of a beat or its reusable definition. */
export function storedCustomBeat(marker: { plotPointStructure?: string; plotPointSubtype?: string;
	plotPointName?: string; plotPointStructureName?: string; plotPointIndex?: number; plotPointCount?: number }) {
	const { plotPointStructure: structure, plotPointSubtype: subtype, plotPointName: label,
		plotPointStructureName: structureName, plotPointIndex: index, plotPointCount: count } = marker;
	if (!isCustomId(structure) || !isCustomBeatId(subtype) || !label?.trim() || !structureName?.trim()
		|| index === undefined || count === undefined || !Number.isSafeInteger(index) || !Number.isSafeInteger(count)
		|| index < 0 || index >= count) return undefined;
	return { structure, subtype, label, structureName, index, count, kind: 'Moment', purpose: '', development: [], review: [], storedOnly: true } as const;
}
export function customCardFields(beat: import('./planning-plot-structures').PlotPointBeat) {
	return isCustomId(beat.structure) ? { plotPointName: beat.label, plotPointStructureName: beat.structureName,
		plotPointIndex: beat.index, plotPointCount: beat.count } : {};
}

export function readLibrary(value: unknown): CustomStructure[] {
	if (!Array.isArray(value)) return [];
	const valid: CustomStructure[] = [];
	const ids = new Set<string>(), duplicates = new Set<string>();
	for (const entry of value) {
		try {
			const s = validateCustomStructure(entry);
			if (ids.has(s.id)) duplicates.add(s.id);
			ids.add(s.id); valid.push(s);
		} catch { /* Invalid entries cannot supply a project definition. */ }
	}
	return valid.filter(s => !duplicates.has(s.id));
}

export interface StructureDeletion {
	projectId: string;
	id: CustomStructureId;
	active: boolean;
	saved?: CustomStructure;
	adopted?: CustomStructure;
}

/** Remove only the reviewed definition and the invoking book's adoption in one settings write. */
export function deleteProjectStructure(projects: SagaProject[], library: readonly CustomStructure[], preview: StructureDeletion) {
	const { projectId, id, active, saved, adopted } = preview;
	const project = projects.find(p => p.id === projectId);
	const current = project?.adoptedStoryStructures?.find(s => s.id === id);
	if (!project || !isCustomId(id) || (!saved && !adopted) || saved && saved.id !== id || adopted && adopted.id !== id
		|| library.find(s => s.id === id) !== saved || JSON.stringify(current) !== JSON.stringify(adopted)
		|| (project.storyStructure === id) !== active) throw new Error('This structure changed. Reopen the library and review the deletion again.');
	const updated = { ...project };
	if (active) delete updated.storyStructure;
	if (adopted) {
		const retained = project.adoptedStoryStructures!.filter(s => s.id !== id);
		if (retained.length) updated.adoptedStoryStructures = retained;
		else delete updated.adoptedStoryStructures;
	}
	return { projects: projects.map(p => p === project ? updated : p), storyStructureLibrary: library.filter(s => s.id !== id) };
}

const catalogues = new WeakMap<CustomStructure, StoryStructureDefinition>();
export function customCatalogue(s: CustomStructure): StoryStructureDefinition {
	let definition = catalogues.get(s);
	if (!definition) {
		definition = { id: s.id, name: s.name, description: s.description, ...(s.layout && { layout: s.layout }), ...(s.halves && { halves: s.halves }),
			points: s.beats.map((beat, index) => ({ ...beat, index, count: s.beats.length, structure: s.id, structureName: s.name })) };
		catalogues.set(s, definition);
	}
	return definition;
}
export function projectCatalogue(adopted: readonly CustomStructure[] = []) {
	return (id: string) => {
		if (!isCustomId(id)) return builtInStoryCatalogue(id);
		const own = adopted.find(s => s.id === id);
		return own && customCatalogue(own);
	};
}

export function copyStructure(source?: StoryStructureDefinition): CustomStructure {
	const ids = new Map(source?.points.map(b => [b.subtype, newBeatId()]));
	return { id: `custom-${crypto.randomUUID()}`, revision: 1, name: source ? source.name + ' copy' : '', description: source?.description ?? '',
		...(source?.layout && { layout: source.layout }), ...(source?.halves && { halves: [source.halves[0], source.halves[1]] }),
		beats: source ? source.points.map(b => ({ subtype: ids.get(b.subtype)!, label: b.label, kind: b.kind, purpose: b.purpose,
			development: [...b.development], review: [...b.review], section: b.section, placement: b.placement && { start: b.placement.start, end: b.placement.end },
			placementNote: b.placementNote, related: b.related?.map(r => ({ ...r, subtype: ids.get(r.subtype)! })) })) : [] };
}

export function exportStructure(s: CustomStructure) {
	return JSON.stringify({ format: 'saga-story-structure', version: 3, structure: validateCustomStructure(s) }, null, 2);
}
export function importStructure(json: string, library: readonly CustomStructure[]) {
	const doc = fields(JSON.parse(json) as unknown, 'format version structure', 'document');
	if (doc.format !== 'saga-story-structure' || (doc.version !== 1 && doc.version !== 2 && doc.version !== 3))
		throw new Error('Choose a Saga story structure JSON document with format version 1, 2 or 3.');
	if (doc.version !== 3 && doc.structure && typeof doc.structure === 'object' && ('layout' in doc.structure || 'halves' in doc.structure))
		throw new Error('Circular layouts need format version 3.');
	const structure = validateCustomStructure(doc.structure);
	const current = library.find(s => s.id === structure.id);
	return { structure, status: !current ? 'new' : exportStructure(current) === exportStructure(structure) ? 'identical' : 'conflict' } as const;
}

export function revisionChanges(old: CustomStructure, next: CustomStructure): string[] {
	const changes: string[] = [];
	if (old.name !== next.name) changes.push(`Rename structure from ${old.name} to ${next.name}.`);
	if (old.description !== next.description) changes.push('Change structure description.');
	if (old.layout !== next.layout) changes.push(next.layout === 'circle' ? 'Draw the beats around a wheel.' : 'Draw the beats along a line.');
	else if (JSON.stringify(old.halves) !== JSON.stringify(next.halves)) changes.push(`Change the wheel halves to ${next.halves?.map(h => h || '(none)').join(' and ') ?? 'no labels'}.`);
	const previous = new Map(old.beats.map(b => [b.subtype, b]));
	const incoming = new Set(next.beats.map(b => b.subtype));
	for (const b of old.beats) if (!incoming.has(b.subtype)) changes.push(`Remove beat: ${b.label}.`);
	const order = old.beats.filter(b => incoming.has(b.subtype)).map(b => b.subtype);
	if (next.beats.filter(b => previous.has(b.subtype)).some((b, i) => b.subtype !== order[i])) changes.push('Reorder surviving beats and their canonical colours: ' + next.beats.filter(b => previous.has(b.subtype)).map(b => b.label).join(' → ') + '.');
	for (const b of next.beats) {
		const before = previous.get(b.subtype);
		if (!before) { changes.push(`Add beat: ${b.label}.`); continue; }
		if (b.label !== before.label) changes.push(`Rename ${before.label} to ${b.label}.`);
		if (b.kind !== before.kind) changes.push(`${b.label}: change ${before.kind} to ${b.kind}. Personal placement is retained.`);
		if (b.section !== before.section) changes.push(`${b.label}: change section to ${b.section || '(none)'}.`);
		if (JSON.stringify([b.placement, b.placementNote]) !== JSON.stringify([before.placement, before.placementNote])) {
			const p = b.placement;
			const position = p && (p.start === p.end ? p.start + '%' : `${p.start}–${p.end}%`);
			changes.push(`${b.label}: suggested placement becomes ${[position, b.placementNote].filter(Boolean).join(' · ') || 'unspecified'}. Personal targets are retained.`);
		}
		if (JSON.stringify([b.purpose, b.development, b.review, b.related]) !== JSON.stringify([before.purpose, before.development, before.review, before.related])) changes.push(`${b.label}: change guidance or comparisons.`);
	}
	return changes;
}
