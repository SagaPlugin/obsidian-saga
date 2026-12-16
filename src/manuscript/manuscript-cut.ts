/**
 * Stored Event Chapters when the list of active Chapters changes: cutting and returning items (manuscript content
 * exclusion, owner decisions CX-05 and CX-07) and Saga's structure changes (`event-chapters.ts`). A Timeline Event
 * note stores its Chapter as a number. With a Scene that number follows the Scene; without one it is remapped so it
 * still names the same Chapter folder. An Event whose Chapter has no number any more (cut, without scenes or out of
 * the manuscript) gets an empty Chapter property and the record remembers the folder (keyed by the Event note's path,
 * which follows renames like statuses). When that Chapter has a number again, it is written back if the Event's
 * Chapter is still empty; an Event that was given a Chapter meanwhile is reported, never guessed. Pure: no vault access.
 */
import { timelineChapterFolders } from '../timeline/events/timeline-event';
import { buildTimelineEventEdit, readTimelineEventNote, timelineEventValue } from '../timeline/events/timeline-event-edit';
import { timelineRef, type TimelineManuscript } from '../timeline/timeline-view-model';
import { isCut, type ManuscriptExclusions } from './manuscript-exclusion';

/** Event note path → the Chapter folder it belongs to while that Chapter has no number. */
export type CutChapterEvents = Record<string, string>;

export function normalizeCutChapterEvents(value: unknown): CutChapterEvents {
	if (!value || typeof value !== 'object' || Array.isArray(value)) return {};
	const result: CutChapterEvents = {};
	for (const [event, folder] of Object.entries(value)) if (event && typeof folder === 'string' && folder) result[event] = folder;
	return result;
}

/**
 * Renames and moves: an Event note's key and a remembered folder both follow their paths; a permanent delete
 * (`to` null) drops entries for the deleted Event or folder. Returns the same record when nothing changes.
 */
export function migrateCutChapterEvents(record: CutChapterEvents, from: string, to: string | null): CutChapterEvents {
	const under = (path: string) => path === from || path.startsWith(`${from}/`);
	if (!Object.entries(record).some(([event, folder]) => under(event) || under(folder))) return record;
	const next: CutChapterEvents = {};
	for (const [event, folder] of Object.entries(record)) {
		if (to === null && (under(event) || under(folder))) continue;
		const move = (path: string) => under(path) ? to + path.slice(from.length) : path;
		next[move(event)] = move(folder);
	}
	return next;
}

/** The active Chapter folders under given marks (independent of the plugin's installed numbering predicate). */
export function activeChapterFolders(root: string, scenes: readonly string[], marks: ManuscriptExclusions): string[] {
	return timelineChapterFolders(root, scenes, path => isCut(marks, path));
}

export interface CutEventNote { path: string; raw: string }
export interface CutEventsPlan {
	/** Event notes whose stored Chapter changes, with their exact bytes before and after. */
	documents: { path: string; before: string; after: string }[];
	/** The cut record after the change. */
	record: CutChapterEvents;
	/** Events without a Scene whose Chapter is cut by this change: their Chapter property is left empty while it is cut. */
	detached: string[];
	/** Events whose remembered Chapter returned while their own Chapter was given another value: listed, not guessed. */
	unresolved: string[];
}

/** The stored Chapter as a number, null when empty or absent, NaN for anything else. */
export function storedEventChapter(values: Record<string, unknown>): number | null {
	const raw = timelineEventValue(values, 'chapter');
	if (raw === undefined || raw === null || raw === '') return null;
	const number = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
	return Number.isSafeInteger(number) && number > 0 ? number : NaN;
}

/** The Chapter an Event's Scene gives it: a number or null (none), 'outside' for a Scene not in this manuscript, undefined without a Scene. */
export type EventSceneChapter = number | null | 'outside' | undefined;
export function eventSceneChapter(values: Record<string, unknown>, event: string, manuscript: TimelineManuscript,
	resolve: (target: string, source: string) => string | null): EventSceneChapter {
	const scene = timelineRef(timelineEventValue(values, 'scene'), event, resolve);
	if (!scene) return undefined;
	return scene.path && manuscript.sceneIndex.has(scene.path) ? manuscript.sceneChapter.get(scene.path) ?? null : 'outside';
}

/**
 * Chapter numbers beyond the manuscript (a Chapter planned ahead, typed by hand) when it gains Chapters. One that would
 * now name a Chapter from `before`, pushed up by a Chapter added ahead of it, is raised by as much as the manuscript grew,
 * so it still points past the end; one that reaches an added Chapter is kept, as that is the Chapter it was waiting for.
 * Numbers past the end stay distinct: a raised one moves the next along. Returns only the numbers that change. `existing` names
 * added folders that count as Chapters from `before`.
 */
