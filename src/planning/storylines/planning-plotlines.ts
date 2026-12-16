import {readStorylineKnowledge, type StorylineKnowledge} from '../knowledge/knowledge-storylines';
import { parseSagaBookValue } from '../../lore/lore-book-values';
import { configuredPathContains } from '../../core/projects';

/** Plotline note properties. No `saga-type`: that key belongs to lore typing. */
export const PLOTLINE_FIELDS = {
	id: 'saga-plotline-id',
	project: 'saga-project',
	type: 'saga-plotline-type',
	summary: 'saga-plotline-summary',
	status: 'saga-plotline-status',
	color: 'saga-plotline-color',
} as const;

export const PLOTLINES_FOLDER = 'Plotlines';
export const PLOTLINE_TYPE_SUGGESTIONS = ['Main plot', 'Subplot', 'Character arc', 'Romance', 'Mystery', 'Antagonist plan'] as const;

const PLOTLINE_ID = /^plotline-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
const HEX_COLOR = /^#[0-9a-f]{6}$/iu;

export function isPlotlineId(value: unknown): value is string {
	return typeof value === 'string' && PLOTLINE_ID.test(value);
}

export function createPlotlineId(): string { return `plotline-${crypto.randomUUID()}`; }

/**
 * Optional Series continuity on a Plotline or Thread note. It groups project-local entities of one kind across
 * the current Series members and never replaces their local IDs (see `planning-series-storylines.ts`).
 */
export const SERIES_STORYLINE_FIELD = 'saga-series-storyline-id';
const SERIES_STORYLINE_ID = /^storyline-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

export function isSeriesStorylineId(value: unknown): value is string {
	return typeof value === 'string' && SERIES_STORYLINE_ID.test(value);
}

export function createSeriesStorylineId(): string { return `storyline-${crypto.randomUUID()}`; }

/** The record fields a Series storyline adds: set only when present, so records without one are unchanged. */
export interface SeriesStorylineFields {
	/** A well-formed `saga-series-storyline-id`, as stored. */
	seriesStorylineId?: string;
	/** The property holds something other than a well-formed ID; preserved and surfaced, never used. */
	seriesStorylineMalformed?: true;
}

/** An absent key, YAML null and an empty string all mean "not connected". */
export function readSeriesStoryline(frontmatter: Readonly<Record<string, unknown>>): SeriesStorylineFields {
	const value = frontmatter[SERIES_STORYLINE_FIELD];
	if (value === undefined || value === null || typeof value === 'string' && !value.trim()) return {};
	return isSeriesStorylineId(value) ? { seriesStorylineId: value } : { seriesStorylineMalformed: true };
}

export function plotlineColor(value: unknown): string | null {
	return typeof value === 'string' && HEX_COLOR.test(value.trim()) ? value.trim().toLocaleLowerCase() : null;
}

/** Plotline names compare by NFKC, case-insensitive key. */
export function plotlineNameKey(name: string): string { return name.normalize('NFKC').toLocaleLowerCase(); }

const naturalOrder = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });

/**
 * List order: suggested types in suggestion order (Main plot first), then custom types alphabetically,
 * then untyped; by name within a type. Types match case-insensitively; the stored text is never changed.
 */
export function comparePlotlines(left: Pick<PlotlineRecord, 'type' | 'name' | 'path'>, right: Pick<PlotlineRecord, 'type' | 'name' | 'path'>): number {
	const rank = (type: string) => {
		const key = plotlineNameKey(type.trim());
		if (!key) return PLOTLINE_TYPE_SUGGESTIONS.length + 1;
		const suggested = PLOTLINE_TYPE_SUGGESTIONS.findIndex(value => plotlineNameKey(value) === key);
		return suggested >= 0 ? suggested : PLOTLINE_TYPE_SUGGESTIONS.length;
	};
	return rank(left.type) - rank(right.type)
		|| naturalOrder(left.type.trim(), right.type.trim())
		|| naturalOrder(left.name, right.name) || naturalOrder(left.path, right.path);
}

export { resolveProjectFolder, type ProjectFolderResolution } from '../../core/projects';

export interface PlotlineRecord extends SeriesStorylineFields, StorylineKnowledge {
	id: string;
	path: string;
	name: string;
	type: string;
	summary: string;
	status: string;
	color: string | null;
}

export type PlotlineIssueReason = 'malformed-id' | 'foreign-project' | 'duplicate-id' | 'mixed-kind';

/** Shared by Plotline and Thread notes. `id` is kept when the note has a well-formed ID. */
export interface PlotlineIssue {
	path: string;
	reason: PlotlineIssueReason;
	message: string;
	id?: string;
}
export type PlanningNoteIssue = PlotlineIssue;

