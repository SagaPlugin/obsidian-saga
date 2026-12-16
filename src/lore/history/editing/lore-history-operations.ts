import { getFrontMatterInfo, type TFile } from 'obsidian';
import { isMap, isScalar, parseDocument } from 'yaml';
import { configuredPathKey } from '../../../core/projects';
import { historyActiveState, historicalPropertyKind, historyDigest, historyFieldKey, historyId, historyPath, newHistoryId, requireHistory, sameHistoryOwner, validateHistoryAnchor, validateHistoryDocument, validateItemValue,
	type HistoryAnchor, type HistoryDocument, type HistoryItem, type ItemValue } from '../lore-history-model';
import { historyBoundaryOrder, positionHistoryAnchor, type HistoryChronology } from '../lore-history-chronology';
import { prepareHistoryResolver } from '../lore-history-resolver';
import { buildHistoryAssociation, inspectHistoryAssociation, type HistorySnapshot, type LoreHistoryStorage } from '../storage/lore-history-storage';
import { buildHistorySectionMarker, parseHistorySections, validateHistoricalSectionProse } from '../lore-history-sections';
import { assertHistoryCatalog, readHistoryProperty, historyPropertyInventory } from '../lore-history-properties';
import type { HistoryOwnerScope } from '../storage/lore-history-owner';
import type { LoreApplicabilityPreparation } from '../../lore-preparation';
import type { LoreTypeCatalog } from '../../types/lore-type-identity';
import type { LorePropertyTypeRegistry } from '../../types/lore-property-types';
import type { HistoryJournal } from '../storage/lore-history-transaction';
import { deleteHistoryState, historyStateAfterDeletion, restoreHistoryState } from './lore-history-restore';

/** Correspondence is explicit, including intentional absence. Heading offsets are
 * selections inside a retained exact capture, never title/ordinal matching. */
export type HistoryMaterialization = { kind: 'reviewed'; value: ItemValue; sourcePath: string }
	| { kind: 'capture'; captureId: string; section?: { headingFrom: number; expectedHeading: string } };
export interface HistoryItemAddition {
	item: HistoryItem;
	section?: { headingFrom: number; expectedHeading: string };
	/** Required for every existing state, even disabled items and the live phase.
	 * On a new archive use the single key "initial" (captureId "initial" selects
	 * its freshly retained baseline); there are no unknown preexisting values. */
	mappings: Record<string, HistoryMaterialization>;
}
export type HistoryOperation =
	/** Normal authoring: seal the preceding editing state and begin the next. */
	{ kind: 'save-state' }
	| { kind: 'new-state'; anchor: HistoryAnchor; seedStateId?: string; advanceUnanchored?: boolean }
	| { kind: 'checkpoint'; anchor: HistoryAnchor }
	| { kind: 'edit'; stateId: string; itemId: string; expectedValueId: string; value: ItemValue }
	| { kind: 'delete-state'; expectedState: import('../lore-history-model').HistoryState; expectedRevision?: number; expectedSource?: string }
	| { kind: 'reset-initial'; expectedState: import('../lore-history-model').HistoryState; expectedRevision: number }
	| { kind: 'reassign'; stateId: string; expectedAnchor: HistoryAnchor; anchor: HistoryAnchor; recordKind?: 'transition' | 'checkpoint' }
	| { kind: 'repair-item'; itemId: string; section?: { headingFrom: number; expectedHeading: string }; propertyKey?: string }
	| { kind: 'configure'; additions: HistoryItemAddition[]; enablement: { itemId: string; enabled: boolean }[]; finishSetup: boolean; fromCurrent?: boolean };
export interface HistoryOperationInput {
	owner: HistoryOwnerScope; path: string; source: string; document: HistoryDocument | null;
	chronology: HistoryChronology; catalog: LoreTypeCatalog; registry?: LorePropertyTypeRegistry;
	operation: HistoryOperation; operationId: string; now: string;
}
export interface HistoryOperationProposal {
	document: HistoryDocument; noteAfter: string; stateId: string | null;
	disposition: 'live' | 'historical' | 'checkpoint' | 'edited' | 'configured' | 'reassigned';
	action: HistoryJournal['action']; explanation: string;
}

