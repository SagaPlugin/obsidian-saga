import { HISTORY_PROPERTY, HISTORY_RESERVED_KEYS, historyActiveState, type HistoryDocument, type HistoryItem, type HistoryState, type ItemValue } from '../history/lore-history-model';
import type { HistoryItemResolution, HistoryResolution } from '../history/lore-history-resolver';
import type { HistoryChronology } from '../history/lore-history-chronology';
import { historyNavigationStops, historyStateNavigation, type HistoryNavigationStop } from '../history/lore-history-navigation';
import type { TemplatePropertyType } from '../creation/lore-template';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import type { LoreApplicability } from '../lore-model';

/**
 * Lore explorer's pure model: its Base file, schema-independent property discovery and classification, value
 * formatting, filters and sorting, and the chronology derivations of its Chronology tab. No Obsidian runtime use,
 * so `tests/lore-explorer.test.mjs` exercises it directly. Every historical value comes from the existing resolver;
 * nothing here orders, dates or fills in history on its own.
 */

export const LORE_EXPLORER_BASE_FILE = 'Lore explorer.base';
/** The Series explorer's Base, at the Series Planning root beside `Series statistics.base`. */
export const SERIES_LORE_EXPLORER_BASE_FILE = 'Series lore explorer.base';
/** Saga's registered Bases view type; with Saga disabled, the file's native table view still works. */
export const LORE_EXPLORER_VIEW = 'saga-lore-explorer';
/** View config key holding the visible-property choices (a native Bases view setting, never note data). */
export const LORE_EXPLORER_PROPERTIES_KEY = 'sagaLoreProperties';
/** View-config key binding the view to its Series (the key the other Series Bases use); else `sagaProject` binds a project. */
export const LORE_EXPLORER_SERIES_KEY = 'sagaSeries';
/** Cards stay compact: at most this many properties per card, whatever the table shows. */
export const LORE_CARD_PROPERTY_LIMIT = 6;

const quoted = (value: string) => JSON.stringify(value);

/**
 * Every Markdown note; the view intersects the query with the active project's Lore index, so a user-added filter
 * narrows the explorer without a second note-selection authority. No Lore root path is written into the file (a
 * root rename or Series transition would leave it stale). The native "Lore notes" table is the Saga-disabled
 * fallback, limited by its own view filter to notes carrying Saga's Lore type or applicability property.
 */
export function buildLoreExplorerBase(projectId: string, projectKey: string): string {
	return loreExplorerBase(projectKey, projectId);
}

/** The Series explorer's Base: the same query and fallback, bound to its Series rather than the active project. */
export function buildSeriesLoreExplorerBase(seriesId: string): string {
	return loreExplorerBase(LORE_EXPLORER_SERIES_KEY, seriesId);
}

function loreExplorerBase(key: string, id: string): string {
	return [
		'filters:',
		'  and:',
		`    - ${quoted('file.ext == "md"')}`,
		'views:',
		`  - type: ${LORE_EXPLORER_VIEW}`,
		'    name: Lore explorer',
		`    ${key}: ${quoted(id)}`,
		'  - type: table',
		'    name: Lore notes',
		'    filters:',
		'      or:',
		`        - ${quoted('file.hasProperty("saga-type")')}`,
		`        - ${quoted('file.hasProperty("saga-books")')}`,
		'    order:',
		'      - file.name',
		'      - saga-type',
		'    sort:',
		'      - property: file.path',
		'        direction: ASC',
		'',
	].join('\n');
}

/** Any direct child of that name, in any case and of any kind, blocks creation. */
export function loreExplorerBaseTaken(childNames: readonly string[], fileName = LORE_EXPLORER_BASE_FILE): boolean {
	const key = fileName.toLocaleLowerCase();
	return childNames.some(name => name.toLocaleLowerCase() === key);
}

// ── Properties ──────────────────────────────────────────────────────────────

export const propertyKey = (key: string): string => key.normalize('NFKC').trim().replace(/\s+/gu, ' ').toLocaleLowerCase();
export const propertyColumnId = (key: string): string => `p:${propertyKey(key)}`;

