import {readStorylineKnowledge, type StorylineKnowledge} from '../knowledge/knowledge-storylines';
import { SAGA_CANVAS_METADATA_KEY, readSagaCanvasMetadata, type PlanningCanvasSnapshot,
	type SagaCanvasMetadata } from '../canvas/planning-canvas-adapter';
import { parseSagaBookValue } from '../../lore/lore-book-values';
import {
	noteBaseName,
	PlanningNoteIndex,
	PLOTLINE_FIELDS,
	plotlineColor,
	plotlineNameKey,
	readSeriesStoryline,
	seriesStorylineNoteLine,
	type ClassifiedNote,
	type SeriesStorylineFields,
	type NoteFrontmatter,
} from './planning-plotlines';

/**
 * Threads. Each Thread is a Markdown note in the project folder whose properties are the authoritative
 * record (identity, project, summary, status, color; the note name is the Thread name). Canvas event cards
 * carry only `threadId` + `role` and link to their note by ID; their native text is a readable rendering
 * (Saga-owned header, then free user notes). Nothing in this module writes.
 */
export const THREAD_FIELDS = {
	id: 'saga-thread-id',
	project: 'saga-project',
	summary: 'saga-thread-summary',
	/** Legacy free text; still read and preserved, but no longer written or edited by Saga. */
	status: 'saga-thread-status',
	/** Resolved yes/no, a native checkbox property. A connected Resolution card also resolves the Thread. */
	resolved: 'saga-thread-resolved',
	color: 'saga-thread-color',
} as const;
export const THREADS_FOLDER = 'Threads';

export const THREAD_ROLES = [
	{ role: 'introduction', label: 'Introduction' },
	{ role: 'mention', label: 'Mention' },
	{ role: 'development', label: 'Development' },
	{ role: 'clue', label: 'Clue' },
	{ role: 'escalation', label: 'Escalation' },
	{ role: 'reveal', label: 'Reveal' },
	{ role: 'payoff', label: 'Payoff' },
	{ role: 'resolution', label: 'Resolution' },
	{ role: 'custom', label: 'Custom' },
] as const;
export type ThreadRole = typeof THREAD_ROLES[number]['role'];
export type ThreadEventMarker = Extract<SagaCanvasMetadata, { kind: 'thread-event' }>;

const THREAD_ID = /^thread-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;
export const THREAD_HEADER_PREFIX = 'THREAD ·';
const BOLD_LINE = /^\*\*(.+)\*\*\s*$/u;

export function isThreadId(value: unknown): value is string { return typeof value === 'string' && THREAD_ID.test(value); }
export function createThreadId(): string { return `thread-${crypto.randomUUID()}`; }
export function isThreadRole(value: unknown): value is ThreadRole { return THREAD_ROLES.some(item => item.role === value); }
/** Thread names are unique per project on this key. */
export const threadNameKey = plotlineNameKey;

/** Raw `saga.kind` check, so malformed Thread metadata is still a boundary and never an Idea. */
export function isThreadCanvasData(data: Readonly<Record<string, unknown>>): boolean {
	const value = data[SAGA_CANVAS_METADATA_KEY];
	return !!value && typeof value === 'object' && !Array.isArray(value) && (value as Record<string, unknown>).kind === 'thread-event';
}

// --- Thread notes --------------------------------------------------------------------------------

export interface ThreadRecord extends SeriesStorylineFields, StorylineKnowledge {
	id: string;
	path: string;
	name: string;
	summary: string;
	/** Legacy `saga-thread-status` text, kept only so nothing is lost. */
	status: string;
	resolved: boolean;
	color: string | null;
}

/** Only a checked checkbox (or the text `true`) counts; anything else is unresolved. */
export function threadResolvedValue(value: unknown): boolean {
	return value === true || typeof value === 'string' && value.trim().toLocaleLowerCase() === 'true';
}

const naturalOrder = (left: string, right: string) => left.localeCompare(right, undefined, { numeric: true, sensitivity: 'base' });
export function compareThreads(left: ThreadRecord, right: ThreadRecord): number {
	return naturalOrder(left.name, right.name) || naturalOrder(left.path, right.path);
}

const text = (value: unknown): string => typeof value === 'string' ? value : '';

/**
 * A note without `saga-thread-id` is not a Thread; one with it must be well formed and owned by this
 * project. A note that also carries `saga-plotline-id` is ambiguous and never used as a Thread.
 */
