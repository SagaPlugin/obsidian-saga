import { TFile, type App } from 'obsidian';
import { splitFrontmatter } from '../../analysis/analysis-cache';
import type { LoreLinkDocuments } from '../../lore/linking/lore-link-documents';
import { buildFrontmatterPropertyEdit, parseEditableFrontmatter } from '../../planning/scenes/planning-scene-fields';
import { validMarkdownTitle } from '../../shared/safe-file-create';
import { TIMELINE_CATEGORY_PROPERTY, validTimelineCategoryId } from '../timeline-categories';
import { parseTimelineDate } from '../timeline-view-model';
import { timelineDateRangeIssue } from './timeline-event';
import { readTravelAssignments, TIMELINE_TRAVEL_PROPERTY, type TravelAssignment } from '../timeline-travel';
import { readTransportation, TIMELINE_TRANSPORTATION_PROPERTY, type TransportationRecord } from '../timeline-transportation';
import { buildCalendarFactsEdit, type CustomDateFacts } from '../calendar/calendar-event-facts';

/**
 * Edits of one existing Timeline event note, for the Timeline Event Details panel. The note stays the only
 * authority: every change is one snapshot → transform → one guarded write through `LoreLinkDocuments` (the same
 * boundary Plot uses for scene properties), so an open native editor's buffer is edited rather than written
 * around, and a note that changed since the snapshot is refused. Values are written exactly like creation writes
 * them (`assembleTimelineEvent`); a malformed stored value is only ever replaced by an explicit new choice.
 */

/** The event properties, in note order, and their persisted keys. */
export const TIMELINE_EVENT_PROPERTIES = {
	date: 'Date', endDate: 'End date', time: 'Time', groupOrder: 'Group order', category: TIMELINE_CATEGORY_PROPERTY,
	scene: 'Scene', chapter: 'Chapter', characters: 'Characters', location: 'Location',
	travelRoutes: TIMELINE_TRAVEL_PROPERTY,
	transportation: TIMELINE_TRANSPORTATION_PROPERTY,
} as const;
export type TimelineEventField = keyof typeof TIMELINE_EVENT_PROPERTIES;

/** Property values as written: links are complete wikilinks, Date is the text as stated, '' / null / [] clear. */
export interface TimelineEventChanges {
	date?: string;
	/** A duration's End date as stated (`YYYY`, `YYYY-MM` or `YYYY-MM-DD`); '' clears it, leaving a moment. */
	endDate?: string;
	time?: string;
	groupOrder?: number | null;
	category?: string;
	scene?: string;
	chapter?: number | null;
	characters?: readonly string[];
	location?: string;
	travelRoutes?: readonly TravelAssignment[];
	/** An empty list removes the property. */
	transportation?: readonly TransportationRecord[];
	/** The custom date properties: set all four, or null to remove them (an explicit calendar change or conflict repair). */
	calendarFacts?: CustomDateFacts | null;
}

const FIELD_ORDER = Object.keys(TIMELINE_EVENT_PROPERTIES) as TimelineEventField[];
const DATE_TEXT = /^-?\d{1,6}(?:-\d{1,2}(?:-\d{1,2})?)?$/u;

/** A Date the Timeline can place at its stated precision: `YYYY`, `YYYY-MM` or `YYYY-MM-DD`. */
export function validTimelineEventDate(value: string): boolean {
	return DATE_TEXT.test(value) && parseTimelineDate(value) !== null;
}

export interface TimelineEventNote {
	/** Parsed frontmatter as stored (malformed values included, never normalized). */
	values: Record<string, unknown>;
	/** The note body with the document's own line endings. */
	body: string;
}

export function readTimelineEventNote(content: string): TimelineEventNote {
	return { values: parseEditableFrontmatter(content, 'Event').values, body: splitFrontmatter(content).body };
}

/** The key a property is stored under: the note's own spelling when it has exactly one, else the canonical key. */
function storedKey(values: Record<string, unknown>, key: string): string {
	const matches = Object.keys(values).filter(candidate => candidate.toLocaleLowerCase() === key.toLocaleLowerCase());
	return matches.length === 1 ? matches[0]! : key;
}

/** The raw stored value of one event property (any capitalization of its key). */
export function timelineEventValue(values: Record<string, unknown>, field: TimelineEventField): unknown {
	return values[storedKey(values, TIMELINE_EVENT_PROPERTIES[field])];
}

/**
 * Characters as a list for editing. A single link is one entry; anything else that isn't a list of text is
 * refused so an edit never drops what the user wrote there.
 */