/**
 * `ordinary`: user-created properties. `associated`: a configured Lore-type associated property (its configured
 * label). `location`: Geography's Kind/Parent/Population. `saga`: another `saga-*` key that is not one of Saga's
 * operational fields (for example a removed associated property whose values remain on notes); offered, never shown
 * by default. Operational metadata is available only when explicitly requested by the column chooser.
 */
export type LorePropertyKind = 'ordinary' | 'associated' | 'location' | 'saga' | 'internal';

const LOCATION_LABELS: Readonly<Record<string, string>> = {
	'saga-location-kind': 'Location kind', 'saga-location-parent': 'Parent location', 'saga-location-population': 'Population',
};
/** Saga's operational Lore/scene/History metadata: applicability, type identity, images, History/Event IDs, scene fields. */
const INTERNAL_PROPERTIES: ReadonlySet<string> = new Set([
	'saga-books', 'saga-type', 'saga-lore', 'saga-lore-images', 'saga-lore-active-image', ...HISTORY_RESERVED_KEYS,
	'saga-summary', 'saga-pov', 'saga-characters', 'saga-locations', 'saga-scene-id', 'saga-scene-type', 'saga-scene-goal',
	'saga-scene-conflict', 'saga-scene-outcome', 'saga-scene-plotlines', 'saga-scene-threads', 'saga-scene-tension',
]);
const INTERNAL_PREFIX = /^saga-(?:timeline|project|series|map|travel|plotline|thread|scene|calendar)(?:-|$)/u;

export interface LorePropertyContext {
	/** Configured associated properties: normalized key → configured label. */
	associated: ReadonlyMap<string, string>;
	/** Each Lore type's scene-assignment property (scene metadata, never Lore content). */
	sceneProperties: ReadonlySet<string>;
}

/** The presentation class and label of one frontmatter key, or null for Saga's operational metadata. */
export function lorePropertyKind(key: string, context: LorePropertyContext, includeInternal = false): { kind: LorePropertyKind; label: string } | null {
	const normalized = propertyKey(key);
	if (!normalized) return null;
	const associated = context.associated.get(normalized);
	if (associated) return { kind: 'associated', label: associated };
	if (LOCATION_LABELS[normalized]) return { kind: 'location', label: LOCATION_LABELS[normalized] };
	if (!normalized.startsWith('saga-')) return { kind: 'ordinary', label: key.trim() };
	if (INTERNAL_PROPERTIES.has(normalized) || INTERNAL_PREFIX.test(normalized) || context.sceneProperties.has(normalized))
		return includeInternal ? { kind: 'internal', label: key.trim() } : null;
	return { kind: 'saga', label: key.trim() };
}

/** One frontmatter value as read by the shared Lore Details reader: its registry/inferred type and raw YAML. */
export interface LorePropertyValue { key: string; type: TemplatePropertyType; value: unknown; raw: string }

export interface LorePropertyColumn { id: string; label: string; kind: LorePropertyKind; count: number; types: readonly TemplatePropertyType[] }

/**
 * A project explorer classifies against its book (`applies`/`other`); a Series explorer against the Series
 * (`series` for `saga-books: []`, `books` for notes listing member books), independent of the active book.
 */
export type LoreScopeClass = 'applies' | 'other' | 'series' | 'books' | 'unclassified' | 'correction';
export const LORE_SCOPE_LABELS: Readonly<Record<LoreScopeClass, string>> = {
	applies: 'Applies to this book', other: 'Other books only', series: 'Series-wide', books: 'Specific books',
	unclassified: 'Unclassified', correction: 'Needs correction',
};
/** Applicability choices in filter order, per explorer kind. */
export const LORE_SCOPES: Readonly<Record<'project' | 'series', readonly LoreScopeClass[]>> = {
	project: ['applies', 'unclassified', 'other', 'correction'],
	series: ['series', 'books', 'unclassified', 'correction'],
};