/** Independent of resolver array order and timestamps. Null comparisons, ties,
 * floating records and contrary axes all prevent automatic live promotion. */
export function historyCanPromote(document: HistoryDocument, anchor: HistoryAnchor, chronology: HistoryChronology): boolean {
	if (anchor.kind === 'unanchored') return false;
	const target = (['world', 'manuscript'] as const).map(mode => ({ mode, position: positionHistoryAnchor(anchor, chronology, mode) }));
	if (!target.some(axis => axis.position.boundary) || target.some(axis => axis.position.repair)) return false;
	return document.states.filter(state => state.kind !== 'baseline').every(state => {
		let compared = false;
		for (const { mode, position } of target) {
			const prior = positionHistoryAnchor(state.anchor, chronology, mode);
			if (prior.repair) return false;
			if (!position.boundary || !prior.boundary) continue;
			compared = true;
			if (historyBoundaryOrder(position.boundary, prior.boundary, mode) !== 1) return false;
		}
		return compared;
	});
}

function sameBoundary(a: HistoryAnchor, b: HistoryAnchor): boolean {
	if (a.kind === 'unanchored' || b.kind === 'unanchored' || a.kind !== b.kind) return false;
	if (a.projectId !== b.projectId || a.side !== b.side) return false;
	return a.kind === 'event' && b.kind === 'event' ? a.eventId === b.eventId
		: a.kind === 'scene' && b.kind === 'scene' ? a.sceneId === b.sceneId
		: a.kind === 'chapter' && b.kind === 'chapter' && a.relativeFolderPath === b.relativeFolderPath;
}
function usableAnchor(anchor: HistoryAnchor, chronology: HistoryChronology): void {
	validateHistoryAnchor(anchor);
	if (anchor.kind === 'unanchored') return;
	const project = chronology.projects.find(project => project.id === anchor.projectId);
	requireHistory(project, 'Anchor project is unavailable.');
	if (anchor.kind === 'chapter') {
		const folder = `${project.root === '/' ? '' : `${project.root}/`}${anchor.relativeFolderPath}`;
		requireHistory(project.manuscript.chapters.some(chapter => chapter.folder === folder) || project.chapterFolders?.includes(folder), 'Chapter anchor is missing; refresh or reassign it.');
	}
	else requireHistory((anchor.kind === 'event' ? project.eventIds : project.sceneIds).has(anchor.kind === 'event' ? anchor.eventId : anchor.sceneId), 'Anchor identity is missing; refresh or reassign it.');
	for (const mode of ['world', 'manuscript'] as const) requireHistory(!positionHistoryAnchor(anchor, chronology, mode).repair, 'Anchor source needs repair.');
}
function captureSource(source: string): void {
	// Preserve unsupported ordinary fields exactly, but never call malformed or
	// conflicting YAML a complete authoritative capture, even with zero items.
	const info = getFrontMatterInfo(source);
	inspectHistoryAssociation(source);
	if (!info.exists) return;
	const yaml = parseDocument(source.slice(info.from, info.to), { uniqueKeys: true });
	requireHistory(!yaml.errors.length && (!yaml.contents || isMap(yaml.contents)), 'Malformed capture YAML.');
	const keys = new Set<string>();
	if (isMap(yaml.contents)) for (const pair of yaml.contents.items) {
		requireHistory(isScalar(pair.key) && typeof pair.key.value === 'string', 'Unsupported capture YAML key.');
		const key = historyFieldKey(pair.key.value); requireHistory(!keys.has(key), 'Conflicting normalized capture YAML keys.'); keys.add(key);
	}
}

/** Pure preparation: never mutates the document, a frozen resolver result or the
 * live note. The caller retains the proposal/draft if application fails. */