export function timelineEventCharacters(values: Record<string, unknown>): string[] {
	const value = timelineEventValue(values, 'characters');
	if (value === undefined || value === null || value === '') return [];
	if (typeof value === 'string') return [value];
	if (!Array.isArray(value) || value.some(item => typeof item !== 'string'))
		throw new Error('Characters is not a list of links; edit it in Properties first.');
	return value as string[];
}

function propertyLines(key: string, field: TimelineEventField, changes: TimelineEventChanges): string[] | null {
	switch (field) {
		case 'travelRoutes': {
			if (readTravelAssignments(changes.travelRoutes).error) throw new Error('Invalid travel route assignment.');
			return [`${key}: ${JSON.stringify(changes.travelRoutes)}`];
		}
		case 'transportation': {
			const records = changes.transportation!;
			if (readTransportation(records).error) throw new Error('Invalid transportation setting.');
			return records.length ? [`${key}: ${JSON.stringify(records)}`] : null;
		}
		case 'date': {
			const date = changes.date!.trim();
			if (date && !validTimelineEventDate(date)) throw new Error('Date must be a year, year-month or full date (YYYY, YYYY-MM or YYYY-MM-DD).');
			return [date ? `${key}: ${date}` : `${key}:`];
		}
		case 'endDate': {
			const date = changes.endDate!.trim();
			if (date && !validTimelineEventDate(date)) throw new Error('End date must be a year, year-month or full date (YYYY, YYYY-MM or YYYY-MM-DD).');
			return [date ? `${key}: ${date}` : `${key}:`];
		}
		case 'time': return [`${key}: ${JSON.stringify(changes.time)}`];
		case 'groupOrder': {
			const value = changes.groupOrder!;
			if (value !== null && !Number.isFinite(value)) throw new Error('Event order must be a valid number.');
			return [value === null ? `${key}:` : `${key}: ${value}`];
		}
		case 'chapter': {
			const value = changes.chapter!;
			if (value !== null && !(Number.isInteger(value) && value > 0)) throw new Error('Chapter must be a whole number from 1.');
			return [value === null ? `${key}:` : `${key}: ${value}`];
		}
		case 'category':
			if (changes.category && !validTimelineCategoryId(changes.category)) throw new Error('Choose a Timeline category from the list.');
			return [`${key}: ${JSON.stringify(changes.category)}`];
		case 'characters': {
			const links = [...new Set(changes.characters)];
			return links.length ? [`${key}:`, ...links.map(link => `  - ${JSON.stringify(link)}`)] : [`${key}: []`];
		}
		case 'scene': return [`${key}: ${JSON.stringify(changes.scene)}`];
		case 'location': return [`${key}: ${JSON.stringify(changes.location)}`];
	}
}

/**
 * Applies property changes to a full event-note document; null when nothing changes. Each property keeps the
 * note's spelling of its key and is replaced in place (or added at the end of the frontmatter); every other
 * property and the body stay byte-identical. Invalid values and unsupported stored YAML are refused.
 */
export function buildTimelineEventEdit(content: string, changes: TimelineEventChanges): string | null {
	let next = content;
	for (const field of FIELD_ORDER) {
		if (changes[field] === undefined) continue;
		const values = readTimelineEventNote(next).values;
		const key = storedKey(values, TIMELINE_EVENT_PROPERTIES[field]);
		// A missing End date lands right after Date, where creation writes it.
		const after = field === 'endDate' ? storedKey(values, TIMELINE_EVENT_PROPERTIES.date) : undefined;
		const edit = buildFrontmatterPropertyEdit(next, key, propertyLines(key, field, changes), 'Event', after);
		if (edit) next = edit.content;
	}
	if (changes.calendarFacts !== undefined) next = buildCalendarFactsEdit(next, changes.calendarFacts) ?? next;
	if (changes.date !== undefined || changes.endDate !== undefined) refuseBrokenRange(content, next, changes.endDate === undefined);
	return next === content ? null : next;
}

const storedText = (value: unknown): string => value instanceof Date ? value.toISOString().slice(0, 10)
	: typeof value === 'string' || typeof value === 'number' ? String(value).trim() : '';

/** A note's Standard Date and End date as written, for the range check. */
function standardRange(content: string): { date: string; endDate: string } {
	const values = readTimelineEventNote(content).values;
	return { date: storedText(timelineEventValue(values, 'date')), endDate: storedText(timelineEventValue(values, 'endDate')) };
}

