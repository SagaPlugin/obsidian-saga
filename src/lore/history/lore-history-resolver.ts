import { historyActiveState, historyFieldKey, requireHistory, sameHistoryOwner, validateHistoryDocument, validateItemValue, type HistoryDocument, type HistoryState, type ItemValue } from './lore-history-model';
import { parseHistorySections } from './lore-history-sections';
import { historyPropertyInventory } from './lore-history-properties';
import { inspectHistoryAssociation } from './storage/lore-history-storage';
import type { LoreTypeCatalog } from '../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../types/lore-property-types';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import { historyBoundaryOrder, type HistoryChronology, type HistoryCursor } from './lore-history-chronology';
import { frontierCursor, frontierSelect, prepareFrontierAxis } from './lore-history-frontier';

export interface HistoryLiveValue { value: ItemValue | null; reason: string; }
export interface HistoryItemResolution {
	itemId: string; value: ItemValue | null;
	/** This interval predates tracking; its ordinary note content is shared. */
	persistent?: boolean;
	certainty: 'confirmed' | 'last-confirmed' | 'unresolved' | 'repair';
	establishing: readonly HistoryState[]; pending: readonly HistoryState[]; reason: string;
	/** Frozen cell identities remain distinct even when typed values agree. */
	provenance: { stateId: string; valueId: string | null; source: 'live' | 'frozen' }[];
}
export interface HistoryResolution {
	items: HistoryItemResolution[]; unpositioned: { state: HistoryState; reason: string; repair: boolean }[];
	latest: boolean; reason: string;
}

/** Parse once per authoritative source revision, never per slider step. Structural
 * repair is per item; missing/invalid live data is never a guessed historical value. */
export function readHistoryLiveValues(document: HistoryDocument, source: string, catalog: LoreTypeCatalog,
	registry: LorePropertyTypeRegistry = new Map()): Map<string, HistoryLiveValue> {
	requireHistory(inspectHistoryAssociation(source) === document.historyId, 'Live note/history identity mismatch.');
	const sections = parseHistorySections(source, document.items);
	let properties: ReturnType<typeof historyPropertyInventory> = [], propertyError = '';
	try { properties = historyPropertyInventory(source, catalog, registry); }
	catch (error) { propertyError = error instanceof Error ? error.message : 'Live properties require repair.'; }
	return new Map<string, HistoryLiveValue>(document.items.map((item): [string, HistoryLiveValue] => {
		try {
			if (item.kind === 'section') {
				requireHistory(!sections.issues.some(issue => !issue.markerId || issue.markerId === item.markerId), 'Section marker needs repair.');
				const section = sections.sections.find(section => section.markerId === item.markerId);
				requireHistory(section, 'Tracked section is detached.');
				return [item.id, { value: { presence: 'present', type: 'markdown', value: source.slice(section.proseFrom, section.to) }, reason: '' } satisfies HistoryLiveValue];
			}
			requireHistory(!propertyError, propertyError);
			const reading = properties.find(property => historyFieldKey(property.key) === item.canonicalKey);
			if (!reading) return [item.id, { value: { presence: 'absent' }, reason: '' } satisfies HistoryLiveValue];
			requireHistory(reading.eligible && reading.eligibilityKind === item.eligibilityKind && reading.type === item.valueType, 'Live property shape/type/eligibility needs repair.');
			const value: ItemValue = { presence: 'present', type: item.valueType, value: reading.value as Extract<ItemValue, { presence: 'present' }>['value'] };
			validateItemValue(value, item.valueType); return [item.id, { value, reason: '' }];
		} catch (error) { return [item.id, { value: null, reason: error instanceof Error ? error.message : 'Live item needs repair.' }]; }
	}));
}

function freezeSnapshot(value: unknown): void {
	if (!value || typeof value !== 'object' || Object.isFrozen(value)) return;
	if (value instanceof Map) for (const entry of value.values()) freezeSnapshot(entry);
	else for (const entry of Object.values(value)) freezeSnapshot(entry);
	Object.freeze(value);
}

/** Disposable, read-only snapshot. Recreate after document/live/source semantic
 * changes. Both axes, pair relations, cycles, floating peer groups, values and
 * steps are prepared once. Cursor calls have no document reader or storage handle. */
