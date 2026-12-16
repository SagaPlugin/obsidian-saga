import { normalizeWritingDays, type ParsedWritingCsv } from '../writing-history/writing-history-csv';
import { validDateKey, type WritingOwner } from '../writing-history/writing-history';
import type { WritingHistoryStore } from '../writing-history/writing-history-storage';
import { readXml } from './scrivener-xml';
import type { ScrivenerSource } from './scrivener-source';

export type HistoryReviewAuthority = Pick<WritingHistoryStore, 'state' | 'importsError' | 'importedDates'>;
export interface ScrivenerHistoryProposal {
	owner: WritingOwner;
	status: 'missing' | 'empty' | 'unusable' | 'available' | 'partial';
	days: ParsedWritingCsv['days'];
	eligible: ParsedWritingCsv['days'];
	alreadyImported: string[];
	netZeroDates: string[];
	skipped: { entry: number; reason: string }[];
	issue?: string;
}

function dailySum(draft?: string, other?: string): number | null {
	if (!draft || !other || !/^[+-]?\d+$/u.test(draft) || !/^[+-]?\d+$/u.test(other)) return null;
	const a = Number(draft), b = Number(other);
	return [a, b, a + b].every(Number.isSafeInteger) ? a + b : null;
}

export async function reviewHistory(source: ScrivenerSource, owner: WritingOwner, today: string,
	store: HistoryReviewAuthority): Promise<ScrivenerHistoryProposal> {
	const result: ScrivenerHistoryProposal = { owner: { ...owner }, status: 'missing', days: [], eligible: [], alreadyImported: [], netZeroDates: [], skipped: [] };
	try {
		const bytes = await source.history();
		if (!bytes) return result;
		result.status = 'empty';
		if (!bytes.length || !new TextDecoder('utf-8', { fatal: true }).decode(bytes).trim()) return result;
		const root = readXml(bytes, 'WritingHistory');
		if (root.text.trim()) throw new Error('Unexpected text in WritingHistory.');
		const rows = root.children.flatMap((child, index) => {
			if (child.name !== 'Day' || child.children.length) {
				result.skipped.push({ entry: index + 1, reason: 'Unsupported history element: ' + child.name });
				return [];
			}
			const a = child.attributes, date = child.text.trim();
			return [{ date, key: validDateKey(date) ? date : null, line: index + 1,
				wordCount: dailySum(a.dwc, a.owc), characterCount: dailySum(a.dcc, a.occ) }];
		});
		const { days, skipped, netZeroDates } = normalizeWritingDays(rows, today);
		result.days = days;
		result.netZeroDates = netZeroDates;
		for (const { line, reason } of skipped) result.skipped.push({ entry: line, reason });
		const invalid = result.skipped.some(row => row.reason !== 'no change');
		result.status = invalid ? days.length ? 'partial' : 'unusable' : days.length ? 'available' : 'empty';
		if (!days.length) return result;
		if (store.state !== 'ready' || store.importsError) throw new Error(store.importsError ?? 'Writing History has not loaded.');
		const already = store.importedDates(owner.projectId);
		for (const day of days) {
			if (already.has(day.date)) result.alreadyImported.push(day.date);
			else result.eligible.push(day);
		}
	} catch (error) {
		result.status = 'unusable';
		result.issue = error instanceof Error ? error.message : String(error);
	}
	return result;
}