export function classifyThreadNote(path: string, frontmatter: NoteFrontmatter, projectId: string): ClassifiedNote<ThreadRecord> {
	if (!frontmatter || !(THREAD_FIELDS.id in frontmatter)) return { kind: 'none' };
	const name = noteBaseName(path);
	const id = frontmatter[THREAD_FIELDS.id];
	if (!isThreadId(id)) return { kind: 'issue', issue: { path, reason: 'malformed-id', message: `${name} has a malformed ${THREAD_FIELDS.id}.` } };
	if (PLOTLINE_FIELDS.id in frontmatter) return { kind: 'issue', issue: { path, reason: 'mixed-kind', id,
		message: `${name} has both ${THREAD_FIELDS.id} and ${PLOTLINE_FIELDS.id}.` } };
	const owner = parseSagaBookValue(frontmatter[THREAD_FIELDS.project]);
	if (!owner || owner.toLocaleLowerCase() !== projectId.toLocaleLowerCase()) return { kind: 'issue', issue: { path, reason: 'foreign-project', id,
		message: `${name} has a missing or different ${THREAD_FIELDS.project}.` } };
	return { kind: 'candidate', record: { id, path, name, summary: text(frontmatter[THREAD_FIELDS.summary]),
		status: text(frontmatter[THREAD_FIELDS.status]), resolved: threadResolvedValue(frontmatter[THREAD_FIELDS.resolved]),
		color: plotlineColor(frontmatter[THREAD_FIELDS.color]),
		...readStorylineKnowledge(frontmatter), ...readSeriesStoryline(frontmatter) } };
}

/** Active-project Threads from the project folder, fed by the same service entry points as Plotlines. */
export class ThreadNoteIndex extends PlanningNoteIndex<ThreadRecord> {
	constructor() { super(classifyThreadNote, compareThreads, THREAD_FIELDS.id); }
	get threads(): readonly ThreadRecord[] { return this.records; }
}

export interface ThreadNoteValues { id: string; project: string; summary?: string; color?: string | null; seriesStorylineId?: string }

/** Every property is written so the note is Base-friendly; empty values stay empty (YAML null). */
export function buildThreadNote(values: ThreadNoteValues): string {
	const scalar = (value: string | null | undefined) => value?.trim() ? ` ${JSON.stringify(value.trim())}` : '';
	const color = values.color == null ? null : plotlineColor(values.color);
	if (values.color != null && !color) throw new Error('Thread color must be a #rrggbb value.');
	if (!isThreadId(values.id)) throw new Error('The Thread ID is invalid.');
	return ['---',
		`${THREAD_FIELDS.id}: ${values.id}`,
		`${THREAD_FIELDS.project}:${scalar(values.project)}`,
		`${THREAD_FIELDS.summary}:${scalar(values.summary)}`,
		`${THREAD_FIELDS.resolved}: false`,
		`${THREAD_FIELDS.color}:${scalar(color)}`,
		...seriesStorylineNoteLine(values.seriesStorylineId),
		'---', '', ''].join('\n');
}

// --- Thread cards --------------------------------------------------------------------------------

export function threadRoleLabel(marker: Pick<ThreadEventMarker, 'role' | 'customRole'>): string {
	if (marker.role === 'custom') return marker.customRole?.trim() || 'Custom';
	return THREAD_ROLES.find(item => item.role === marker.role)?.label ?? marker.role;
}

export function threadCardHeader(marker: Pick<ThreadEventMarker, 'role' | 'customRole'>, name: string): string {
	return `${THREAD_HEADER_PREFIX} ${threadRoleLabel(marker).toLocaleUpperCase()}\n**${name}**`;
}

/**
 * Rewrites only a Saga header (a first line starting `THREAD ·`, plus the bold name line below it) or
 * prepends one when missing. User event notes are never removed.
 */
export function rewriteThreadCardText(body: string, marker: Pick<ThreadEventMarker, 'role' | 'customRole'>, name: string): string {
	const header = threadCardHeader(marker, name);
	const lines = body.split('\n');
	if (lines[0]?.startsWith(THREAD_HEADER_PREFIX)) {
		const count = BOLD_LINE.test(lines[1] ?? '') ? 2 : 1;
		return [header, ...lines.slice(count)].join('\n');
	}
	return body.trim() ? `${header}\n\n${body}` : header;
}

/** The Thread name a card's Saga header shows, or null without a readable header. */
export function threadHeaderName(body: unknown): string | null {
	if (typeof body !== 'string') return null;
	const lines = body.split('\n');
	if (!lines[0]?.startsWith(THREAD_HEADER_PREFIX)) return null;
	const name = BOLD_LINE.exec(lines[1] ?? '')?.[1]?.trim();
	return name || null;
}