/** What every project-folder planning note (Plotline, Thread) exposes to the shared index. */
export interface PlanningNoteRecord { id: string; path: string; name: string }

export type NoteFrontmatter = Readonly<Record<string, unknown>> | null | undefined;
type Frontmatter = NoteFrontmatter;
export type ClassifiedNote<R extends PlanningNoteRecord> =
	| { kind: 'none' } | { kind: 'candidate'; record: R } | { kind: 'issue'; issue: PlanningNoteIssue };
type Classified = ClassifiedNote<PlotlineRecord>;

export function noteBaseName(path: string): string { return baseName(path); }

function baseName(path: string): string {
	const file = path.split('/').pop() ?? path;
	return file.replace(/\.md$/iu, '');
}

function text(value: unknown): string { return typeof value === 'string' ? value : ''; }

/** A note without `saga-plotline-id` is not a Plotline; one with it must be well formed and owned by this project. */
export function classifyPlotlineNote(path: string, frontmatter: Frontmatter, projectId: string): Classified {
	if (!frontmatter || !(PLOTLINE_FIELDS.id in frontmatter)) return { kind: 'none' };
	const id = frontmatter[PLOTLINE_FIELDS.id];
	if (!isPlotlineId(id)) return { kind: 'issue', issue: { path, reason: 'malformed-id',
		message: `${baseName(path)} has a malformed ${PLOTLINE_FIELDS.id}.` } };
	const owner = parseSagaBookValue(frontmatter[PLOTLINE_FIELDS.project]);
	if (!owner || owner.toLocaleLowerCase() !== projectId.toLocaleLowerCase()) return { kind: 'issue', issue: { path, reason: 'foreign-project', id,
		message: `${baseName(path)} has a missing or different ${PLOTLINE_FIELDS.project}.` } };
	return { kind: 'candidate', record: {
		id, path, name: baseName(path),
		type: text(frontmatter[PLOTLINE_FIELDS.type]),
		summary: text(frontmatter[PLOTLINE_FIELDS.summary]),
		status: text(frontmatter[PLOTLINE_FIELDS.status]),
		color: plotlineColor(frontmatter[PLOTLINE_FIELDS.color]),
		...readStorylineKnowledge(frontmatter), ...readSeriesStoryline(frontmatter),
	} };
}

export interface PlotlineNoteValues {
	id: string;
	project: string;
	type?: string;
	summary?: string;
	color?: string | null;
	/** Only a continuation writes it; a note without one has no line for it. */
	seriesStorylineId?: string;
}

/** The note line for a continuation's Series storyline ID; nothing otherwise. */
export function seriesStorylineNoteLine(id: string | undefined): string[] {
	if (id === undefined) return [];
	if (!isSeriesStorylineId(id)) throw new Error('The Series storyline ID is invalid.');
	return [`${SERIES_STORYLINE_FIELD}: ${id}`];
}

/** Every property is written so the note is Base-friendly; empty values stay empty (YAML null). */
export function buildPlotlineNote(values: PlotlineNoteValues): string {
	const scalar = (value: string | null | undefined) => value?.trim() ? ` ${JSON.stringify(value.trim())}` : '';
	const color = values.color == null ? null : plotlineColor(values.color);
	if (values.color != null && !color) throw new Error('Plotline color must be a #rrggbb value.');
	if (!isPlotlineId(values.id)) throw new Error('The Plotline ID is invalid.');
	return ['---',
		`${PLOTLINE_FIELDS.id}: ${values.id}`,
		`${PLOTLINE_FIELDS.project}:${scalar(values.project)}`,
		`${PLOTLINE_FIELDS.type}:${scalar(values.type)}`,
		`${PLOTLINE_FIELDS.summary}:${scalar(values.summary)}`,
		`${PLOTLINE_FIELDS.status}:`,
		`${PLOTLINE_FIELDS.color}:${scalar(color)}`,
		...seriesStorylineNoteLine(values.seriesStorylineId),
		'---', '', ''].join('\n');
}

/**
 * Active-project planning notes (Plotlines, Threads) derived from the project folder's notes. Entries are
 * fed from the metadata cache by the owner; this class never touches the vault. Invalid notes are
 * reported, not used. One subclass per note kind; each classifier ignores notes of other kinds.
 */
export class PlanningNoteIndex<R extends PlanningNoteRecord> {
	private folder: string | null = null;
	private projectId = '';
	private entries = new Map<string, ClassifiedNote<R>>();
	private cachedValid: R[] | null = null;
	private cachedIssues: PlotlineIssue[] | null = null;