export async function prepareHistoryOperation(input: HistoryOperationInput): Promise<HistoryOperationProposal | null> {
	const { owner, path, source, chronology, catalog, operationId, now } = input, registry = input.registry ?? new Map();
	// Reuse the accepted capture/phase primitive without chronology promotion or
	// side/seed UI. Other operations keep their accepted diagnostic behavior.
	const op = input.operation.kind === 'save-state' ? { kind: 'new-state' as const, anchor: { kind: 'unanchored' as const }, advanceUnanchored: true } : input.operation;
	requireHistory(historyId(operationId, 'operation') && sameHistoryOwner(owner, chronology.owner), 'Invalid operation/chronology owner.');
	assertHistoryCatalog(catalog);
	const root = configuredPathKey(owner.loreRoot), relativePath = path.slice(root.length + (owner.loreRoot === '/' ? 0 : 1));
	requireHistory(historyPath(relativePath) && path === `${root ? `${root}/` : ''}${relativePath}`, 'Foreign operation note.');
	if (!input.document && op.kind === 'configure' && !op.additions.some(addition => addition.item.enabled)) return null;
	requireHistory(input.document || op.kind === 'new-state' || op.kind === 'checkpoint' || op.kind === 'configure', 'Initialize history before editing records.');
	let noteAfter = source;
	const initial = !input.document;
	const doc: HistoryDocument = input.document ? structuredClone(input.document) : {
		kind: 'saga-lore-history', schemaVersion: 1, historyId: newHistoryId('history'), owner: { kind: owner.kind, id: owner.id }, loreLocator: { relativePath },
		revision: 1, lastOperationId: operationId, setup: 'unclassified', items: [], recoveryCaptures: [], values: [], states: [], livePhase: { stateId: newHistoryId('state'), predecessorStateId: null },
	};
	if (input.document) {
		validateHistoryDocument(input.document, owner);
		requireHistory(doc.loreLocator.relativePath === relativePath && inspectHistoryAssociation(source) === doc.historyId, 'Lore/history target changed.');
		requireHistory(doc.lastOperationId !== operationId && !doc.states.some(state => state.operationId === operationId), 'Operation already belongs to this archive; inspect its receipt.');
		doc.revision++; doc.lastOperationId = operationId;
	} else {
		requireHistory(inspectHistoryAssociation(source) === null, 'An existing association cannot be initialized again.');
	}
	const capture = async (purpose: 'initial' | 'deferred-setup'): Promise<string> => {
		captureSource(source);
		const id = newHistoryId('capture');
		doc.recoveryCaptures.push({ id, purpose, sourcePath: path, exactFullMarkdown: source, sourceDigest: await historyDigest(source), capturedAt: now }); return id;
	};
	if (initial) doc.states.push({ id: doc.livePhase.stateId, kind: 'baseline', anchor: { kind: 'unanchored' }, values: {}, recoveryCaptureId: await capture('initial'), operationId, authoredAt: now });
	const cell = (item: HistoryItem, value: ItemValue, sourcePath: string, metadata: { rawYaml?: string; sourceKey?: string } = {}): string => {
		validateItemValue(value, item.kind === 'section' ? 'markdown' : item.valueType);
		if (item.kind === 'section' && value.presence === 'present') validateHistoricalSectionProse(String(value.value));
		const id = newHistoryId('value'); doc.values.push({ id, itemId: item.id, value: structuredClone(value), sourcePath, ...metadata }); return id;
	};
	const live = () => doc.states.find(state => state.id === doc.livePhase.stateId)!;
	const readLiveProperty = (content: string, item: Extract<HistoryItem, { kind: 'property' }>) => {
		const associated = new Set(Object.values(catalog.loreAssociatedProperties ?? {}).flat().map(property => historyFieldKey(property.key)));
		requireHistory(historicalPropertyKind(item.storedKey, associated) === item.eligibilityKind, 'Live property eligibility changed; review before capture.');
		return readHistoryProperty(content, item, catalog, registry);
	};
	const capturedMap = (retainedValues = (input.operation.kind === 'save-state' ? historyActiveState(doc) ?? live() : live()).values): Record<string, string> => {
		captureSource(source);
		const sections = parseHistorySections(source, doc.items);
		requireHistory(!sections.issues.some(issue => issue.reason !== 'missing-marker' || doc.items.some(item => item.kind === 'section' && item.enabled && item.markerId === issue.markerId)), 'Repair section structure before capturing.');
		const values = { ...retainedValues };
		for (const item of doc.items.filter(item => item.enabled)) {
			if (item.kind === 'section') {
				const section = sections.sections.find(section => section.markerId === item.markerId); requireHistory(section, 'Tracked section is detached; capture refused.');
				values[item.id] = cell(item, { presence: 'present', type: 'markdown', value: source.slice(section.proseFrom, section.to) }, path);
			} else { const reading = readLiveProperty(source, item); values[item.id] = cell(item, reading.value, path, { rawYaml: reading.rawYaml, sourceKey: reading.sourceKey }); }
		}
		return values;
	};
	const unique = (anchor: HistoryAnchor, except?: string) => {
		const found = doc.states.find(state => state.id !== except && sameBoundary(state.anchor, anchor));
		requireHistory(!found, `Boundary already has a record (${found?.id}); inspect/edit it instead.`);
	};
	let stateId: string | null = null, disposition: HistoryOperationProposal['disposition'], explanation = '';
	if (op.kind === 'repair-item') {
		const item = doc.items.find(item => item.id === op.itemId); requireHistory(item, 'Retained item disappeared.');
		if (item.kind === 'section') {
			requireHistory(op.section && !op.propertyKey && !parseHistorySections(source).sections.some(section => section.markerId === item.markerId), 'Reattach only a detached section to an explicitly selected unmarked heading.');
			noteAfter = buildHistorySectionMarker(source, op.section.headingFrom, op.section.expectedHeading, item.markerId).content;
			const section = parseHistorySections(noteAfter).sections.find(section => section.markerId === item.markerId)!;
			item.lastHeading = section.heading; item.lastPlacement = { headingFrom: section.headingFrom, level: section.level };
		} else {
			requireHistory(op.propertyKey && !op.section, 'Choose an explicit property rebind.');
			const candidate = { ...item, canonicalKey: historyFieldKey(op.propertyKey), storedKey: op.propertyKey };
			readLiveProperty(source, candidate); requireHistory(historyPropertyInventory(source, catalog, registry).some(property => historyFieldKey(property.key) === candidate.canonicalKey), 'Choose an existing compatible property.');
			item.canonicalKey = candidate.canonicalKey; item.storedKey = candidate.storedKey;
		}
		disposition = 'configured'; explanation = 'Identity explicitly rebound; all historical values and state maps retained.';
	} else if (op.kind === 'configure') {
		const current = historyActiveState(doc) ?? live();
		if (op.fromCurrent) for (const state of doc.states) state.persistentItems ??= doc.items.filter(item => !item.enabled).map(item => item.id);
		// All live selections refer to the reviewed source, before any insertion.
		// Apply descending offsets so repeated/nested headings remain exact.
		for (const addition of [...op.additions].filter(addition => addition.item.kind === 'section' && addition.section).sort((a, b) => b.section!.headingFrom - a.section!.headingFrom)) {
			requireHistory(addition.item.kind === 'section', 'Expected a section item.');
			noteAfter = buildHistorySectionMarker(noteAfter, addition.section!.headingFrom, addition.section!.expectedHeading, addition.item.markerId).content;
		}
		for (const addition of op.additions) {
			const item = structuredClone(addition.item);
			const mappings = initial && Object.keys(addition.mappings).length === 1 && addition.mappings.initial
				? { [doc.states[0]!.id]: addition.mappings.initial } : addition.mappings;
			requireHistory(!doc.items.some(existing => existing.id === item.id), 'Use enablement to change an existing item.');
			requireHistory(op.fromCurrent || Object.keys(mappings).length === doc.states.length && doc.states.every(state => Object.prototype.hasOwnProperty.call(mappings, state.id)), 'Materialization requires an explicit mapping for every state.');
			if (item.kind === 'section') {
				requireHistory(parseHistorySections(noteAfter).sections.some(section => section.markerId === item.markerId), 'Select the exact live section or explicitly reattach its marker.');
			} else readLiveProperty(noteAfter, item);
			for (const state of doc.states) {
				if (op.fromCurrent) {
					// Complete maps still hold valid cells. This absent placeholder is
					// explicitly Persistent, never an assertion about unknown old prose.
					state.values[item.id] = cell(item, { presence: 'absent' }, path);
					state.persistentItems!.push(item.id);
					continue;
				}
				const mapping = mappings[state.id]!;
				if (mapping.kind === 'reviewed') {
					requireHistory(historyPath(mapping.sourcePath), 'Invalid reviewed value source.'); state.values[item.id] = cell(item, mapping.value, mapping.sourcePath);
				} else {
					const retained = doc.recoveryCaptures.find(capture => capture.id === (initial && mapping.captureId === 'initial' ? doc.states[0]!.recoveryCaptureId : mapping.captureId));
					requireHistory(retained && state.recoveryCaptureId === retained.id && await historyDigest(retained.exactFullMarkdown) === retained.sourceDigest, 'Choose this state’s complete retained capture or supply a reviewed value.');
					if (item.kind === 'section') {
						requireHistory(mapping.section, 'Select the historical heading occurrence explicitly.');
						const parsed = parseHistorySections(retained.exactFullMarkdown), selected = parsed.sections.find(section => section.headingFrom === mapping.section!.headingFrom && section.heading === mapping.section!.expectedHeading);
						requireHistory(!parsed.issues.length && selected, 'Retained section selection changed; no title matching is allowed.');
						state.values[item.id] = cell(item, { presence: 'present', type: 'markdown', value: retained.exactFullMarkdown.slice(selected.proseFrom, selected.to) }, retained.sourcePath);
					} else { const reading = readHistoryProperty(retained.exactFullMarkdown, item, catalog, registry); state.values[item.id] = cell(item, reading.value, retained.sourcePath, { rawYaml: reading.rawYaml, sourceKey: reading.sourceKey }); }
				}
			}
			doc.items.push(item);
		}
		const enabled = new Set<string>();
		for (const choice of op.enablement) { const item = doc.items.find(item => item.id === choice.itemId); requireHistory(item && !enabled.has(item.id), 'Unknown/duplicate item enablement.'); enabled.add(item.id); item.enabled = choice.enabled; }
		if (op.fromCurrent) {
			// Only the editing state's classification/value changes. Existing past
			// maps, immutable cells and complete recovery captures stay untouched.
			const changed = new Set([...op.additions.map(addition => addition.item.id), ...op.enablement.map(choice => choice.itemId)]);
			for (const item of doc.items.filter(item => changed.has(item.id))) {
				current.persistentItems = current.persistentItems!.filter(id => id !== item.id);
				if (!item.enabled) { current.persistentItems.push(item.id); continue; }
				if (item.kind === 'section') {
					const parsed = parseHistorySections(noteAfter, doc.items), section = parsed.sections.find(section => section.markerId === item.markerId);
					requireHistory(section && !parsed.issues.some(issue => !issue.markerId || issue.markerId === item.markerId), 'Repair the current section before enabling History.');
					current.values[item.id] = cell(item, { presence: 'present', type: 'markdown', value: noteAfter.slice(section.proseFrom, section.to) }, path);
				} else { const reading = readLiveProperty(noteAfter, item); current.values[item.id] = cell(item, reading.value, path, { rawYaml: reading.rawYaml, sourceKey: reading.sourceKey }); }
			}
		}
		if (op.finishSetup) doc.setup = 'classified';
		disposition = 'configured';
	} else if (op.kind === 'reset-initial') {
		const state = doc.states.find(state => state.id === op.expectedState.id);
		requireHistory(state?.kind === 'baseline' && input.document?.revision === op.expectedRevision && JSON.stringify(state) === JSON.stringify(op.expectedState), 'History changed. Reopen States before resetting the initial state.');
		state.values = capturedMap(state.values);
		state.persistentItems = doc.items.filter(item => !item.enabled).map(item => item.id);
		state.recoveryCaptureId = await capture('initial');
		state.operationId = operationId; state.authoredAt = now;
		stateId = state.id; disposition = 'edited'; explanation = 'Initial state reset from the current note; later states and recovery material retained.';
	} else if (op.kind === 'delete-state') {
		const state = doc.states.find(state => state.id === op.expectedState.id);
		requireHistory(state && state.kind !== 'baseline' && JSON.stringify(state) === JSON.stringify(op.expectedState), 'This saved state changed or is the initial state. Reopen States before deleting.');
		if (state.id === historyActiveState(doc)?.id) {
			requireHistory(input.document?.revision === op.expectedRevision && source === op.expectedSource, 'Current state or note changed. Reopen States and confirm the reversion before deleting.');
			captureSource(source);
			noteAfter = restoreHistoryState(source, doc, historyStateAfterDeletion(doc, state.id));
		}
		deleteHistoryState(doc, state.id);
		stateId = state.id; disposition = 'edited'; explanation = 'Saved state removed; deleting the current state reverts Historical fields to the latest remaining saved state.';
	} else if (op.kind === 'edit') {
		const state = doc.states.find(state => state.id === op.stateId), item = doc.items.find(item => item.id === op.itemId);
		requireHistory(state && item && state.values[item.id] === op.expectedValueId, 'Historical item/revision changed; retain the draft and reload.');
		requireHistory(!state.persistentItems?.includes(item.id), 'This field was Persistent at that state. Edit shared content in the ordinary note.');
		requireHistory(state.id !== doc.livePhase.stateId, 'Edit latest in the native note, or explicitly record a checkpoint.');
		const old = doc.values.find(value => value.id === op.expectedValueId)!;
		state.values[item.id] = cell(item, op.value, old.sourcePath, item.kind === 'property' ? { sourceKey: old.sourceKey } : {});
		stateId = state.id; disposition = 'edited';
	} else if (op.kind === 'reassign') {
		const state = doc.states.find(state => state.id === op.stateId);
		requireHistory(state && state.kind !== 'baseline' && JSON.stringify(state.anchor) === JSON.stringify(op.expectedAnchor), 'State anchor changed or is a baseline.');
		usableAnchor(op.anchor, chronology); unique(op.anchor, state.id);
		if (op.recordKind) { requireHistory(!(state.id === doc.livePhase.stateId && op.recordKind === 'checkpoint'), 'The live phase cannot be converted to a checkpoint.'); state.kind = op.recordKind; }
		state.anchor = structuredClone(op.anchor); stateId = state.id; disposition = 'reassigned';
		explanation = 'Values and live pointer retained; reassignment never promotes a phase.';
	} else {
		usableAnchor(op.anchor, chronology); unique(op.anchor);
		for (const state of doc.states.filter(state => state.kind !== 'baseline' && input.operation.kind !== 'save-state')) {
			try { usableAnchor(state.anchor, chronology); }
			catch { throw new Error('An existing anchor needs reassignment before creating states.'); }
		}
		const promote = op.kind === 'new-state' && (op.anchor.kind === 'unanchored' ? op.advanceUnanchored === true : historyCanPromote(doc, op.anchor, chronology));
		let values: Record<string, string>, recoveryCaptureId: string | null, persistentItems: string[] | undefined;
		if (op.kind === 'checkpoint' || promote) {
			if (doc.states.some(state => state.persistentItems)) persistentItems = doc.items.filter(item => !item.enabled).map(item => item.id);
			values = capturedMap(); recoveryCaptureId = initial ? doc.states[0]!.recoveryCaptureId
				: doc.setup === 'unclassified' || !doc.states.some(state => state.kind === 'transition') && promote ? await capture('deferred-setup') : null;
			if (promote) { const previous = input.operation.kind === 'save-state' ? historyActiveState(doc) : live(); if (previous) { previous.values = { ...values }; if (previous.persistentItems) previous.persistentItems = doc.items.filter(item => !item.enabled).map(item => item.id); if (recoveryCaptureId) previous.recoveryCaptureId = recoveryCaptureId; } }
		} else {
			let seed = op.seedStateId ? doc.states.find(state => state.id === op.seedStateId) : undefined;
			if (!seed) {
				requireHistory(!op.seedStateId && doc.items.length > 0 && op.anchor.kind !== 'unanchored', 'Choose an explicit historical seed; order is unconfirmed.');
				// Use the shared resolver, but never reinterpret today’s live buffer as
				// the preceding past. Its live provenance is rejected below.
				const all = structuredClone(doc); all.items.forEach(item => { item.enabled = true; });
				const frozenLive = new Map(all.items.map(item => [item.id, { value: all.values.find(cell => cell.id === live().values[item.id])!.value, reason: '' }]));
				const resolver = prepareHistoryResolver(all, chronology, frozenLive);
				const maps: Record<string, string>[] = [];
				for (const mode of ['world', 'manuscript'] as const) {
					if (!positionHistoryAnchor(op.anchor, chronology, mode).boundary) continue;
					const result = resolver.resolve(mode, { kind: 'boundary', anchor: op.anchor });
					requireHistory(!result.unpositioned.length && result.items.every(item => item.certainty !== 'repair' && item.certainty !== 'unresolved' && !item.pending.length && item.provenance.length === 1 && item.provenance[0]!.source === 'frozen'), 'Choose an explicit historical seed; preceding assertions are uncertain or live.');
					maps.push(Object.fromEntries(result.items.map(item => [item.itemId, item.provenance[0]!.valueId!])));
				}
				requireHistory(maps.length && maps.every(map => doc.items.every(item => map[item.id] === maps[0]![item.id])), 'Axes disagree; choose an explicit historical seed.');
				seed = doc.states.find(state => doc.items.every(item => state.values[item.id] === maps[0]![item.id]));
			}
			requireHistory(seed, 'Unknown historical seed.');
			values = { ...seed.values }; recoveryCaptureId = seed.recoveryCaptureId;
			persistentItems = seed.persistentItems ? [...seed.persistentItems] : undefined;
			requireHistory(doc.setup === 'classified' || recoveryCaptureId, 'Unclassified insertion needs a complete retained seed capture.');
		}
		const predecessor = input.operation.kind === 'save-state' ? historyActiveState(doc)?.id ?? doc.livePhase.stateId : doc.livePhase.stateId;
		stateId = newHistoryId('state');
		doc.states.push({ id: stateId, kind: op.kind === 'checkpoint' ? 'checkpoint' : 'transition', anchor: structuredClone(op.anchor), values: { ...values }, recoveryCaptureId, operationId, authoredAt: now,
			...(persistentItems ? { persistentItems } : {}) });
		if (promote) doc.livePhase = { stateId, predecessorStateId: predecessor };
		disposition = op.kind === 'checkpoint' ? 'checkpoint' : promote ? 'live' : 'historical';
		explanation = promote ? 'Preceding phase sealed; continue editing the latest native note.' : op.kind === 'checkpoint' ? 'Frozen assertion recorded; live phase unchanged.' : 'Independent historical interval; live note and successors unchanged.';
	}
	if (initial) noteAfter = buildHistoryAssociation(noteAfter, doc.historyId)!.content;
	validateHistoryDocument(doc, owner);
	return { document: doc, noteAfter, stateId, disposition, action: initial ? 'initialize' : op.kind === 'repair-item' ? 'configure' : op.kind, explanation };
}

