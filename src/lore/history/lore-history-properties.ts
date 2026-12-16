import { loreDetailProperties, compatiblePropertyValue } from '../details/lore-details-properties';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import { historyFieldKey, historicalPropertyKind, requireHistory, type HistoryItem, type ItemValue } from './lore-history-model';
import type { LoreTypeCatalog } from '../types/lore-type-identity';
import { HISTORY_RESERVED_KEYS } from './lore-history-model';

/** Reserved collisions survive normalization; refuse use until the owner repairs the catalog. */
export function assertHistoryCatalog(catalog: LoreTypeCatalog): void {
	const claimed = [...Object.values(catalog.loreTypeProperties ?? {}), ...Object.values(catalog.loreAssociatedProperties ?? {}).flat().map(property => property.key)];
	requireHistory(!claimed.some(key => HISTORY_RESERVED_KEYS.some(reserved => historyFieldKey(key) === reserved)), 'A configured Lore property claims a reserved History/Event key. Repair the catalog and review note values first.');
}
export function historyPropertyInventory(source: string, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry = new Map()) {
	assertHistoryCatalog(catalog);
	const associated = new Set(Object.values(catalog.loreAssociatedProperties ?? {}).flat().map(property => historyFieldKey(property.key)));
	return loreDetailProperties(source, registry).map(reading => {
		const kind = historicalPropertyKind(reading.key, associated);
		const eligible = kind !== null && reading.editable && reading.type !== 'unsupported' && (kind !== 'population' || reading.type === 'number');
		return { ...reading, eligibilityKind: kind, eligible };
	});
}
/** Presence is read before value; empty/null/list/false/zero are never collapsed. */
export function readHistoryProperty(source: string, item: Extract<HistoryItem, { kind: 'property' }>, catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry) {
	const inventory = historyPropertyInventory(source, catalog, registry), reading = inventory.find(property => historyFieldKey(property.key) === item.canonicalKey);
	if (!reading) return { value: { presence: 'absent' } as ItemValue, sourceKey: item.storedKey, rawYaml: '' };
	requireHistory(reading.eligible && reading.eligibilityKind === item.eligibilityKind && reading.type === item.valueType && compatiblePropertyValue(item.valueType, reading.value), 'Historical property shape/type/eligibility changed; review before capture.');
	return { value: { presence: 'present', type: item.valueType, value: reading.value } as ItemValue, sourceKey: reading.key, rawYaml: reading.raw };
}