/** Applicability exactly as the Lore index classified it; unclassified is never treated as applying to the book. */
export function loreScopeClass(applicability: LoreApplicability): LoreScopeClass {
	if (applicability.applicable) return 'applies';
	if (applicability.kind === 'unclassified') return 'unclassified';
	if (applicability.kind === 'other-book') return 'other';
	return 'correction';
}

/**
 * The Series classification of the same index reading. Explicit `[]` is Series-wide; remaining valid member IDs
 * make a note book-specific (a stale entry's message still shows); missing is Unclassified, never "every book".
 */
export function seriesLoreScopeClass(applicability: LoreApplicability): LoreScopeClass {
	if (applicability.kind === 'series-wide') return 'series';
	if (applicability.kind === 'unclassified') return 'unclassified';
	return applicability.validIds.length ? 'books' : 'correction';
}

/** Whether a note applies to one member book: Series-wide or listing it. Unclassified notes apply to none. */
export const loreAppliesToBook = (note: Pick<LoreExplorerNote, 'seriesWide' | 'books'>, book: string): boolean => note.seriesWide || note.books.includes(book);

/** Applicability as read text: Series-wide, the member books in Series order, or the classification label. */
export function loreApplicabilityText(note: Pick<LoreExplorerNote, 'scope' | 'books'>, members: readonly { id: string; name: string }[]): string {
	if (note.scope !== 'books' || !members.length) return LORE_SCOPE_LABELS[note.scope];
	const names = members.filter(member => note.books.includes(member.id)).map(member => member.name);
	return names.length ? names.join(', ') : LORE_SCOPE_LABELS[note.scope];
}

export interface LoreExplorerNote {
	path: string;
	title: string;
	aliases: readonly string[];
	/** Filter key: `type:<catalog label>`, `unclassified`, or `unknown:<raw saga-type>` for a type outside the catalog. */
	typeKey: string;
	typeLabel: string;
	scope: LoreScopeClass;
	scopeMessage: string | null;
	/** Explicit `saga-books: []` in a Series Lore root. */
	seriesWide: boolean;
	/** Valid member project IDs the note lists (the index's `validIds`); empty when Series-wide or unclassified. */
	books: readonly string[];
	/** All properties by column id, in the note's own order; internal fields require explicit display. */
	properties: ReadonlyMap<string, LorePropertyValue>;
	/** Frontmatter that the shared reader refuses (malformed YAML); shown, never guessed around. */
	propertyError: string | null;
	historyId: string | null;
	/** The note's image association as stored (`saga-lore-images` / active image); the view resolves files at draw time. */
	images: { paths: readonly string[]; active: string | null } | null;
}

/** Discovered columns over the given notes, in first-seen note order with associated/Location fields first. */
export function discoverLoreColumns(notes: readonly LoreExplorerNote[], context: LorePropertyContext): LorePropertyColumn[] {
	const columns = new Map<string, { label: string; kind: LorePropertyKind; count: number; types: Set<TemplatePropertyType>; first: number }>();
	let order = 0;
	for (const note of notes) for (const [id, property] of note.properties) {
		let column = columns.get(id);
		if (!column) {
			const kind = lorePropertyKind(property.key, context, true);
			if (!kind) continue;
			column = { ...kind, count: 0, types: new Set(), first: order++ }; columns.set(id, column);
		}
		column.count++; column.types.add(property.type);
	}
	const rank: Record<LorePropertyKind, number> = { associated: 0, location: 1, ordinary: 2, saga: 3, internal: 4 };
	return [...columns].sort(([, a], [, b]) => rank[a.kind] - rank[b.kind] || a.first - b.first)
		.map(([id, column]) => ({ id, label: column.label, kind: column.kind, count: column.count, types: [...column.types] }));
}

/**
 * Default columns when the user has made no choice for this type selection: associated and Location fields, then
 * the most widely used ordinary properties. One type shows up to six; a combined selection shows four, so a mixed
 * overview never turns every discovered property into a column. Unconfigured Saga fields are never default.
 */