export interface HistoryOperationAuthority { chronology: HistoryChronology; current: () => boolean; }
/** Explicit Event workflow uses the accepted capture/phase primitive, then assigns
 * that new editing state. Assignment never selects frozen values or promotes by date. */
export async function prepareEventHistoryState(input: Omit<HistoryOperationInput, 'operation'>, anchor: Extract<HistoryAnchor, { kind: 'event' }>): Promise<HistoryOperationProposal> {
	validateHistoryAnchor(anchor);
	requireHistory(!input.document?.states.some(state => state.anchor.kind === 'event' && state.anchor.projectId === anchor.projectId && state.anchor.eventId === anchor.eventId), 'This Lore already has a state at this Event. Edit or reassign that state explicitly.');
	const proposal = await prepareHistoryOperation({ ...input, operation: { kind: 'save-state' } });
	requireHistory(proposal?.stateId, 'Event state could not be prepared.');
	proposal.document.states.find(state => state.id === proposal.stateId)!.anchor = structuredClone(anchor);
	validateHistoryDocument(proposal.document, input.owner);
	return proposal;
}
export interface HistoryOperationDraft {
	readonly proposal: HistoryOperationProposal | null;
	/** Same draft/operation ID survives a rejection. Never rebuild on generic failure. */
	commit(): Promise<HistorySnapshot | null>;
}