	constructor(private classify: (path: string, frontmatter: Frontmatter, projectId: string) => ClassifiedNote<R>,
		private compare: (left: R, right: R) => number, private idField: string) {}

	get folderPath(): string | null { return this.folder; }

	/** Replaces the whole index; used on scope/folder change only. */
	reset(folder: string | null, projectId: string, notes: Iterable<{ path: string; frontmatter: Frontmatter }> = []): void {
		this.folder = folder; this.projectId = projectId; this.entries.clear(); this.invalidate();
		if (!folder) return;
		for (const note of notes) this.set(note.path, note.frontmatter);
	}

	contains(path: string): boolean { return !!this.folder && configuredPathContains(this.folder, path) && path !== this.folder; }

	/** Returns whether the derived Plotline set could have changed. */
	set(path: string, frontmatter: Frontmatter): boolean {
		if (!this.contains(path) || !path.toLocaleLowerCase().endsWith('.md')) return this.remove(path);
		const next = this.classify(path, frontmatter, this.projectId);
		const previous = this.entries.get(path);
		if (next.kind === 'none') return this.remove(path);
		if (previous && JSON.stringify(previous) === JSON.stringify(next)) return false;
		this.entries.set(path, next); this.invalidate(); return true;
	}

	remove(path: string): boolean {
		if (!this.entries.delete(path)) return false;
		this.invalidate(); return true;
	}

	/** Removes a deleted note or every note below a deleted folder. */
	removeTree(path: string): boolean {
		let changed = false;
		for (const key of [...this.entries.keys()]) if (configuredPathContains(path, key)) changed = this.remove(key) || changed;
		return changed;
	}

	/** Keeps the known metadata across a rename (the cache may not have re-keyed yet); new arrivals read `lookup`. */
	rename(oldPath: string, path: string, lookup: () => Frontmatter): boolean {
		const previous = this.entries.get(oldPath);
		const removed = this.remove(oldPath);
		if (!this.contains(path) || !path.toLocaleLowerCase().endsWith('.md')) return removed;
		if (previous?.kind === 'candidate') {
			this.entries.set(path, { kind: 'candidate', record: { ...previous.record, path, name: baseName(path) } });
			this.invalidate(); return true;
		}
		if (previous?.kind === 'issue') {
			this.entries.set(path, { kind: 'issue', issue: { ...previous.issue, path,
				message: previous.issue.message.replace(baseName(oldPath), baseName(path)) } });
			this.invalidate(); return true;
		}
		return this.set(path, lookup()) || removed;
	}

	get records(): readonly R[] { this.derive(); return this.cachedValid!; }
	get issues(): readonly PlotlineIssue[] { this.derive(); return this.cachedIssues!; }
	byId(id: string): R | undefined { return this.records.find(record => record.id === id); }
	/** Any note of this kind in the project folder, valid or not, reserves its name. */
	nameTaken(name: string): boolean {
		const key = plotlineNameKey(name);
		return [...this.entries.keys()].some(path => plotlineNameKey(baseName(path)) === key);
	}
	/** Whether any note of this kind (valid, foreign, or duplicate) already carries this ID. */
	idTaken(id: string): boolean {
		const key = id.toLocaleLowerCase();
		return [...this.entries.values()].some(entry => entry.kind === 'candidate' ? entry.record.id.toLocaleLowerCase() === key
			: entry.kind === 'issue' && entry.issue.id?.toLocaleLowerCase() === key);
	}

	private invalidate(): void { this.cachedValid = null; this.cachedIssues = null; }
	private derive(): void {
		if (this.cachedValid && this.cachedIssues) return;
		const byId = new Map<string, R[]>();
		const issues: PlotlineIssue[] = [];
		for (const entry of this.entries.values()) {
			if (entry.kind === 'issue') issues.push(entry.issue);
			else if (entry.kind === 'candidate') {
				const key = entry.record.id.toLocaleLowerCase();
				byId.set(key, [...byId.get(key) ?? [], entry.record]);
			}
		}
		const valid: R[] = [];
		for (const records of byId.values()) {
			if (records.length === 1) valid.push(records[0]!);
			else for (const record of records) issues.push({ path: record.path, reason: 'duplicate-id', id: record.id,
				message: `${record.name} shares its ${this.idField} with another note.` });
		}
		this.cachedValid = valid.sort(this.compare);
		this.cachedIssues = issues.sort((left, right) => naturalOrder(left.path, right.path));
	}
}

export class PlotlineIndex extends PlanningNoteIndex<PlotlineRecord> {
	constructor() { super(classifyPlotlineNote, comparePlotlines, PLOTLINE_FIELDS.id); }
	get plotlines(): readonly PlotlineRecord[] { return this.records; }
}