/**
 * A Date or End date edit may not leave a duration whose End date begins before its Date, or that has no Date.
 * It is refused (never swapped or clamped), naming which to change first; a range that already needed repair can
 * still be edited towards a fix.
 */
function refuseBrokenRange(before: string, after: string, dateOnly: boolean): void {
	const was = standardRange(before), now = standardRange(after);
	const issue = timelineDateRangeIssue(now.date, now.endDate);
	if (!issue || timelineDateRangeIssue(was.date, was.endDate)) return;
	throw new Error(!dateOnly ? issue : now.date.trim() ? `${issue} Change the End date first.` : `${issue} Clear the End date first.`);
}

/** One event-note file that is still at its path; everything else refuses. */
function liveFile(app: App, file: TFile): void {
	if (app.vault.getAbstractFileByPath(file.path) !== file) throw new Error('The timeline event note no longer exists.');
}

/**
 * Snapshot → `transform` (reads the authoritative stored values) → one guarded property write. Returns whether
 * anything was written. `canProceed` is rechecked by the document boundary right before writing.
 */
export async function updateTimelineEventProperties(app: App, documents: LoreLinkDocuments, file: TFile,
	transform: (note: TimelineEventNote) => TimelineEventChanges | null, canProceed: () => boolean = () => true): Promise<boolean> {
	liveFile(app, file);
	const snapshot = await documents.snapshot(file);
	const changes = transform(readTimelineEventNote(snapshot.content));
	const next = changes && buildTimelineEventEdit(snapshot.content, changes);
	if (!next) return false;
	await documents.applyMetadata(snapshot, next, () => canProceed() && app.vault.getAbstractFileByPath(file.path) === file);
	return true;
}

const lf = (text: string) => text.replace(/\r\n?/gu, '\n');

/**
 * Replaces the note body (below the frontmatter) with `body`. `expected` is the body the panel showed (LF line
 * endings, as a textarea reports them); if the note's body is no longer that, the edit is refused rather than
 * overwriting text written elsewhere meanwhile. The frontmatter is never touched. The document's own line
 * endings are kept.
 */
export async function updateTimelineEventBody(app: App, documents: LoreLinkDocuments, file: TFile, body: string, expected: string,
	canProceed: () => boolean = () => true): Promise<boolean> {
	liveFile(app, file);
	const snapshot = await documents.snapshot(file);
	const { frontmatter, body: current } = splitFrontmatter(snapshot.content);
	if (lf(current) !== lf(expected)) throw new Error('The event note changed while you were editing its notes; your text was not saved.');
	const text = snapshot.content.includes('\r\n') ? lf(body).replace(/\n/gu, '\r\n') : lf(body);
	if (text === current) return false;
	await documents.apply(snapshot, [{ from: frontmatter.length, to: snapshot.content.length, text }],
		() => canProceed() && app.vault.getAbstractFileByPath(file.path) === file);
	return true;
}

const titleKey = (value: string) => value.normalize('NFKC').toLocaleLowerCase();

/** The renamed event path, or an error when the title is invalid or another event in its folder already uses it. */
export function timelineEventRenamePath(file: Pick<TFile, 'path' | 'basename'>, siblings: readonly Pick<TFile, 'path' | 'basename' | 'extension'>[],
	title: string): string | null {
	if (!validMarkdownTitle(title)) throw new Error('Choose a valid title without path separators, reserved characters, or trailing dots.');
	if (title === file.basename) return null;
	if (siblings.some(child => child.path !== file.path && child.extension.toLocaleLowerCase() === 'md' && titleKey(child.basename) === titleKey(title)))
		throw new Error('A timeline event with this title already exists.');
	const folder = file.path.includes('/') ? file.path.slice(0, file.path.lastIndexOf('/') + 1) : '';
	return `${folder}${title}.md`;
}

/**
 * The event title is the filename, so editing it renames the note through Obsidian's file manager (links to it
 * are updated; an open editor follows). Returns whether the note was renamed.
 */
export async function renameTimelineEvent(app: App, file: TFile, title: string): Promise<boolean> {
	liveFile(app, file);
	const siblings = file.parent?.children.filter((child): child is TFile => child instanceof TFile) ?? [];
	const path = timelineEventRenamePath(file, siblings, title);
	if (!path) return false;
	const occupant = app.vault.getAbstractFileByPath(path);
	if (occupant && occupant !== file) throw new Error('A timeline event with this title already exists.');
	await app.fileManager.renameFile(file, path);
	return true;
}