export function prepareHistoryResolver(document: HistoryDocument, chronology: HistoryChronology, live: ReadonlyMap<string, HistoryLiveValue>, policy: boolean | 'active' = false) {
	const frozenStates = policy !== false, activeMode = policy === 'active';
	validateHistoryDocument(document);
	requireHistory(sameHistoryOwner(document.owner, chronology.owner), 'Foreign history chronology owner.');
	// Detach caller-owned data: a prepared revision cannot silently change under a cursor.
	const doc = structuredClone(document), source = structuredClone(chronology), current = structuredClone(new Map(live));
	freezeSnapshot(doc); freezeSnapshot(source); freezeSnapshot(current);
	const activeId = activeMode ? historyActiveState(doc)?.id : null;
	const states = doc.states, baseline = states.findIndex(state => state.kind === 'baseline');
	const resolvedItems = doc.items.filter(item => item.enabled || activeMode && states.some(state => state.persistentItems !== undefined && !state.persistentItems.includes(item.id)));
	const cells = new Map(doc.values.map(cell => [cell.id, cell]));
	for (const item of doc.items) {
		const value = current.get(item.id)?.value;
		if (value) validateItemValue(value, item.kind === 'section' ? 'markdown' : item.valueType);
	}
	// The frontier and certainty rule is shared with relationship periods; History supplies no extra order.
	const anchors = states.map(state => state.anchor);
	const axes = new Map((['world', 'manuscript'] as const).map(mode => {
		const axis = prepareFrontierAxis(anchors, baseline, source, mode);
		freezeSnapshot(axis.steps);
		return [mode, axis] as const;
	}));
	const valueFor = (index: number, itemId: string): ItemValue => cells.get(states[index]!.values[itemId]!)!.value;
	return {
		steps: (mode: TimelineMode) => axes.get(mode)!.steps,
		resolve(mode: TimelineMode, cursor: HistoryCursor): HistoryResolution {
			const axis = axes.get(mode)!, { positioned } = axis;
			const unpositioned = states.flatMap((state, i) => i !== baseline && !positioned[i]!.boundary && !(frozenStates && state.anchor.kind === 'unanchored') ? [{ state, reason: positioned[i]!.reason, repair: positioned[i]!.repair }] : []);
			const frame = frontierCursor(axis, source, mode, cursor, baseline);
			const cursorPosition = frame.position, cursorBoundary = frame.boundary;
			const items = resolvedItems.map((item): HistoryItemResolution => {
				const liveValue = current.get(item.id), repair = !liveValue?.value;
				const isPersistent = (i: number) => states[i]!.persistentItems?.includes(item.id) === true;
				const isLive = (i: number) => isPersistent(i) || (activeMode ? states[i]!.id === activeId : !frozenStates && states[i]!.id === doc.livePhase.stateId) && !!positioned[i]!.boundary;
				const effectiveValue = (i: number) => isLive(i) ? liveValue?.value ?? null : valueFor(i, item.id);
				const finish = (selected: number[], uncertain: number[], reason: string): HistoryItemResolution => {
					const value = selected.length ? effectiveValue(selected[0]!) : null;
					const otherEvent = !frozenStates && cursorBoundary?.kind === 'event' && !selected.some(i => positioned[i]!.boundary?.kind === 'event' && historyBoundaryOrder(positioned[i]!.boundary, cursorBoundary, mode) === 0);
					const damaged = activeMode ? repair && selected.some(isLive) : repair;
					return { itemId: item.id, value, ...(selected.length && selected.every(isPersistent) ? { persistent: true } : {}), certainty: damaged ? 'repair' : !value ? 'unresolved' : uncertain.length || !activeMode && unpositioned.length || otherEvent ? 'last-confirmed' : 'confirmed',
						establishing: selected.map(i => states[i]!), pending: uncertain.map(i => states[i]!),
						reason: damaged ? liveValue?.reason || 'Current item is unavailable; repair its source.' : reason,
						provenance: selected.map(i => ({ stateId: states[i]!.id, valueId: isLive(i) ? null : states[i]!.values[item.id]!, source: isLive(i) ? 'live' : 'frozen' })) };
				};
				if (cursor.kind === 'latest') return { itemId: item.id, value: liveValue?.value ?? null, ...(!item.enabled ? { persistent: true } : {}), certainty: repair ? 'repair' : 'confirmed', establishing: [], pending: [],
					reason: repair ? liveValue?.reason || 'Live item is unavailable.' : 'Latest reads the current note outside chronology.',
					provenance: [{ stateId: doc.livePhase.stateId, valueId: null, source: 'live' }] };
				if (!frame.valid)
					return { ...finish([], [], cursorPosition?.reason || 'Invalid numeric cursor.'), certainty: cursorPosition?.repair ? 'repair' : 'unresolved' };
				const { selected, uncertain } = frontierSelect(axis, frame, i => JSON.stringify(effectiveValue(i)));
				return finish(selected, uncertain, uncertain.length ? selected.length ? 'Retaining the last confirmed value; later or incomparable assertions remain pending.' : 'No uniquely confirmed value; competing assertions remain pending.'
					: !activeMode && unpositioned.length ? 'Unpositioned records remain disclosed separately.' : 'Confirmed by the establishing assertion.');
			});
			return { items, unpositioned, latest: cursor.kind === 'latest', reason: cursorPosition && !cursorBoundary ? cursorPosition.reason
				: items.some(item => item.certainty === 'repair') ? 'Some items require repair.' : items.some(item => item.certainty !== 'confirmed') ? 'Some values remain uncertain; inspect item provenance.' : '' };
		},
	};
}