export function defaultLoreColumns(columns: readonly LorePropertyColumn[], singleType: boolean): string[] {
	const limit = singleType ? 6 : 4;
	const semantic = columns.filter(column => column.kind === 'associated' || column.kind === 'location');
	const ordinary = columns.filter(column => column.kind === 'ordinary').sort((a, b) => b.count - a.count);
	return [...semantic, ...ordinary].slice(0, limit).map(column => column.id);
}

/** Visible-property choices, keyed by the type selection they were made for (`*` = all types). */
export type LorePropertyChoices = Readonly<Record<string, readonly string[]>>;
export const typeSelectionKey = (types: readonly string[]): string => types.length ? [...types].sort().join('|') : '*';

export function parsePropertyChoices(value: unknown): Record<string, string[]> {
	const result: Record<string, string[]> = {};
	if (!value || typeof value !== 'object' || Array.isArray(value)) return result;
	for (const [key, ids] of Object.entries(value as Record<string, unknown>))
		if (Array.isArray(ids)) result[key] = ids.filter((id): id is string => typeof id === 'string');
	return result;
}

/** The visible columns: the stored choice for this selection (only ids still discovered), else the defaults. */
export function visibleLoreColumns(columns: readonly LorePropertyColumn[], choices: LorePropertyChoices, types: readonly string[]): string[] {
	const stored = choices[typeSelectionKey(types)];
	if (!stored) return defaultLoreColumns(columns, types.length === 1);
	const known = new Set(columns.map(column => column.id));
	return stored.filter(id => known.has(id));
}

// ── Values ──────────────────────────────────────────────────────────────────

