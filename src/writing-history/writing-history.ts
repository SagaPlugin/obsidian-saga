import { visibleWords } from '../shared/markdown-visible-text';
import { configuredPathContains, normalizeConfiguredRoot, operationalParentPath, validateProjectRoots, type SagaProject, type SagaSeries } from '../core/projects';

/**
 * Writing History's pure model: visible-text activity deltas, undo reversal, owner attribution and the strict
 * persisted formats. Storage (`writing-history-storage.ts`) and editor observation (`writing-history-tracker.ts`)
 * build on these; nothing here reads the vault or the clock.
 */

export interface WritingCounts { wordsAdded: number; wordsRemoved: number; charactersAdded: number; charactersRemoved: number }
export const ZERO_COUNTS: Readonly<WritingCounts> = Object.freeze({ wordsAdded: 0, wordsRemoved: 0, charactersAdded: 0, charactersRemoved: 0 });
const COUNT_FIELDS = ['wordsAdded', 'wordsRemoved', 'charactersAdded', 'charactersRemoved'] as const;

/** One day's activity for one project, keeping the Series it belonged to when the writing happened. */
export interface WritingDayRow extends WritingCounts { projectId: string; seriesId: string | null }

/** One committed observation; its counts may be negative only when an undo reverses earlier activity. */
export interface WritingJournalEntry extends WritingCounts {
	id: string;
	recordedAt: number;
	date: string;
	projectId: string;
	projectName: string;
	seriesId: string | null;
	seriesName: string | null;
}

export interface WritingOwner { projectId: string; projectName: string; seriesId: string | null; seriesName: string | null }

export type WritingTransactionKind = 'write' | 'undo' | 'ignore';

/**
 * Genuine writing is a document change CodeMirror or Obsidian marks as user input: typing, deletion, paste,
 * drag-move, completion, accepted spelling corrections (`input.*`) and undo/redo. File loads and external
 * reloads (`set`), other panes' synchronization, Saga's automatic link edits (`saga.link`), formatting
 * commands and other programmatic changes carry no user event or a different one and are never writing.
 */
export function classifyWritingTransaction(userEvent: string | undefined): WritingTransactionKind {
	if (!userEvent) return 'ignore';
	if (userEvent === 'undo') return 'undo';
	return userEvent === 'redo' || /^(?:input|delete|move)(?:\.|$)/u.test(userEvent) ? 'write' : 'ignore';
}