export function beyondChapterNumbers(numbers: Iterable<number>, before: readonly string[], after: readonly string[], existing: readonly string[] = []): Map<number, number> {
	const known = new Set([...before, ...existing]), raised = new Map<number, number>();
	let last = 0;
	for (const number of [...new Set(numbers)].filter(value => value > before.length).sort((left, right) => left - right)) {
		const folder = after[number - 1];
		if (folder !== undefined && !known.has(folder)) continue;
		const next = Math.max(folder === undefined ? number : number + after.length - before.length, last + 1);
		last = next;
		if (next !== number) raised.set(number, next);
	}
	return raised;
}

export interface EventChaptersPlan {
	/** The number each note stores and the one it should store. An equal pair only clears an earlier pending change. */
	changes: { path: string; from: number | null; to: number | null }[];
	record: CutChapterEvents;
	detached: string[];
	unresolved: string[];
}

/**
 * Renumbers Events from the Chapter folders `before` to those `after` (Chapter N is entry N − 1, both as current paths,
 * so one path is one Chapter). An Event with a Scene follows `sceneChapter`; one whose Scene is outside the manuscript
 * is left as it is. Malformed and duplicated values are never touched; a number beyond the Chapters changes only with a
 * Scene or by `beyondChapterNumbers`. `pending` is an earlier change not yet in the note: while the note still stores its `from`, the Event counts as
 * having its `to`. Records of Events not in `events` are kept.
 */
export function planEventChapters(input: { before: readonly string[]; after: readonly string[]; record: CutChapterEvents;
	events: readonly (CutEventNote & { pending?: { from: number | null; to: number | null } })[];
	sceneChapter?: (values: Record<string, unknown>, event: string) => EventSceneChapter }): EventChaptersPlan {
	const { before, after } = input, record: CutChapterEvents = { ...input.record };
	const renumbered = before.length !== after.length || before.some((folder, index) => after[index] !== folder);
	const changes: EventChaptersPlan['changes'] = [], detached: string[] = [], unresolved: string[] = [];
	const events = input.events.flatMap(event => {
		let values: Record<string, unknown>;
		try { values = readTimelineEventNote(event.raw).values; } catch { return []; }
		const keys = Object.keys(values).filter(key => key.toLocaleLowerCase() === 'chapter');
		if (keys.length > 1) return [];
		const from = storedEventChapter(values);
		const waiting = event.pending && event.pending.from === from ? event.pending : null;
		return [{ path: event.path, keys, from, stored: waiting ? waiting.to : from, scene: input.sceneChapter?.(values, event.path) }];
	});
	const beyond = beyondChapterNumbers(events.flatMap(event => event.scene === undefined && event.stored !== null ? [event.stored] : []), before, after);
	for (const event of events) {
		const { keys, from, stored, scene } = event;
		let next: number | null | undefined;
		if (scene === 'outside') continue;
		if (scene !== undefined) {
			delete record[event.path];
			// A note without the property never gets one.
			if (keys.length && !Number.isNaN(stored)) next = scene;
		} else {
			const remembered = record[event.path];
			if (remembered !== undefined && after.includes(remembered)) {
				// The remembered Chapter has a number again: restore it, unless the Event was given a Chapter meanwhile.
				delete record[event.path];
				if (stored === null) next = after.indexOf(remembered) + 1;
				else unresolved.push(event.path);
			}
			if (next === undefined && stored !== null && renumbered && !Number.isNaN(stored)) {
				const folder = before[stored - 1];
				if (folder !== undefined) {
					const index = after.indexOf(folder);
					next = index >= 0 ? index + 1 : null;
					if (next === null) { record[event.path] = folder; detached.push(event.path); }
				} else next = beyond.get(stored);
			}
		}
		if (next !== undefined && next !== stored) changes.push({ path: event.path, from, to: next });
	}
	return { changes, record, detached, unresolved };
}

/** Remaps the Events of one manuscript from the marks `before` to `after` (cutting and returning items). */
export function planCutChapterEvents(input: { root: string; scenes: readonly string[]; before: ManuscriptExclusions; after: ManuscriptExclusions;
	record: CutChapterEvents; events: readonly CutEventNote[]; sceneChapter?: (values: Record<string, unknown>, event: string) => EventSceneChapter }): CutEventsPlan {
	const raw = new Map(input.events.map(event => [event.path, event.raw]));
	const { changes, record, detached, unresolved } = planEventChapters({ before: activeChapterFolders(input.root, input.scenes, input.before),
		after: activeChapterFolders(input.root, input.scenes, input.after), record: input.record, events: input.events, sceneChapter: input.sceneChapter });
	const documents = changes.flatMap(change => {
		const before = raw.get(change.path)!, after = buildTimelineEventEdit(before, { chapter: change.to });
		return after !== null && after !== before ? [{ path: change.path, before, after }] : [];
	});
	return { documents, record, detached, unresolved };
}