export interface ThreadCanvasState {
	/** threadId → event card node IDs, in snapshot order (every valid card, known or orphan). */
	events: ReadonlyMap<string, readonly string[]>;
	/** Cards whose Thread has no valid note in this project, by threadId. Surfaced, never adopted. */
	orphans: ReadonlyMap<string, readonly string[]>;
	/** Text nodes with Thread `saga.kind` whose metadata is invalid (preserved, presented natively). */
	malformedIds: readonly string[];
}

export function threadCanvasState(snapshot: Pick<PlanningCanvasSnapshot, 'nodes'>, threads: readonly Pick<ThreadRecord, 'id'>[]): ThreadCanvasState {
	const events = new Map<string, string[]>(), orphans = new Map<string, string[]>(), malformed: string[] = [];
	const known = new Set(threads.map(thread => thread.id));
	for (const node of snapshot.nodes) {
		if (!isThreadCanvasData(node.data)) continue;
		const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		if (marker?.kind !== 'thread-event') { malformed.push(node.id); continue; }
		for (const map of known.has(marker.threadId) ? [events] : [events, orphans]) {
			const ids = map.get(marker.threadId) ?? [];
			ids.push(node.id); map.set(marker.threadId, ids);
		}
	}
	return { events, orphans, malformedIds: malformed };
}

export type OrphanThreadPlan =
	| { ok: true; name: string }
	| { ok: false; reason: 'no-name' | 'names-differ' | 'name-taken' | 'id-taken'; names: readonly string[] };

/**
 * Create a missing Thread note for orphan cards: the name comes from the cards' headers and nothing is
 * guessed. Refused when no card has a readable header name, the names differ, the name is taken in this
 * project, or another note (foreign, duplicate, mixed) already carries the ID.
 */
export function planOrphanThreadNote(snapshot: Pick<PlanningCanvasSnapshot, 'nodes'>, nodeIds: readonly string[],
	nameTaken: (name: string) => boolean, idTaken: boolean): OrphanThreadPlan {
	const byId = new Map(snapshot.nodes.map(node => [node.id, node]));
	const names = [...new Set(nodeIds.map(id => threadHeaderName(byId.get(id)?.data.text)).filter((name): name is string => !!name))];
	if (idTaken) return { ok: false, reason: 'id-taken', names };
	if (names.length !== 1) return { ok: false, reason: names.length ? 'names-differ' : 'no-name', names };
	return nameTaken(names[0]!) ? { ok: false, reason: 'name-taken', names } : { ok: true, name: names[0]! };
}

export interface ThreadHeaderChange { nodeId: string; expected: ThreadEventMarker; saga: ThreadEventMarker; text: string }

/**
 * After a Thread note rename: the header rewrite for every card of that Thread whose text would change.
 * Metadata stays as read (it is the revalidation key), and user notes below the header are kept.
 */
export function threadHeaderChanges(snapshot: Pick<PlanningCanvasSnapshot, 'nodes'>, threadId: string, name: string): ThreadHeaderChange[] {
	const changes: ThreadHeaderChange[] = [];
	for (const node of snapshot.nodes) {
		const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		if (marker?.kind !== 'thread-event' || marker.threadId !== threadId) continue;
		const before = typeof node.data.text === 'string' ? node.data.text : '';
		const text = rewriteThreadCardText(before, marker, name);
		if (text !== before) changes.push({ nodeId: node.id, expected: marker, saga: marker, text });
	}
	return changes;
}

/** A Thread's cards by Canvas position: left → right, then top → bottom (invalid geometry last). */
export function threadCardsInOrder(snapshot: Pick<PlanningCanvasSnapshot, 'nodes'>, threadId: string): string[] {
	const position = (value: unknown) => typeof value === 'number' && Number.isFinite(value) ? value : Number.POSITIVE_INFINITY;
	return snapshot.nodes.filter(node => {
		const marker = node.type === 'text' ? readSagaCanvasMetadata(node.data) : null;
		return marker?.kind === 'thread-event' && marker.threadId === threadId;
	}).sort((left, right) => position(left.data.x) - position(right.data.x) || position(left.data.y) - position(right.data.y)
		|| left.id.localeCompare(right.id)).map(node => node.id);
}

/** Show cards: the card after the single selected card of this Thread (wrapping), else the first; null without cards. */
export function nextThreadCard(snapshot: Pick<PlanningCanvasSnapshot, 'nodes' | 'selectedIds'>, threadId: string): string | null {
	const cards = threadCardsInOrder(snapshot, threadId);
	if (!cards.length) return null;
	const current = snapshot.selectedIds.length === 1 ? cards.indexOf(snapshot.selectedIds[0]!) : -1;
	return cards[(current + 1) % cards.length]!;
}