/** Local calendar day, `YYYY-MM-DD`. */
export function localDateKey(date: Date): string {
	const pad = (value: number) => String(value).padStart(2, '0');
	return `${String(date.getFullYear()).padStart(4, '0')}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
}

const DATE_KEY = /^(\d{4})-(\d{2})-(\d{2})$/u;
export function validDateKey(value: unknown): value is string {
	if (typeof value !== 'string') return false;
	const match = DATE_KEY.exec(value);
	if (!match) return false;
	const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3])));
	return date.getUTCFullYear() === Number(match[1]) && date.getUTCMonth() === Number(match[2]) - 1 && date.getUTCDate() === Number(match[3]);
}

const WORD_PART = /^[\p{L}\p{N}\p{M}'’-]$/u;
function codePointBefore(text: string, index: number): string {
	const low = text.charCodeAt(index - 1);
	return index > 1 && low >= 0xdc00 && low <= 0xdfff ? text.slice(index - 2, index) : text.slice(index - 1, index);
}
function codePointAt(text: string, index: number): string {
	return String.fromCodePoint(text.codePointAt(index) ?? 0);
}

/** The largest table the word alignment builds before it falls back to positional pairing of the changed span. */
const ALIGNMENT_CELL_LIMIT = 1_000_000;

/**
 * Words removed/added between two token sequences. Unchanged words are aligned (longest common subsequence);
 * within each changed gap old and new words are paired by position, and a pair where one word continues the
 * other (`hel` → `hello`, `hello` → `hel`) is the same word still being typed or trimmed, not a replacement.
 */
export function wordChanges(before: readonly string[], after: readonly string[]): { added: number; removed: number } {
	let start = 0;
	while (start < before.length && start < after.length && before[start] === after[start]) start++;
	let endBefore = before.length, endAfter = after.length;
	while (endBefore > start && endAfter > start && before[endBefore - 1] === after[endAfter - 1]) { endBefore--; endAfter--; }
	const old = before.slice(start, endBefore), next = after.slice(start, endAfter);
	let added = 0, removed = 0;
	const gap = (oldWords: readonly string[], newWords: readonly string[]) => {
		const paired = Math.min(oldWords.length, newWords.length);
		for (let index = 0; index < paired; index++) {
			const a = oldWords[index]!, b = newWords[index]!;
			if (!a.startsWith(b) && !b.startsWith(a)) { added++; removed++; }
		}
		removed += oldWords.length - paired;
		added += newWords.length - paired;
	};
	if (!old.length || !next.length || old.length * next.length > ALIGNMENT_CELL_LIMIT) { gap(old, next); return { added, removed }; }
	const columns = next.length + 1;
	const table = new Uint32Array((old.length + 1) * columns);
	for (let i = old.length - 1; i >= 0; i--) for (let j = next.length - 1; j >= 0; j--)
		table[i * columns + j] = old[i] === next[j] ? table[(i + 1) * columns + j + 1]! + 1 : Math.max(table[(i + 1) * columns + j]!, table[i * columns + j + 1]!);
	let i = 0, j = 0, gapOld: string[] = [], gapNew: string[] = [];
	while (i < old.length || j < next.length) {
		if (i < old.length && j < next.length && old[i] === next[j]) {
			gap(gapOld, gapNew); gapOld = []; gapNew = [];
			i++; j++;
		} else if (j >= next.length || (i < old.length && table[(i + 1) * columns + j]! >= table[i * columns + j + 1]!)) gapOld.push(old[i++]!);
		else gapNew.push(next[j++]!);
	}
	gap(gapOld, gapNew);
	return { added, removed };
}

/**
 * Activity between two visible-text projections (`normalizeVisibleText`), so YAML, Markdown syntax and link
 * markup never count. Characters are UTF-16 units of visible text, as everywhere else in Saga; net change always
 * equals the difference of the two measurements. Only the changed span is tokenized, widened to word boundaries.
 */
export function visibleTextDelta(before: string, after: string): WritingCounts {
	if (before === after) return { ...ZERO_COUNTS };
	const limit = Math.min(before.length, after.length);
	let prefix = 0;
	while (prefix < limit && before.charCodeAt(prefix) === after.charCodeAt(prefix)) prefix++;
	let suffix = 0;
	while (suffix < limit - prefix && before.charCodeAt(before.length - 1 - suffix) === after.charCodeAt(after.length - 1 - suffix)) suffix++;
	const charactersRemoved = before.length - prefix - suffix, charactersAdded = after.length - prefix - suffix;
	let start = prefix;
	while (start > 0 && WORD_PART.test(codePointBefore(before, start))) start -= codePointBefore(before, start).length;
	let tail = suffix;
	while (tail > 0 && WORD_PART.test(codePointAt(before, before.length - tail))) tail -= Math.min(tail, codePointAt(before, before.length - tail).length);
	const words = wordChanges(visibleWords(before.slice(start, before.length - tail)), visibleWords(after.slice(start, after.length - tail)));
	return { wordsAdded: words.added, wordsRemoved: words.removed, charactersAdded, charactersRemoved };
}

export function hasActivity(counts: WritingCounts): boolean {
	return COUNT_FIELDS.some(field => counts[field] !== 0);
}

/**
 * Undo reverses activity instead of adding more: text an undo removes first cancels the day's recorded additions,
 * text it restores first cancels the day's recorded removals, and only the remainder (undoing an earlier day's
 * writing, or more than the day recorded) counts as new removal/addition. Totals never go negative and the net
 * change is always exact.
 */
export function resolveUndo(bucket: WritingCounts, raw: WritingCounts): WritingCounts {
	const cancelWords = Math.min(bucket.wordsAdded, raw.wordsRemoved), restoreWords = Math.min(bucket.wordsRemoved, raw.wordsAdded);
	const cancelCharacters = Math.min(bucket.charactersAdded, raw.charactersRemoved), restoreCharacters = Math.min(bucket.charactersRemoved, raw.charactersAdded);
	return {
		wordsAdded: raw.wordsAdded - restoreWords - cancelWords,
		wordsRemoved: raw.wordsRemoved - cancelWords - restoreWords,
		charactersAdded: raw.charactersAdded - restoreCharacters - cancelCharacters,
		charactersRemoved: raw.charactersRemoved - cancelCharacters - restoreCharacters,
	};
}

/**
 * Cancelling one verified replacement contribution (its batch inverse, or an ordinary undo of it): exactly that
 * contribution is subtracted, limited to what the day still holds, so nothing else the day recorded is cancelled.
 */
export function resolveCancellation(bucket: WritingCounts, contribution: WritingCounts): WritingCounts {
	return {
		wordsAdded: -Math.min(bucket.wordsAdded, contribution.wordsAdded),
		wordsRemoved: -Math.min(bucket.wordsRemoved, contribution.wordsRemoved),
		charactersAdded: -Math.min(bucket.charactersAdded, contribution.charactersAdded),
		charactersRemoved: -Math.min(bucket.charactersRemoved, contribution.charactersRemoved),
	};
}

/** Whether `counts` exactly reverses `contribution` (what it added it removes, and the reverse). */
export function mirrorsContribution(counts: WritingCounts, contribution: WritingCounts): boolean {
	return counts.wordsAdded === contribution.wordsRemoved && counts.wordsRemoved === contribution.wordsAdded
		&& counts.charactersAdded === contribution.charactersRemoved && counts.charactersRemoved === contribution.charactersAdded;
}

/**
 * The project whose configured manuscript root contains `path` — any project, active or not. Snapshot/Trash
 * storage, non-Markdown files and projects whose manuscript root is structurally invalid (overlapping another
 * configured root) attribute to nobody, so ambiguous writing is never assigned to a guessed project.
 */
export function resolveWritingOwner(state: { projects: readonly SagaProject[]; series: readonly SagaSeries[] }, path: string): WritingOwner | null {
	if (!/\.md$/iu.test(path)) return null;
	const candidates = state.projects.filter(project => {
		const root = normalizeConfiguredRoot(project.manuscriptRoot);
		return !!root && configuredPathContains(root, path)
			&& !configuredPathContains(operationalParentPath(root, 'Snapshots'), path) && !configuredPathContains(operationalParentPath(root, 'Trash'), path);
	});
	if (candidates.length !== 1) return null;
	const project = candidates[0]!;
	if (validateProjectRoots([...state.projects], undefined, [...state.series]).some(issue => issue.projectId === project.id && issue.kind === 'manuscriptRoot')) return null;
	const series = project.seriesId ? state.series.find(record => record.id === project.seriesId) ?? null : null;
	return { projectId: project.id, projectName: project.name, seriesId: series?.id ?? null, seriesName: series?.name ?? null };
}

/** In-memory day/project totals; the authoritative sum of compacted year files and unapplied journal entries. */
export class WritingHistoryAggregate {
	private days = new Map<string, Map<string, WritingDayRow>>();
	readonly projectNames = new Map<string, string>();
	readonly seriesNames = new Map<string, string>();
	/** Increases with every change of the totals, so readers can cache derived views of them. */
	revision = 0;

	static key(projectId: string, seriesId: string | null): string { return `${projectId}\u0000${seriesId ?? ''}`; }

	bucket(date: string, projectId: string, seriesId: string | null): WritingCounts {
		return this.days.get(date)?.get(WritingHistoryAggregate.key(projectId, seriesId)) ?? ZERO_COUNTS;
	}

	/** Adds signed counts; refuses (returns false, changing nothing) when a total would become negative. */
	add(date: string, projectId: string, seriesId: string | null, counts: WritingCounts): boolean {
		const current = this.bucket(date, projectId, seriesId);
		const next: WritingDayRow = { projectId, seriesId, wordsAdded: 0, wordsRemoved: 0, charactersAdded: 0, charactersRemoved: 0 };
		for (const field of COUNT_FIELDS) {
			next[field] = current[field] + counts[field];
			if (next[field] < 0) return false;
		}
		let day = this.days.get(date);
		if (!day) this.days.set(date, day = new Map<string, WritingDayRow>());
		if (hasActivity(next)) day.set(WritingHistoryAggregate.key(projectId, seriesId), next);
		else { day.delete(WritingHistoryAggregate.key(projectId, seriesId)); if (!day.size) this.days.delete(date); }
		this.revision++;
		return true;
	}

	/** Every stored row, unordered and uncopied; callers must not modify them. */
	forEachRow(callback: (date: string, row: Readonly<WritingDayRow>) => void): void {
		for (const [date, rows] of this.days) for (const row of rows.values()) callback(date, row);
	}

	label(entry: Pick<WritingJournalEntry, 'projectId' | 'projectName' | 'seriesId' | 'seriesName'>): void {
		this.projectNames.set(entry.projectId, entry.projectName);
		if (entry.seriesId && entry.seriesName !== null) this.seriesNames.set(entry.seriesId, entry.seriesName);
	}

	dates(): string[] { return [...this.days.keys()].sort(); }
	rows(date: string): WritingDayRow[] {
		return [...this.days.get(date)?.values() ?? []].map(row => ({ ...row })).sort((a, b) => a.projectId.localeCompare(b.projectId) || (a.seriesId ?? '').localeCompare(b.seriesId ?? ''));
	}
	years(): number[] { return [...new Set(this.dates().map(date => Number(date.slice(0, 4))))].sort((a, b) => a - b); }

	clear(): void { this.days.clear(); this.projectNames.clear(); this.seriesNames.clear(); this.revision++; }
}

// ---- Persisted formats --------------------------------------------------------------------------------------

export const YEAR_FILE_FORMAT = 'saga-writing-history-year';
export const META_FILE_FORMAT = 'saga-writing-history-meta';
export const EXPORT_FORMAT = 'saga-writing-history-export';
export const IMPORTS_FILE_FORMAT = 'saga-writing-history-imports';
export const WRITING_HISTORY_VERSION = 1;

export interface WritingYearData {
	year: number;
	revision: number;
	/** Journal generations whose entries for this year are already included. */
	appliedJournals: string[];
	projects: Record<string, string>;
	series: Record<string, string>;
	days: Record<string, WritingDayRow[]>;
}

export interface WritingHistoryMeta { trackingSince: number }

/**
 * Daily totals imported from another tool for one project, kept apart from Saga's observed writing (`imports.json`)
 * so they never enter year files or journals, and so a later import can skip days already imported.
 */
export interface WritingImport {
	id: string;
	importedAt: number;
	/** The imported file's name, for reference. */
	source: string;
	projectId: string;
	projectName: string;
	seriesId: string | null;
	seriesName: string | null;
	days: Record<string, WritingCounts>;
}

export interface WritingHistoryExport { exportedAt: number; trackingSince: number | null; years: WritingYearData[]; imports: WritingImport[] }

/** FNV-1a, enough to detect truncated or hand-damaged files; not a security boundary. */
export function contentHash(text: string): string {
	let hash = 0x811c9dc5;
	for (let index = 0; index < text.length; index++) {
		hash ^= text.charCodeAt(index);
		hash = Math.imul(hash, 0x01000193) >>> 0;
	}
	return hash.toString(16).padStart(8, '0');
}

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === 'object' && !Array.isArray(value);
const isId = (value: unknown): value is string => typeof value === 'string' && value.length > 0 && value.length <= 200;
const isCount = (value: unknown, signed: boolean): value is number => Number.isSafeInteger(value) && (signed || (value as number) >= 0);
const nameMap = (value: unknown): value is Record<string, string> => isRecord(value) && Object.entries(value).every(([key, name]) => isId(key) && typeof name === 'string');

function yearBody(data: WritingYearData): string {
	return JSON.stringify({ year: data.year, revision: data.revision, appliedJournals: data.appliedJournals, projects: data.projects, series: data.series, days: data.days });
}

export function serializeYear(data: WritingYearData): string {
	return JSON.stringify({ format: YEAR_FILE_FORMAT, version: WRITING_HISTORY_VERSION, ...JSON.parse(yearBody(data)) as object, hash: contentHash(yearBody(data)) }, null, '\t');
}

/** Strict: any malformed field, duplicate row, negative or inactive total, foreign date or hash mismatch rejects the file. */
export function parseYear(text: string, expectedYear?: number): WritingYearData {
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new Error('Writing history year file is not valid JSON.'); }
	if (!isRecord(value) || value.format !== YEAR_FILE_FORMAT) throw new Error('Not a Saga writing history year file.');
	if (value.version !== WRITING_HISTORY_VERSION) throw new Error(`Unsupported writing history version ${String(value.version)}.`);
	const { year, revision, appliedJournals, projects, series, days, hash } = value;
	if (!Number.isSafeInteger(year) || (year as number) < 1 || (year as number) > 9999 || (expectedYear !== undefined && year !== expectedYear))
		throw new Error('Writing history year file has the wrong year.');
	if (!isCount(revision, false)) throw new Error('Writing history year file has an invalid revision.');
	if (!Array.isArray(appliedJournals) || !appliedJournals.every(isId)) throw new Error('Writing history year file has invalid journal markers.');
	if (!nameMap(projects) || !nameMap(series) || !isRecord(days)) throw new Error('Writing history year file is malformed.');
	const parsedDays: Record<string, WritingDayRow[]> = {};
	for (const [date, rows] of Object.entries(days)) {
		if (!validDateKey(date) || Number(date.slice(0, 4)) !== year) throw new Error(`Writing history year ${String(year)} contains an invalid date ${date}.`);
		if (!Array.isArray(rows)) throw new Error(`Writing history day ${date} is malformed.`);
		const seen = new Set<string>();
		parsedDays[date] = rows.map(row => {
			if (!isRecord(row) || !isId(row.projectId) || !(row.seriesId === null || isId(row.seriesId)) || !COUNT_FIELDS.every(field => isCount(row[field], false)))
				throw new Error(`Writing history day ${date} has an invalid row.`);
			const key = WritingHistoryAggregate.key(row.projectId, row.seriesId);
			if (seen.has(key)) throw new Error(`Writing history day ${date} repeats a project row.`);
			seen.add(key);
			const parsed: WritingDayRow = { projectId: row.projectId, seriesId: row.seriesId,
				wordsAdded: row.wordsAdded as number, wordsRemoved: row.wordsRemoved as number, charactersAdded: row.charactersAdded as number, charactersRemoved: row.charactersRemoved as number };
			if (!hasActivity(parsed)) throw new Error(`Writing history day ${date} has an empty row.`);
			return parsed;
		});
	}
	const data: WritingYearData = { year: year as number, revision, appliedJournals, projects, series, days: parsedDays };
	if (hash !== contentHash(yearBody(data))) throw new Error('Writing history year file failed its integrity check.');
	return data;
}

export function serializeJournalEntry(entry: WritingJournalEntry): string {
	return JSON.stringify({ id: entry.id, recordedAt: entry.recordedAt, date: entry.date, projectId: entry.projectId, projectName: entry.projectName,
		seriesId: entry.seriesId, seriesName: entry.seriesName, wordsAdded: entry.wordsAdded, wordsRemoved: entry.wordsRemoved,
		charactersAdded: entry.charactersAdded, charactersRemoved: entry.charactersRemoved });
}

/** A journal line, or null for a blank or torn (interrupted) line, or any other malformed line. */
export function parseJournalEntry(line: string): WritingJournalEntry | null {
	if (!line.trim()) return null;
	let value: unknown;
	try { value = JSON.parse(line); } catch { return null; }
	if (!isRecord(value) || !isId(value.id) || !isCount(value.recordedAt, false) || !validDateKey(value.date) || !isId(value.projectId)
		|| typeof value.projectName !== 'string' || !(value.seriesId === null || isId(value.seriesId)) || !(value.seriesName === null || typeof value.seriesName === 'string')
		|| !COUNT_FIELDS.every(field => isCount(value[field], true))) return null;
	return value as unknown as WritingJournalEntry;
}

function parseImport(value: unknown): WritingImport {
	if (!isRecord(value) || !isId(value.id) || !isCount(value.importedAt, false) || typeof value.source !== 'string' || !isId(value.projectId)
		|| typeof value.projectName !== 'string' || !(value.seriesId === null || isId(value.seriesId)) || !(value.seriesName === null || typeof value.seriesName === 'string')
		|| !isRecord(value.days)) throw new Error('A writing history import is malformed.');
	const days: Record<string, WritingCounts> = {};
	for (const [date, counts] of Object.entries(value.days)) {
		if (!validDateKey(date) || !isRecord(counts) || !COUNT_FIELDS.every(field => isCount(counts[field], false))) throw new Error(`Imported day ${date} is malformed.`);
		const parsed = { wordsAdded: counts.wordsAdded as number, wordsRemoved: counts.wordsRemoved as number, charactersAdded: counts.charactersAdded as number, charactersRemoved: counts.charactersRemoved as number };
		if (!hasActivity(parsed)) throw new Error(`Imported day ${date} is empty.`);
		days[date] = parsed;
	}
	return { id: value.id, importedAt: value.importedAt, source: value.source, projectId: value.projectId, projectName: value.projectName, seriesId: value.seriesId, seriesName: value.seriesName, days };
}
/** Strict, like year files: a repeated import ID, a day imported twice for one project or malformed counts reject the list. */
function parseImportList(value: unknown): WritingImport[] {
	if (!Array.isArray(value)) throw new Error('Writing history imports are malformed.');
	const imports = value.map(parseImport), ids = new Set<string>(), days = new Set<string>();
	for (const item of imports) {
		if (ids.has(item.id)) throw new Error('Writing history imports repeat an import.');
		ids.add(item.id);
		for (const date of Object.keys(item.days)) {
			const key = WritingHistoryAggregate.key(item.projectId, date);
			if (days.has(key)) throw new Error(`Writing history imports repeat ${date} for one project.`);
			days.add(key);
		}
	}
	return imports;
}
export function serializeImports(imports: readonly WritingImport[]): string {
	// Validated and rebuilt in canonical field order, so the hash never depends on how the caller built the objects.
	const body = JSON.stringify(parseImportList(JSON.parse(JSON.stringify(imports))));
	return JSON.stringify({ format: IMPORTS_FILE_FORMAT, version: WRITING_HISTORY_VERSION, imports: JSON.parse(body) as unknown, hash: contentHash(body) }, null, '\t');
}
export function parseImports(text: string): WritingImport[] {
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new Error('Writing history imports are not valid JSON.'); }
	if (!isRecord(value) || value.format !== IMPORTS_FILE_FORMAT || value.version !== WRITING_HISTORY_VERSION) throw new Error('Not a Saga writing history imports file.');
	const imports = parseImportList(value.imports);
	if (value.hash !== contentHash(JSON.stringify(imports))) throw new Error('Writing history imports failed their integrity check.');
	return imports;
}

export function serializeMeta(meta: WritingHistoryMeta): string {
	return JSON.stringify({ format: META_FILE_FORMAT, version: WRITING_HISTORY_VERSION, trackingSince: meta.trackingSince }, null, '\t');
}
export function parseMeta(text: string): WritingHistoryMeta {
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new Error('Writing history metadata is not valid JSON.'); }
	if (!isRecord(value) || value.format !== META_FILE_FORMAT || value.version !== WRITING_HISTORY_VERSION || !isCount(value.trackingSince, false))
		throw new Error('Writing history metadata is malformed.');
	return { trackingSince: value.trackingSince };
}

export function serializeExport(data: WritingHistoryExport): string {
	return JSON.stringify({ format: EXPORT_FORMAT, version: WRITING_HISTORY_VERSION, exportedAt: data.exportedAt, trackingSince: data.trackingSince,
		years: data.years.map(year => JSON.parse(serializeYear(year)) as unknown), ...(data.imports.length ? { imports: data.imports } : {}) }, null, '\t');
}

/** Validates every contained year exactly like a stored year file before anything is restored. */
export function parseExport(text: string): WritingHistoryExport {
	let value: unknown;
	try { value = JSON.parse(text); } catch { throw new Error('The backup is not valid JSON.'); }
	if (!isRecord(value) || value.format !== EXPORT_FORMAT) throw new Error('Not a Saga writing history backup.');
	if (value.version !== WRITING_HISTORY_VERSION) throw new Error(`Unsupported writing history backup version ${String(value.version)}.`);
	if (!isCount(value.exportedAt, false) || !(value.trackingSince === null || isCount(value.trackingSince, false)) || !Array.isArray(value.years))
		throw new Error('The writing history backup is malformed.');
	const years = value.years.map(year => parseYear(JSON.stringify(year)));
	if (new Set(years.map(year => year.year)).size !== years.length) throw new Error('The writing history backup repeats a year.');
	// Backups made before imports existed have none.
	const imports = value.imports === undefined ? [] : parseImportList(value.imports);
	return { exportedAt: value.exportedAt, trackingSince: value.trackingSince, years, imports };
}

/** Year data for one year of an aggregate, with the journal generations it now includes. */
export function yearDataFrom(aggregate: WritingHistoryAggregate, year: number, revision: number, appliedJournals: string[]): WritingYearData {
	const days: Record<string, WritingDayRow[]> = {}, projects: Record<string, string> = {}, series: Record<string, string> = {};
	for (const date of aggregate.dates()) {
		if (Number(date.slice(0, 4)) !== year) continue;
		days[date] = aggregate.rows(date);
		for (const row of days[date]) {
			const projectName = aggregate.projectNames.get(row.projectId);
			if (projectName !== undefined) projects[row.projectId] = projectName;
			const seriesName = row.seriesId ? aggregate.seriesNames.get(row.seriesId) : undefined;
			if (row.seriesId && seriesName !== undefined) series[row.seriesId] = seriesName;
		}
	}
	return { year, revision, appliedJournals, projects, series, days };
}