const WIKILINK = /^\[\[([^\]|#]*)(#[^\]|]*)?(?:\|([^\]]*))?\]\]$/u;
/** A whole-value wikilink: its target and display text, else null. */
export function wikilinkOf(text: string): { target: string; label: string } | null {
	const match = WIKILINK.exec(text.trim());
	if (!match || !match[1]) return null;
	return { target: match[1], label: match[3]?.trim() || match[1].split('/').pop()! };
}

/** Plain display text of a value: lists joined, links by their label, booleans as Yes/No. Empty values stay ''. */
export function loreValueText(value: unknown): string {
	if (value === null || value === undefined) return '';
	if (Array.isArray(value)) return value.map(loreValueText).filter(Boolean).join(', ');
	if (typeof value === 'boolean') return value ? 'Yes' : 'No';
	if (typeof value === 'number') return Number.isFinite(value) ? value.toLocaleString() : String(value);
	if (typeof value === 'string') return wikilinkOf(value)?.label ?? value;
	try { return JSON.stringify(value) ?? ''; } catch { return ''; }
}

/** Historical ItemValue text; absent, null, empty text and empty list stay distinct and explicit. */
export function historyValueText(value: ItemValue | null): string {
	if (!value) return 'No confirmed value';
	if (value.presence === 'absent') return 'Absent';
	if (value.value === null) return 'Empty';
	if (Array.isArray(value.value) && !value.value.length) return 'Empty list';
	if (value.value === '') return 'Empty text';
	return loreValueText(value.value);
}

const collator = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
export const emptyLoreValue = (value: LorePropertyValue | undefined): boolean =>
	!value || value.value === null || value.value === undefined || value.value === '' || Array.isArray(value.value) && !value.value.length;
/** Present values only: numbers compare numerically, everything else as display text. */
function comparePresent(a: LorePropertyValue, b: LorePropertyValue): number {
	if (typeof a.value === 'number' && typeof b.value === 'number') return a.value - b.value;
	return collator.compare(loreValueText(a.value), loreValueText(b.value));
}

/** `column` is `name`, `type` or a property column id. */
export type LoreSort = { column: string; direction: 1 | -1 };
export function sortLoreNotes(notes: readonly LoreExplorerNote[], sort: LoreSort): LoreExplorerNote[] {
	const byName = (a: LoreExplorerNote, b: LoreExplorerNote) => collator.compare(a.title, b.title) || a.path.localeCompare(b.path);
	return [...notes].sort((a, b) => {
		if (sort.column === 'name') return sort.direction * byName(a, b);
		if (sort.column === 'type') return sort.direction * collator.compare(a.typeLabel, b.typeLabel) || byName(a, b);
		// Missing and empty values sort last in either direction.
		const pa = a.properties.get(sort.column), pb = b.properties.get(sort.column), ea = emptyLoreValue(pa), eb = emptyLoreValue(pb);
		if (ea || eb) return ea === eb ? byName(a, b) : ea ? 1 : -1;
		return sort.direction * comparePresent(pa!, pb!) || byName(a, b);
	});
}

export interface LoreFilter { types: readonly string[]; scopes: readonly LoreScopeClass[]; search: string; book?: string | null }
/** Type, applicability, member book (Series) and search (name, aliases and the visible properties' display text). */
export function filterLoreNotes(notes: readonly LoreExplorerNote[], filter: LoreFilter, visible: readonly string[]): LoreExplorerNote[] {
	const query = filter.search.trim().toLocaleLowerCase();
	const types = new Set(filter.types), scopes = new Set(filter.scopes);
	return notes.filter(note => {
		if (types.size && !types.has(note.typeKey)) return false;
		if (scopes.size && !scopes.has(note.scope)) return false;
		if (filter.book && !loreAppliesToBook(note, filter.book)) return false;
		if (!query) return true;
		const haystack = [note.title, ...note.aliases, ...visible.map(id => loreValueText(note.properties.get(id)?.value))].join('\n').toLocaleLowerCase();
		return haystack.includes(query);
	});
}

export interface LoreTypeOption { key: string; label: string; count: number; configured: boolean }
/** The catalog's types in catalog order (with zero counts kept), Unclassified, then any type outside the catalog. */
export function loreTypeOptions(notes: readonly LoreExplorerNote[], catalogTypes: readonly string[]): LoreTypeOption[] {
	const counts = new Map<string, { label: string; count: number }>();
	for (const note of notes) {
		const entry = counts.get(note.typeKey) ?? { label: note.typeLabel, count: 0 };
		entry.count++; counts.set(note.typeKey, entry);
	}
	const configured = catalogTypes.map(label => ({ key: `type:${label}`, label, count: counts.get(`type:${label}`)?.count ?? 0, configured: true }));
	const known = new Set([...configured.map(option => option.key), 'unclassified']);
	const unknown = [...counts].filter(([key]) => !known.has(key)).map(([key, entry]) => ({ key, label: entry.label, count: entry.count, configured: false }))
		.sort((a, b) => collator.compare(a.label, b.label));
	return [...configured, { key: 'unclassified', label: 'Unclassified', count: counts.get('unclassified')?.count ?? 0, configured: true }, ...unknown];
}

/** Whether a note has an explicit History association (its `saga-lore-history-id`); read from the note, not the archive. */
export function historyIdOf(properties: readonly LorePropertyValue[]): string | null {
	const value = properties.find(property => propertyKey(property.key) === HISTORY_PROPERTY)?.value;
	return typeof value === 'string' && value.trim() ? value.trim() : null;
}

// ── Chronology ──────────────────────────────────────────────────────────────

/** One item's certainty as presented; `persistent` is the ordinary note's current content, not a historical fact. */
export type LoreCertainty = HistoryItemResolution['certainty'] | 'persistent';
export const LORE_CERTAINTY_LABELS: Readonly<Record<LoreCertainty | 'none' | 'untracked', string>> = {
	confirmed: 'Confirmed', 'last-confirmed': 'Last confirmed', unresolved: 'Unresolved', repair: 'Needs repair',
	persistent: 'Persistent', none: 'No history', untracked: 'Not tracked',
};
export const itemCertainty = (item: HistoryItemResolution): LoreCertainty => item.persistent ? 'persistent' : item.certainty;

/** A note's overall reading at one point: the weakest of its historical items; Persistent items don't count. */
export function noteCertainty(items: readonly HistoryItemResolution[]): HistoryItemResolution['certainty'] | 'none' {
	const historical = items.filter(item => !item.persistent);
	if (!historical.length) return 'none';
	for (const level of ['repair', 'unresolved', 'last-confirmed'] as const) if (historical.some(item => item.certainty === level)) return level;
	return 'confirmed';
}

export interface LoreStateEntry { state: HistoryState; number: number; label: string; current: boolean }
export interface LoreStateGroup { stop: HistoryNavigationStop; index: number; states: LoreStateEntry[] }
export interface LoreStateTimeline {
	stops: HistoryNavigationStop[];
	/** States with a stop on this axis, by stop order; several states at one stop have no established order. */
	positioned: LoreStateGroup[];
	/** Assigned states this axis can't place (Scene/Chapter on World time, missing targets, undated Events). */
	unpositioned: LoreStateEntry[];
	unassigned: LoreStateEntry[];
	baseline: LoreStateEntry | null;
}

/** Saved states numbered by capture (the History surface's "State n"); capture order is not story order. */
export function loreStateEntries(document: HistoryDocument): LoreStateEntry[] {
	const active = historyActiveState(document)?.id;
	let number = 0;
	return document.states.map(state => {
		const label = state.kind === 'baseline' ? 'Initial state' : `State ${++number}`;
		return { state, number: state.kind === 'baseline' ? 0 : number, label, current: state.id === active };
	});
}

/** Places each saved state on the History slider's own stops; never orders states that share a stop. */
export function loreStateTimeline(document: HistoryDocument, chronology: HistoryChronology | null, mode: TimelineMode): LoreStateTimeline {
	const stops = historyNavigationStops(chronology, mode);
	const index = new Map(stops.map((stop, i) => [stop.key, i]));
	const groups = new Map<number, LoreStateGroup>();
	const result: LoreStateTimeline = { stops, positioned: [], unpositioned: [], unassigned: [], baseline: null };
	for (const entry of loreStateEntries(document)) {
		if (entry.state.kind === 'baseline') { result.baseline = entry; continue; }
		if (entry.state.anchor.kind === 'unanchored') { result.unassigned.push(entry); continue; }
		const navigation = historyStateNavigation(entry.state, chronology, mode);
		const at = navigation && navigation.mode === mode ? index.get(navigation.stop.key) : undefined;
		if (at === undefined) { result.unpositioned.push(entry); continue; }
		const group = groups.get(at) ?? { stop: stops[at]!, index: at, states: [] };
		group.states.push(entry); groups.set(at, group);
	}
	result.positioned = [...groups.values()].sort((a, b) => a.index - b.index);
	return result;
}

export interface LoreComparisonItem {
	itemId: string;
	before: ItemValue | null;
	after: ItemValue | null;
	/** The two saved values differ (a fact about the records, not a claim about story order). */
	differs: boolean;
	/** A confirmed change: see `loreStateComparison`. */
	confirmed: boolean;
	/** Persistent at either state: both read the current note, so nothing historical is compared. */
	persistent: boolean;
}

/** One side of a comparison: the state's saved record and the resolution at its own stop (null without a stop). */
export interface LoreComparisonSide { stateId: string; record: HistoryResolution; at: HistoryResolution | null }

/**
 * Compares two saved states item by item, reading only the resolver. A difference is a **confirmed change** only when
 * `ordered` (the earlier state's stop precedes the later one's), both readings at those stops are Confirmed and
 * established by their own state, and the typed values differ. The undated Initial state and unpositioned states have
 * no stop reading, so their differences are never confirmed changes.
 */
export function loreStateComparison(from: LoreComparisonSide, to: LoreComparisonSide, ordered: boolean): LoreComparisonItem[] {
	const establishes = (side: LoreComparisonSide, itemId: string) => {
		const item = side.at?.items.find(entry => entry.itemId === itemId);
		return !!item && !item.persistent && item.certainty === 'confirmed' && item.establishing.some(state => state.id === side.stateId);
	};
	const ids = [...new Set([...to.record.items.map(item => item.itemId), ...from.record.items.map(item => item.itemId)])];
	return ids.map(itemId => {
		const before = from.record.items.find(item => item.itemId === itemId), after = to.record.items.find(item => item.itemId === itemId);
		const persistent = !!before?.persistent || !!after?.persistent;
		const differs = !persistent && JSON.stringify(before?.value ?? null) !== JSON.stringify(after?.value ?? null);
		return { itemId, before: before?.value ?? null, after: after?.value ?? null, differs, persistent,
			confirmed: differs && ordered && establishes(from, itemId) && establishes(to, itemId) };
	});
}

/**
 * Compare's field identity, stable across notes so a choice survives Previous/Next: a property by its normalized key
 * (the table's column ID), a section by its readable heading. Several sections sharing a heading share the key.
 */
export const loreFieldKey = (item: HistoryItem): string =>
	item.kind === 'property' ? propertyColumnId(item.storedKey) : `s:${propertyKey(headingLabel(item.lastHeading))}`;

/**
 * The certainty of one state's saved value, read from the resolver at that state's own stop (`side.at`), never a new
 * interpretation. Confirmed (or Last confirmed / Needs repair) only when that reading is established by this very
 * state; a reading established by other states leaves this record Unresolved there. A Persistent record or reading
 * reads the current note. Null without a stop on this axis (the Initial state, unpositioned or unassigned states) or
 * when the item has no reading: the saved record stands alone, with no certainty claim.
 */
export function loreStateItemCertainty(side: LoreComparisonSide, itemId: string): { certainty: LoreCertainty; reason: string } | null {
	const record = side.record.items.find(item => item.itemId === itemId);
	if (record?.persistent) return { certainty: 'persistent', reason: record.reason };
	const reading = side.at?.items.find(item => item.itemId === itemId);
	if (!record || !reading) return null;
	if (reading.persistent) return { certainty: 'persistent', reason: reading.reason };
	if (reading.certainty === 'repair' || reading.establishing.some(state => state.id === side.stateId)) return { certainty: reading.certainty, reason: reading.reason };
	return { certainty: 'unresolved', reason: `At this state’s position History does not read this state’s value. ${reading.reason}`.trim() };
}

/** A heading line as readable text: ATX markers and closing hashes removed, Setext underline dropped. */
export const headingLabel = (heading: string): string =>
	(heading.split(/\r?\n/u)[0] ?? '').replace(/^\s{0,3}#{1,6}\s+/u, '').replace(/\s+#+\s*$/u, '').trim();

export type LoreProseBlock = { kind: 'same'; text: string } | { kind: 'removed'; before: string } | { kind: 'added'; after: string }
	| { kind: 'changed'; before: string; after: string };

const proseBlocks = (markdown: string) => markdown.replace(/<!--\s*saga-history-section:[^>]*-->/gu, '')
	.split(/\r?\n[ \t]*\r?\n/u).map(block => block.trim()).filter(Boolean);

/** Longest-common-subsequence edit script; null when the inputs are too large to diff cheaply. */
function editScript<T>(a: readonly T[], b: readonly T[], limit: number): ('same' | 'removed' | 'added')[] | null {
	if (a.length * b.length > limit) return null;
	const table = Array.from({ length: a.length + 1 }, () => new Uint32Array(b.length + 1));
	for (let i = a.length - 1; i >= 0; i--) for (let j = b.length - 1; j >= 0; j--)
		table[i]![j] = a[i] === b[j] ? table[i + 1]![j + 1]! + 1 : Math.max(table[i + 1]![j]!, table[i]![j + 1]!);
	const ops: ('same' | 'removed' | 'added')[] = [];
	let i = 0, j = 0;
	while (i < a.length || j < b.length) {
		if (i < a.length && j < b.length && a[i] === b[j]) { ops.push('same'); i++; j++; }
		else if (j < b.length && (i >= a.length || table[i]![j + 1]! >= table[i + 1]![j]!)) { ops.push('added'); j++; }
		else { ops.push('removed'); i++; }
	}
	return ops;
}

/**
 * Paragraph-level comparison of two Markdown values, for rendering both sides as formatted prose. Unchanged
 * paragraphs are shared; a removed paragraph followed by an added one is paired as `changed`.
 */
export function diffProse(before: string, after: string): LoreProseBlock[] {
	const a = proseBlocks(before), b = proseBlocks(after);
	const ops = editScript(a, b, 250_000);
	if (!ops) return a.join('\n\n') === b.join('\n\n') ? [{ kind: 'same', text: after }] : [{ kind: 'changed', before, after }];
	const result: LoreProseBlock[] = [];
	let i = 0, j = 0, removed: string[] = [], added: string[] = [];
	const flush = () => {
		const pairs = Math.min(removed.length, added.length);
		for (let k = 0; k < pairs; k++) result.push({ kind: 'changed', before: removed[k]!, after: added[k]! });
		for (const text of removed.slice(pairs)) result.push({ kind: 'removed', before: text });
		for (const text of added.slice(pairs)) result.push({ kind: 'added', after: text });
		removed = []; added = [];
	};
	for (const op of ops) {
		if (op === 'same') { flush(); result.push({ kind: 'same', text: b[j]! }); i++; j++; }
		else if (op === 'removed') removed.push(a[i++]!);
		else added.push(b[j++]!);
	}
	flush();
	return result;
}

/** Plain single-line prose can carry word marks without disturbing Markdown syntax; anything else can't. */
const plainProse = (text: string) => !/[\n`[\]<>|$\\*_~=]/u.test(text) && !/^\s*(?:[-+>#]|\d+[.)])/u.test(text);

/**
 * Wraps the words that differ between two changed paragraphs in `<mark>` elements (rendered by Obsidian as inline
 * HTML), so the formatted prose shows exactly what changed. Null when either paragraph has Markdown syntax that a
 * mark could break; the caller then highlights the whole paragraph.
 */
export function markWordChanges(before: string, after: string): { before: string; after: string } | null {
	if (!plainProse(before) || !plainProse(after)) return null;
	const a = before.split(/(\s+)/u).filter(Boolean), b = after.split(/(\s+)/u).filter(Boolean);
	const ops = editScript(a, b, 160_000);
	if (!ops) return null;
	const sides: { token: string; changed: boolean }[][] = [[], []];
	let i = 0, j = 0;
	for (const op of ops) {
		if (op === 'same') { sides[0]!.push({ token: a[i++]!, changed: false }); sides[1]!.push({ token: b[j++]!, changed: false }); }
		else if (op === 'removed') sides[0]!.push({ token: a[i++]!, changed: true });
		else sides[1]!.push({ token: b[j++]!, changed: true });
	}
	const render = (tokens: { token: string; changed: boolean }[], cls: string) => {
		const space = tokens.map(entry => /^\s+$/u.test(entry.token));
		// Whitespace joins a marked run only between two changed words.
		const before = new Array<boolean>(tokens.length), after = new Array<boolean>(tokens.length);
		for (let k = 0, last = false; k < tokens.length; k++) { before[k] = last; if (!space[k]) last = tokens[k]!.changed; }
		for (let k = tokens.length - 1, next = false; k >= 0; k--) { after[k] = next; if (!space[k]) next = tokens[k]!.changed; }
		const flags = tokens.map((entry, k) => space[k] ? before[k]! && after[k]! : entry.changed);
		let out = '', open = false;
		tokens.forEach((entry, k) => {
			if (flags[k] && !open) { out += `<mark class="${cls}">`; open = true; }
			if (!flags[k] && open) { out += '</mark>'; open = false; }
			out += entry.token;
		});
		return open ? `${out}</mark>` : out;
	};
	return { before: render(sides[0]!, 'saga-le-diff-removed'), after: render(sides[1]!, 'saga-le-diff-added') };
}

/** Text excerpt of section Markdown for compact reading; the full content stays available. */
export function sectionExcerpt(markdown: string, limit = 220): { text: string; truncated: boolean } {
	const text = markdown.replace(/<!--[\s\S]*?-->/gu, '').replace(/\s+/gu, ' ').trim();
	return text.length > limit ? { text: `${text.slice(0, limit).replace(/\s+\S*$/u, '')}…`, truncated: true } : { text, truncated: false };
}
