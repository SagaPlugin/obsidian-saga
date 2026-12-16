import { getFrontMatterInfo } from 'obsidian';
import { historyFieldKey, newHistoryId, requireHistory, type HistoryDocument, type HistoryItem } from '../lore-history-model';
import { historyPropertyInventory, readHistoryProperty } from '../lore-history-properties';
import { parseHistorySections, type HistorySection } from '../lore-history-sections';
import type { HistoryItemAddition, HistoryMaterialization, HistoryOperation } from './lore-history-operations';
import type { LoreTypeCatalog } from '../../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../../types/lore-property-types';
import { buildHistoryAssociation } from '../storage/lore-history-storage';

/** Shared overview model; template controls have their own persistence boundary. */
export type HistoryConfigurationMode = 'note' | 'template';
export interface HistoryConfigurationFocus { from?: number; propertyKey?: string; historical?: boolean; expectedSource: string; }
export interface HistoryConfigurationRow {
	key: string; group: 'Sections' | 'Properties'; label: string; context: string; preview: string;
	depth: number; historical: boolean; locked: string; item: HistoryItem | null; section?: HistorySection;
}
export function historyConfigurationOverview(mode: HistoryConfigurationMode, source: string, document: HistoryDocument | null,
	catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry) {
	requireHistory(mode === 'note' || !document, 'Template defaults cannot address a live Lore archive.');
	return { mode, title: mode === 'note' ? 'Configure history' : 'Configure history defaults',
		description: mode === 'note' ? 'This Lore note' : 'Defaults for new Lore notes', rows: historyConfigurationInventory(source, document, catalog, registry) };
}
export function historyConfigurationInventory(source: string, document: HistoryDocument | null, catalog: LoreTypeCatalog,
	registry: LorePropertyTypeRegistry): HistoryConfigurationRow[] {
	const parsed = parseHistorySections(source, document?.items), rows: HistoryConfigurationRow[] = [];
	const first = parsed.sections[0], info = getFrontMatterInfo(source);
	rows.push({ key: 'introduction', group: 'Sections', label: 'Introduction', context: 'Unheaded prose', preview: source.slice(info.contentStart, first?.markerFrom ?? first?.headingFrom ?? source.length).trim().slice(0, 120), depth: 0, historical: false, locked: 'The introduction stays Persistent.', item: null });
	const ancestors: HistorySection[] = [];
	for (const section of parsed.sections) {
		while (ancestors.length && ancestors.at(-1)!.level >= section.level) ancestors.pop();
		const existing = document?.items.find(item => item.kind === 'section' && item.markerId === section.markerId);
		const item: HistoryItem = existing ?? { kind: 'section', id: newHistoryId('item'), markerId: newHistoryId('section'), enabled: true, lastHeading: section.heading, lastPlacement: { headingFrom: section.headingFrom, level: section.level } };
		rows.push({ key: `section:${section.headingFrom}`, group: 'Sections', label: section.heading.replace(/^#+\s*|\r?\n[=-]+\r?$/gu, '').trim(),
			context: `${ancestors.map(parent => parent.heading.replace(/\r?\n/gu, ' ')).join(' › ')} · Line ${source.slice(0, section.headingFrom).split('\n').length}`,
			preview: source.slice(section.proseFrom, section.to).trim().slice(0, 120), depth: section.level, historical: existing?.enabled ?? false,
			locked: parsed.issues.some(issue => issue.reason !== 'missing-marker') || section.markerId && !existing ? 'Section markers need explicit repair in the note.' : '', item, section });
		ancestors.push(section);
	}
	for (const property of historyPropertyInventory(source, catalog, registry)) {
		const existing = document?.items.find(item => item.kind === 'property' && item.canonicalKey === historyFieldKey(property.key));
		const item: HistoryItem | null = existing ?? (property.eligible && property.type !== 'unsupported' && property.eligibilityKind
			? { kind: 'property', id: newHistoryId('item'), enabled: true, canonicalKey: historyFieldKey(property.key), storedKey: property.key, valueType: property.type, eligibilityKind: property.eligibilityKind } : null);
		rows.push({ key: `property:${historyFieldKey(property.key)}`, group: 'Properties', label: property.key, context: property.type,
			preview: property.raw.trim().slice(0, 120), depth: 0, historical: existing?.enabled ?? false,
			locked: !property.eligibilityKind ? 'Structural identity, ownership or asset: always Persistent.' : !property.eligible ? 'Unsupported YAML shape or type. Repair in native Properties.' : existing?.kind === 'property' && (existing.valueType !== property.type || existing.eligibilityKind !== property.eligibilityKind) ? 'Type or eligibility changed; review the retained item before rebinding.' : '', item });
	}
	return rows;
}

/** Proven correspondence only: an existing marker, or exact complete capture bytes.
 * Similar titles/positions never grant correspondence to an older capture. */
export function historyAutomaticMappings(row: HistoryConfigurationRow, source: string, document: HistoryDocument | null,
	catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry): Record<string, HistoryMaterialization> {
	if (!document) return { initial: { kind: 'capture', captureId: 'initial', ...(row.section ? { section: { headingFrom: row.section.headingFrom, expectedHeading: row.section.heading } } : {}) } };
	const mappings: Record<string, HistoryMaterialization> = {};
	const withoutMarkers = (text: string) => {
		const sections = parseHistorySections(text);
		if (sections.issues.length) return null;
		const ranges = sections.sections.filter(section => section.markerFrom !== null).map(section => ({ from: section.markerFrom!, to: section.headingFrom }));
		const offset = (position: number) => position - ranges.filter(range => range.to <= position).reduce((sum, range) => sum + range.to - range.from, 0);
		let content = text; for (const range of [...ranges].reverse()) content = content.slice(0, range.from) + content.slice(range.to);
		return { content, offset };
	};
	const live = withoutMarkers(source);
	for (const state of document.states) {
		const capture = document.recoveryCaptures.find(capture => capture.id === state.recoveryCaptureId);
		if (!capture) continue;
		if (row.item?.kind === 'property') {
			try { readHistoryProperty(capture.exactFullMarkdown, row.item, catalog, registry); mappings[state.id] = { kind: 'capture', captureId: capture.id }; } catch { /* This interval needs a reviewed typed value. */ }
			continue;
		}
		const sections = parseHistorySections(capture.exactFullMarkdown);
		const associated = buildHistoryAssociation(capture.exactFullMarkdown, document.historyId)?.content ?? capture.exactFullMarkdown;
		const retained = withoutMarkers(associated), raw = withoutMarkers(capture.exactFullMarkdown);
		// Association insertion changes the prefix length; compare exact complete
		// normalized sources, then translate offsets through those known edits.
		const prefixDelta = associated.length - capture.exactFullMarkdown.length;
		const selected = row.section?.markerId ? sections.sections.find(section => section.markerId === row.section!.markerId)
			: live && retained && raw && live.content === retained.content ? sections.sections.find(section => raw.offset(section.headingFrom) + prefixDelta === live.offset(row.section!.headingFrom)) : null;
		if (selected && !sections.issues.length) mappings[state.id] = { kind: 'capture', captureId: capture.id, section: { headingFrom: selected.headingFrom, expectedHeading: selected.heading } };
	}
	return mappings;
}
export function historyConfigurationOperation(rows: readonly HistoryConfigurationRow[], choices: ReadonlyMap<string, boolean>, document: HistoryDocument | null,
	mappings: ReadonlyMap<string, Record<string, HistoryMaterialization>>, fromCurrent = false): HistoryOperation {
	const additions: HistoryItemAddition[] = [], enablement: { itemId: string; enabled: boolean }[] = [];
	for (const row of rows) {
		const selected = choices.get(row.key) ?? row.historical;
		if (selected === row.historical) continue;
		requireHistory(!row.locked && row.item, `${row.label}: ${row.locked || 'Unavailable item.'}`);
		if (document?.items.some(item => item.id === row.item!.id)) enablement.push({ itemId: row.item.id, enabled: selected });
		else if (selected) additions.push({ item: row.item, ...(row.section && !row.section.markerId ? { section: { headingFrom: row.section.headingFrom, expectedHeading: row.section.heading } } : {}), mappings: mappings.get(row.key) ?? {} });
	}
	return { kind: 'configure', additions, enablement, finishSetup: true, ...(fromCurrent ? { fromCurrent: true } : {}) };
}

export function historyIncludeSubsections(rows: readonly HistoryConfigurationRow[], parent: HistoryConfigurationRow): HistoryConfigurationRow[] {
	const result: HistoryConfigurationRow[] = [];
	for (let index = rows.indexOf(parent) + 1; index < rows.length; index++) {
		const row = rows[index]!;
		if (row.group !== 'Sections' || row.depth <= parent.depth) break;
		if (!row.locked) result.push(row);
	}
	return result;
}
