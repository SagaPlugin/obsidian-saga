import { markdownLanguage } from '@codemirror/lang-markdown';
import { splitFrontmatter } from '../../shared/markdown-visible-text';
import { historyId, requireHistory, type HistoryItem } from './lore-history-model';
import type { SafeLoreEdit } from '../lore-preparation';

export interface HistorySection { headingFrom: number; headingTo: number; proseFrom: number; to: number; level: number; heading: string; markerId: string | null; markerFrom: number | null; }
export interface HistorySectionIssue { from: number; markerId?: string; reason: 'malformed-marker' | 'duplicate-marker' | 'detached-marker' | 'missing-marker'; }
export interface HistorySections { sections: HistorySection[]; issues: HistorySectionIssue[]; }
const markerPattern = /^<!-- saga-history-section: (section-[0-9a-f-]+) -->$/u;
/** Only top-level grammar nodes are structural. Code, YAML, comments, lists and quotations are not headings. */
export function parseHistorySections(source: string, items: readonly HistoryItem[] = [], bodyOnly = false, markerKind: 'section' | 'template-section' = 'section'): HistorySections {
	const prefix = markerKind === 'section' ? 'saga-history-section' : 'saga-history-template-section';
	const pattern = markerKind === 'section' ? markerPattern : /^<!-- saga-history-template-section: (template-section-[0-9a-f-]+) -->$/u;
	const offset = bodyOnly ? 0 : splitFrontmatter(source).frontmatter.length, body = source.slice(offset), tree = markdownLanguage.parser.parse(body);
	const sections: HistorySection[] = [], markers: { id: string; from: number; next: number }[] = [], issues: HistorySectionIssue[] = [];
	for (let node = tree.topNode.firstChild; node; node = node.nextSibling) {
		const from = offset + node.from, to = offset + node.to, raw = source.slice(from, to);
		if (/^(?:ATX|Setext)Heading[1-6]$/u.test(node.name)) {
			const lineEnd = source.indexOf('\n', to);
			const proseFrom = lineEnd < 0 ? source.length : lineEnd + 1;
			sections.push({ headingFrom: from, headingTo: to, proseFrom, to: source.length, level: Number(node.name.slice(-1)), heading: raw, markerId: null, markerFrom: null });
		} else if (node.name === 'CommentBlock' && raw.startsWith(`<!-- ${prefix}`)) {
			const match = pattern.exec(raw.replace(/(?:\r?\n|\r)$/u, ''));
			const lineFrom = source.lastIndexOf('\n', from - 1) + 1;
			if (!match || !historyId(match[1], markerKind) || lineFrom !== from) issues.push({ from, reason: 'malformed-marker' });
			else markers.push({ id: match[1], from, next: to + (source.slice(to, to + 2) === '\r\n' ? 2 : source[to] === '\n' ? 1 : 0) });
		}
	}
	const seen = new Set<string>();
	for (const marker of markers) {
		if (seen.has(marker.id)) issues.push({ from: marker.from, markerId: marker.id, reason: 'duplicate-marker' }); seen.add(marker.id);
		const section = sections.find(candidate => candidate.headingFrom === marker.next);
		if (!section || section.markerId) issues.push({ from: marker.from, markerId: marker.id, reason: 'detached-marker' });
		else { section.markerId = marker.id; section.markerFrom = marker.from; }
	}
	for (let index = 0; index < sections.length - 1; index++) sections[index]!.to = sections[index + 1]!.markerFrom ?? sections[index + 1]!.headingFrom;
	for (const item of items) if (item.kind === 'section' && !sections.some(section => section.markerId === item.markerId))
		issues.push({ from: -1, markerId: item.markerId, reason: 'missing-marker' });
	return { sections, issues };
}
/** Exact insertion only. No heading/body/YAML normalization and no inferred correspondence. */
export function buildHistorySectionMarker(source: string, headingFrom: number, expectedHeading: string, markerId: string): SafeLoreEdit {
	requireHistory(historyId(markerId, 'section'), 'Invalid section marker ID.');
	const parsed = parseHistorySections(source);
	requireHistory(!parsed.issues.length && !parsed.sections.some(section => section.markerId === markerId), 'Repair section markers before enabling history.');
	const section = parsed.sections.find(candidate => candidate.headingFrom === headingFrom);
	requireHistory(section && section.heading === expectedHeading && !section.markerId, 'The heading changed or is already tracked.');
	const text = `<!-- saga-history-section: ${markerId} -->${source.includes('\r\n') ? '\r\n' : '\n'}`;
	return { content: source.slice(0, headingFrom) + text + source.slice(headingFrom), edit: { from: headingFrom, to: headingFrom, text } };
}
export function validateHistoricalSectionProse(prose: string): void {
	const parsed = parseHistorySections(prose, [], true);
	requireHistory(!parsed.sections.length && !parsed.issues.length && !/<!--\s*saga-history-section:/u.test(prose), 'Edit structural headings and markers in the native note, then reconcile history.');
}