/** Narrow application adapter. Uses the existing capture/flush, settled index,
 * storage owner queue, snapshot proof and durable recovery; no save listener. */
export class LoreHistoryOperations {
	constructor(private storage: LoreHistoryStorage, private preparation: LoreApplicabilityPreparation, private whenIdle: () => Promise<void>) {}
	async prepare(owner: HistoryOwnerScope, file: TFile, operation: HistoryOperation, authority: HistoryOperationAuthority,
		catalog: LoreTypeCatalog, registry: LorePropertyTypeRegistry = new Map(), expected?: { revision: number; source: string }): Promise<HistoryOperationDraft> {
		const request = structuredClone(operation);
		const path = file.path, current = () => authority.current() && file.path === path;
		requireHistory(current(), 'History target/chronology changed.');
		const capture = await this.preparation.captureForHistory(file, current);
		await this.whenIdle(); requireHistory(capture.valid() && current(), 'Capture changed while the Lore index settled.');
		const id = inspectHistoryAssociation(capture.content), snapshot = id ? await this.storage.read(owner, id) : null;
		if (!id) requireHistory(!(await this.storage.inventory(owner)).companions.some(companion => companion.lorePath === path), 'A retained history already belongs to this note. Reconnect it explicitly instead of initializing another archive.');
		requireHistory(capture.valid() && current() && (!expected || expected.source === capture.content && expected.revision === (snapshot?.document.revision ?? 0)), 'Stale History draft; retain its values and reload.');
		const proposal = await prepareHistoryOperation({ owner, path, source: capture.content, document: snapshot?.document ?? null, chronology: authority.chronology, catalog, registry, operation: request,
			operationId: newHistoryId('operation'), now: new Date().toISOString() });
		requireHistory(capture.valid() && current(), 'History preparation changed.');
		// Keep private application bytes separate from caller-owned review data.
		const prepared = structuredClone(proposal);
		let inFlight: Promise<HistorySnapshot | null> | null = null, saved: HistorySnapshot | null = null;
		return { proposal, commit: () => {
			if (!prepared) return Promise.resolve(null);
			if (inFlight) return inFlight;
			inFlight = (async () => {
				if (saved) return structuredClone(saved);
				const records = await this.storage.transactions.records(owner.folder, owner);
				const record = records.find(entry => entry.record.operationId === prepared.document.lastOperationId)?.record;
				if (record) {
					requireHistory('receipt' in record && record.status === 'committed', 'This operation has retained recovery/rollback; inspect it before retrying.');
					const found = await this.storage.read(owner, prepared.document.historyId);
					requireHistory(JSON.stringify(found.document) === JSON.stringify(prepared.document), 'Committed operation differs from this draft; inspect its retained history.');
					saved = found; return structuredClone(found);
				}
				requireHistory(capture.valid() && current(), 'History draft is stale; its proposed values remain available.');
				saved = await this.storage.write(owner, snapshot, prepared.document, file, capture.content, prepared.noteAfter, current,
					{ action: prepared.action, allowDetachedSections: request.kind === 'edit' || request.kind === 'delete-state' || request.kind === 'reassign' || request.kind === 'repair-item' || request.kind === 'configure' && !request.additions.length && request.enablement.every(choice => !choice.enabled) });
				return structuredClone(saved);
			})().finally(() => { inFlight = null; });
			return inFlight;
		} };
	}
}
