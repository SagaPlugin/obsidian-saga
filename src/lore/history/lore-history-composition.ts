import { getFrontMatterInfo } from 'obsidian';
import type { HistoryDocument, HistoryItem, ItemValue } from './lore-history-model';
import { historyFieldKey } from './lore-history-model';
import { parseHistorySections } from './lore-history-sections';
import { historyPropertyInventory } from './lore-history-properties';
import type { HistoryItemResolution, HistoryResolution } from './lore-history-resolver';
import type { LoreTypeCatalog } from '../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import { compatiblePropertyValue } from '../details/lore-details-properties';

export interface HistoryComposedUnit {
	key: string; heading: string; markdown: string; sourcePath: string; item: HistoryItem | null;
	resolution: HistoryItemResolution | null; detached: boolean; value: ItemValue | null; from: number;
}
export function historyValueLabel(value: ItemValue | null): string {
	if (!value) return 'No confirmed value';
	if (value.presence === 'absent') return 'Absent';
	if (value.value === null) return 'Null';
	if (value.value === '') return 'Empty text';
	if (Array.isArray(value.value)) return value.value.length ? value.value.join('\n') : 'Empty list';
	return String(value.value);
}
/** Current skeleton/persistent prose plus addressed historical units. Never a native
 * document: missing/absent/uncertain values have explicit presentation metadata. */
export function composeHistory(source: string, path: string, document: HistoryDocument, result: HistoryResolution,
	catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry): HistoryComposedUnit[] {
	return prepareHistoryComposition(source, path, document, catalog, registry)(result);
}
export function prepareHistoryComposition(source: string, path: string, document: HistoryDocument | null,
	catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry): (result: HistoryResolution) => HistoryComposedUnit[] {
	const items = document?.items ?? [];
	const parsed = parseHistorySections(source, items), properties = historyPropertyInventory(source, catalog, registry);
	const sectionsByMarker = new Map(items.filter(item => item.kind === 'section').map(item => [item.kind === 'section' ? item.markerId : '', item]));
	const propertiesByKey = new Map(items.filter(item => item.kind === 'property').map(item => [item.kind === 'property' ? item.canonicalKey : '', item]));
	const cells = new Map((document?.values ?? []).map(cell => [cell.id, cell]));
	return result => {
	const units: HistoryComposedUnit[] = [], used = new Set<string>();
	const resolutions = new Map(result.items.map(item => [item.itemId, item]));
	const resolve = (item: HistoryItem) => resolutions.get(item.id) ?? null;
	const historical = (item: HistoryItem | undefined) => item && (item.enabled || resolve(item) && !resolve(item)?.persistent) ? item : null;
	const sourcePath = (resolution: HistoryItemResolution | null) => {
		const cell = cells.get(resolution?.provenance.find(p => p.source === 'frozen')?.valueId ?? '');
		return cell?.sourcePath ?? path;
	};
	for (const property of properties) {
		const item = historical(propertiesByKey.get(historyFieldKey(property.key)));
		const resolution = item ? resolve(item) : null; if (item) used.add(item.id);
		const persistentValue: ItemValue | null = property.type !== 'unsupported' && compatiblePropertyValue(property.type, property.value)
			? { presence: 'present', type: property.type, value: property.value as Extract<ItemValue, { presence: 'present' }>['value'] } : null;
		units.push({ key: `property:${property.key}`, heading: property.key, markdown: '', sourcePath: sourcePath(resolution), item, resolution, detached: false, value: item ? resolution?.value ?? null : persistentValue, from: 0 });
		if (!item && !persistentValue) units.at(-1)!.markdown = JSON.stringify(property.value) ?? property.raw;
	}
	const start = getFrontMatterInfo(source).contentStart, first = parsed.sections[0];
	units.push({ key: 'introduction', heading: '', markdown: source.slice(start, first?.markerFrom ?? first?.headingFrom ?? source.length), sourcePath: path, item: null, resolution: null, detached: false, value: null, from: start });
	for (const section of parsed.sections) {
		const item = historical(sectionsByMarker.get(section.markerId ?? ''));
		const resolution = item ? resolve(item) : null; if (item) used.add(item.id);
		const unsafe = item && parsed.issues.some(issue => !issue.markerId || issue.markerId === section.markerId);
		const value = unsafe ? null : resolution?.value ?? null;
		units.push({ key: item?.id ?? `section:${section.headingFrom}`, heading: section.heading, markdown: item ? value?.presence === 'present' ? String(value.value) : '' : source.slice(section.proseFrom, section.to), sourcePath: sourcePath(resolution), item, resolution, detached: false, value, from: section.headingFrom });
	}
	for (const item of items.filter(item => !used.has(item.id) && (item.enabled || resolve(item)) && !resolve(item)?.persistent)) {
		const resolution = resolve(item), value = resolution?.value ?? null;
		units.push({ key: item.id, heading: item.kind === 'section' ? item.lastHeading : item.storedKey, markdown: item.kind === 'section' && value?.presence === 'present' ? String(value.value) : '', sourcePath: sourcePath(resolution), item, resolution, detached: item.kind === 'section', value, from: -1 });
	}
	return units;
	};
}
