import { validDateKey, type WritingCounts, type WritingHistoryAggregate } from './writing-history';
import { writingScope, type WritingScopeKey } from './writing-history-statistics';

/**
 * Writing History as CSV: a readable export of recorded days (one row per day and project) and the parser for
 * other tools' daily-total exports (a date column plus net words and, optionally, net characters per day).
 * Pure: no vault or clock access.
 */

const CSV_HEADERS = ['Date', 'Project', 'Series', 'Words added', 'Words removed', 'Net words', 'Characters added', 'Characters removed', 'Net characters', 'Source'];

function field(value: string | number): string {
	const text = String(value);
	return /[",\r\n]/u.test(text) ? `"${text.replace(/"/gu, '""')}"` : text;
}

/**
 * Every recorded day of a scope, oldest first, one row per project and Series. Source says whether the row is
 * writing Saga observed, imported from another tool, or both.
 */
export function writingHistoryCsv(live: WritingHistoryAggregate, imported: WritingHistoryAggregate, scope: WritingScopeKey,
	names: { project: (id: string) => string; series: (id: string) => string }): string {
	const parsed = writingScope(scope), rows: { date: string; project: string; series: string; counts: WritingCounts; source: string }[] = [];
	live.forEachRow((date, row) => {
		if (parsed.kind !== 'all' && (parsed.kind === 'project' ? row.projectId : row.seriesId) !== parsed.id) return;
		const part = imported.bucket(date, row.projectId, row.seriesId);
		const fromImport = part.wordsAdded || part.wordsRemoved || part.charactersAdded || part.charactersRemoved;
		const observed = row.wordsAdded - part.wordsAdded || row.wordsRemoved - part.wordsRemoved || row.charactersAdded - part.charactersAdded || row.charactersRemoved - part.charactersRemoved;
		rows.push({ date, project: names.project(row.projectId), series: row.seriesId ? names.series(row.seriesId) : '', counts: row,
			source: fromImport ? observed ? 'Saga and imported' : 'Imported' : 'Saga' });
	});
	rows.sort((a, b) => a.date.localeCompare(b.date) || a.project.localeCompare(b.project) || a.series.localeCompare(b.series));
	const lines = [CSV_HEADERS.join(','), ...rows.map(row => [row.date, row.project, row.series,
		row.counts.wordsAdded, row.counts.wordsRemoved, row.counts.wordsAdded - row.counts.wordsRemoved,
		row.counts.charactersAdded, row.counts.charactersRemoved, row.counts.charactersAdded - row.counts.charactersRemoved, row.source].map(field).join(','))];
	return `${lines.join('\r\n')}\r\n`;
}

/** RFC 4180 records: quoted fields, doubled quotes, CRLF or LF; a leading byte-order mark is ignored. */
export function parseCsvRecords(text: string): string[][] {
	const records: string[][] = [];
	let record: string[] = [], value = '', quoted = false, index = text.charCodeAt(0) === 0xfeff ? 1 : 0;
	for (; index < text.length; index++) {
		const char = text[index]!;
		if (quoted) {
			if (char !== '"') value += char;
			else if (text[index + 1] === '"') { value += '"'; index++; }
			else quoted = false;
		} else if (char === '"') quoted = true;
		else if (char === ',') { record.push(value); value = ''; }
		else if (char === '\n' || char === '\r') {
			if (char === '\r' && text[index + 1] === '\n') index++;
			record.push(value); value = '';
			if (record.some(cell => cell.trim())) records.push(record);
			record = [];
		} else value += char;
	}
	record.push(value);
	if (record.some(cell => cell.trim())) records.push(record);
	return records;
}

/** How slashed dates are read: month/day/year or day/month/year; year-first dates (`2025-06-28`, `2025/6/28`) are always read as such. */
export type CsvDateOrder = 'mdy' | 'dmy';

export interface ParsedWritingCsv {
	/** One entry per date (repeated dates summed), oldest first; net totals split into added (positive) or removed (negative). */
	days: { date: string; counts: WritingCounts }[];
	/** Rows not imported, with the reason (no change, a future date, an unreadable date or number). */
	skipped: { line: number; reason: string }[];
	order: CsvDateOrder;
	/** True when every slashed date reads both ways, so the order cannot be told from the file. */
	ambiguous: boolean;
	wordsColumn: string;
	charactersColumn: string | null;
}

const ISO_DATE = /^(\d{4})[-/.](\d{1,2})[-/.](\d{1,2})$/u;
const SLASHED_DATE = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{2}|\d{4})$/u;
const pad = (value: number) => String(value).padStart(2, '0');

function readDate(text: string, order: CsvDateOrder): string | null {
	const iso = ISO_DATE.exec(text);
	if (iso) { const key = `${iso[1]}-${pad(Number(iso[2]))}-${pad(Number(iso[3]))}`; return validDateKey(key) ? key : null; }
	const slashed = SLASHED_DATE.exec(text);
	if (!slashed) return null;
	const [first, second] = [Number(slashed[1]), Number(slashed[2])], year = slashed[3]!.length === 2 ? 2000 + Number(slashed[3]) : Number(slashed[3]);
	const [month, day] = order === 'mdy' ? [first, second] : [second, first];
	const key = `${String(year).padStart(4, '0')}-${pad(month)}-${pad(day)}`;
	return validDateKey(key) ? key : null;
}

/** A whole number, allowing thousands separators and a Unicode minus sign. */
function readCount(text: string): number | null {
	const clean = text.trim().replace(/[\s,']/gu, '').replace(/^[−–]/u, '-');
	return /^[-+]?\d+$/u.test(clean) && Number.isSafeInteger(Number(clean)) ? Number(clean) : null;
}

function column(headers: readonly string[], names: readonly string[]): number {
	for (const name of names) { const index = headers.indexOf(name); if (index >= 0) return index; }
	return -1;
}

/**
 * Reads another tool's daily writing totals. The date column is `Date`; words come from `Words (Total)` (else
 * `Words`), characters from `Characters (Total)` (else `Characters`), both net per day. Per-source columns (such as
 * draft/elsewhere) and session targets are ignored. Saga's own CSV export is refused: it is restored from a JSON
 * backup instead, so its writing can never be counted twice.
 */
export function parseWritingCsv(text: string, today: string, order?: CsvDateOrder): ParsedWritingCsv {
	const records = parseCsvRecords(text);
	const headers = (records[0] ?? []).map(cell => cell.trim().toLowerCase());
	if (headers.includes('words added') && headers.includes('project')) throw new Error('This is a Saga writing history export. Restore Saga history from a JSON backup instead.');
	const date = column(headers, ['date', 'day']);
	const words = column(headers, ['words (total)', 'words', 'net words', 'word count']);
	const characters = column(headers, ['characters (total)', 'characters', 'net characters']);
	if (date < 0 || words < 0) throw new Error('The CSV needs a Date column and a Words (Total) or Words column.');
	const rows = records.slice(1).map((record, index) => ({ line: index + 2, date: (record[date] ?? '').trim(), record }));
	// Slashed dates: a first part above 12 can only be a day, a second part above 12 only a month's day.
	let dayFirst = false, monthFirst = false;
	for (const row of rows) {
		const match = SLASHED_DATE.exec(row.date);
		if (!match) continue;
		if (Number(match[1]) > 12) dayFirst = true;
		if (Number(match[2]) > 12) monthFirst = true;
	}
	if (dayFirst && monthFirst) throw new Error('The CSV mixes month/day and day/month dates.');
	const detected: CsvDateOrder | null = dayFirst ? 'dmy' : monthFirst ? 'mdy' : null;
	const used: CsvDateOrder = detected ?? order ?? 'mdy';
	const { days, skipped } = normalizeWritingDays(rows.map(row => ({ line: row.line, date: row.date, key: readDate(row.date, used),
		wordCount: readCount(row.record[words] ?? ''), characterCount: characters < 0 ? 0 : readCount(row.record[characters] ?? '') })), today);
	return { days, skipped, order: used, ambiguous: !detected && rows.some(row => SLASHED_DATE.test(row.date)),
		wordsColumn: records[0]![words]!.trim(), charactersColumn: characters < 0 ? null : records[0]![characters]!.trim() };
}

/** Both Scrivener sources use the same per-date signed net and exclusions. */
export function normalizeWritingDays(rows: readonly { line: number; date: string; key: string | null;
	wordCount: number | null; characterCount: number | null }[], today: string) {
	const totals = new Map<string, { words: number; characters: number }>(), skipped: ParsedWritingCsv['skipped'] = [];
	for (const row of rows) {
		const { key, wordCount, characterCount } = row;
		if (!key) { skipped.push({ line: row.line, reason: `unreadable date "${row.date}"` }); continue; }
		if (key > today) { skipped.push({ line: row.line, reason: `${key} is in the future` }); continue; }
		if (wordCount === null || characterCount === null) { skipped.push({ line: row.line, reason: 'unreadable number' }); continue; }
		if (!wordCount && !characterCount) { skipped.push({ line: row.line, reason: 'no change' }); continue; }
		const total = totals.get(key) ?? { words: 0, characters: 0 };
		total.words += wordCount; total.characters += characterCount;
		if (!Number.isSafeInteger(total.words) || !Number.isSafeInteger(total.characters)) throw new Error(`Daily total for ${key} exceeds the supported integer range.`);
		totals.set(key, total);
	}
	const days: ParsedWritingCsv['days'] = [], netZeroDates: string[] = [];
	for (const [date, total] of [...totals].sort(([a], [b]) => a.localeCompare(b))) {
		if (!total.words && !total.characters) netZeroDates.push(date);
		else days.push({ date, counts: { wordsAdded: Math.max(0, total.words), wordsRemoved: Math.max(0, -total.words),
			charactersAdded: Math.max(0, total.characters), charactersRemoved: Math.max(0, -total.characters) } });
	}
	return { days, skipped, netZeroDates };
}
