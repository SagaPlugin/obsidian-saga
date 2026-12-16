import { chronologyIntervalAt } from '../../timeline/chronology-interval';
import { TFolder, type App } from 'obsidian';
import { authoritativeChronologyEvent, collectTimelineChronology, type TimelineSourceHost } from '../../timeline/timeline-chronology-source';
import { confirmedOrder, timelineCursorSteps, type ChronologyEvent, type NarrativeScope } from '../../timeline/timeline-chronology';
import { type TimelineManuscript, type TimelineMode } from '../../timeline/timeline-view-model';
import { inspectHistoryAnchorIdentities, type HistoryIdentitySource } from './lore-history-identities';
import { readTimelineEventNote } from '../../timeline/events/timeline-event-edit';
import type { HistoryAnchor, HistoryOwner } from './lore-history-model';
import { chronologyCalendar, chronologyCalendarView, type ChronologyCalendar, type ChronologyCalendarRequest } from '../../timeline/calendar/calendar-chronology';
import { configuredPathContains } from '../../core/projects';

/** Whether a path is one of the owner's chronology sources: a member project's manuscript or Timeline folder. */
export function historyChronologyPath(plugin: Pick<TimelineSourceHost, 'settings' | 'getEffectiveTimelineScope'>, owner: Pick<HistoryOwner, 'kind' | 'id'>, path: string): boolean {
	return plugin.settings.projects.some(project => (!project.seriesId && owner.kind === 'project' && project.id === owner.id || owner.kind === 'series' && project.seriesId === owner.id)
		&& (!!project.manuscriptRoot && configuredPathContains(project.manuscriptRoot, path) || !!plugin.getEffectiveTimelineScope(project.id).folder && configuredPathContains(plugin.getEffectiveTimelineScope(project.id).folder!, path)));
}

export interface HistoryChronologyProject {
	id: string; name?: string; root: string | null; manuscript: TimelineManuscript; offset: number;
	eventIds: ReadonlyMap<string, string>; sceneIds: ReadonlyMap<string, string>;
	/** Existing direct Chapter folders, including empty ones. Existence proof only;
	 * empty folders still establish no Manuscript span or World date. */
	chapterFolders?: readonly string[];
}
export interface HistoryChronology { owner: HistoryOwner; events: readonly ChronologyEvent[]; projects: readonly HistoryChronologyProject[];
	/** Custom calendars only: the display calendar World positions are on, with its exclusions. */
	calendar?: ChronologyCalendar; }
export type HistoryBoundary = { kind: 'event'; item: ChronologyEvent; side: 'before' | 'after' }
	| { kind: 'edge'; at: number };
export interface PositionedHistoryAnchor { boundary: HistoryBoundary | null; reason: string; repair: boolean; }

/** One explicit scoped read, supplied by the established authoritative document reader.
 * No map acquisition, observers, startup work, or file reads during resolution. The
 * consumer invalidates/reacquires on source/configuration changes, never on cursor ticks. */
export async function acquireHistoryChronology(app: App, host: TimelineSourceHost, owner: HistoryOwner,
	read: (path: string) => Promise<string>, current: () => boolean, calendar: ChronologyCalendarRequest | null = null): Promise<HistoryChronology> {
	const snapshot = collectTimelineChronology(app, host, owner);
	if (snapshot.parts.some(part => part.message)) throw new Error(snapshot.parts.map(part => part.message).filter(Boolean).join(' '));
	const paths = new Set(snapshot.parts.flatMap(part => [...part.inputs.map(input => input.path), ...part.manuscript.scenes]));
	const sources = new Map<string, string>(); let count = 0;
	for (const path of paths) {
		if (!current()) throw new Error('History chronology changed during acquisition.');
		sources.set(path, await read(path));
		if (++count % 40 === 0) await new Promise<void>(resolve => window.setTimeout(resolve, 0));
	}
	if (!current()) throw new Error('History chronology changed during acquisition.');
	const chronology = historyChronologyFromSources(snapshot, sources, (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null, calendar);
	for (const project of chronology.projects) {
		const root = project.root === '/' ? app.vault.getRoot() : project.root ? app.vault.getAbstractFileByPath(project.root) : null;
		project.chapterFolders = root instanceof TFolder ? root.children.filter((child): child is TFolder => child instanceof TFolder).map(folder => folder.path) : [];
	}
	if (!current()) throw new Error('History chronology changed during Chapter acquisition.');
	return chronology;
}

/** Pure normalization also used by tests and explicit native diagnostics. Path hints
 * are never identity fallbacks. Every supplied source belongs to the scoped snapshot. `calendar` places the
 * authoritative Event facts on the owner's display calendar, as the Timeline does (custom calendars only). */
export function historyChronologyFromSources(snapshot: ReturnType<typeof collectTimelineChronology>, sources: ReadonlyMap<string, string>,
	resolveLink: (target: string, source: string) => string | null, calendar: ChronologyCalendarRequest | null = null): HistoryChronology {
	const source = (path: string): HistoryIdentitySource => {
		const content = sources.get(path); if (content === undefined) throw new Error(`Missing authoritative chronology source: ${path}.`);
		return { path, content };
	};
	const events: ChronologyEvent[] = [], projects: HistoryChronologyProject[] = [];
	// Authoritative facts, read once: the display calendar is chosen over these, never over stale metadata.
	const facts = new Map(snapshot.parts.flatMap(part => part.inputs.map(input => [input.path, readTimelineEventNote(source(input.path).content).values] as const)));
	const view = chronologyCalendarView(calendar, snapshot.owner, [...facts.values()]);
	for (const part of snapshot.parts) {
		const eventSources = part.inputs.map(input => source(input.path)), sceneSources = part.manuscript.scenes.map(source);
		const project = { id: part.project.id, name: part.project.name, root: part.root, manuscript: part.manuscript, offset: snapshot.offsets.get(part.project.id) ?? 0,
			eventIds: inspectHistoryAnchorIdentities('event', eventSources), sceneIds: inspectHistoryAnchorIdentities('scene', sceneSources) };
		projects.push(project);
		for (const input of part.inputs) {
			events.push(authoritativeChronologyEvent({ ...input, frontmatter: facts.get(input.path) },
				{ categories: part.categories, manuscript: part.manuscript, resolveLink, ...view ? { calendar: view.placer } : {} }, part.project, project.offset));
		}
	}
	return { owner: { ...snapshot.owner }, events, projects, ...view ? { calendar: chronologyCalendar(view, events.map(item => item.event)) } : {} };
}

export function positionHistoryAnchor(anchor: HistoryAnchor, chronology: HistoryChronology, mode: TimelineMode): PositionedHistoryAnchor {
	const missing = (reason: string, repair = true): PositionedHistoryAnchor => ({ boundary: null, reason, repair });
	if (anchor.kind === 'unanchored') return missing('Unanchored; assign a story boundary explicitly.', false);
	const project = chronology.projects.find(project => project.id === anchor.projectId);
	if (!project) return missing('Anchor project is outside the owner’s usable chronology.');
	if (anchor.kind === 'event') {
		const path = project.eventIds.get(anchor.eventId), item = chronology.events.find(item => item.event.path === path && item.event.project?.id === project.id);
		if (!item) return missing('Event identity is missing from its project; reassignment is required.');
		if (mode === 'manuscript' && item.event.scene && (!item.event.scene.path || !project.manuscript.sceneIndex.has(item.event.scene.path)))
			return missing('The Event’s Scene is missing from its manuscript. Repair the Event’s Scene link.');
		if (mode === 'world' && !item.world && item.event.calendarExclusion) return missing(`Event is not on ${chronology.calendar?.name ?? 'the shown calendar'}: ${item.event.calendarExclusion}`, false);
		if (!item[mode]) return missing(`Event has no usable ${mode === 'world' ? 'Date' : 'Scene/Chapter'}.`, false);
		return { boundary: { kind: 'event', item, side: anchor.side }, reason: '', repair: false };
	}
	if (anchor.kind === 'scene') {
		const path = project.sceneIds.get(anchor.sceneId), slot = path ? project.manuscript.sceneIndex.get(path) : undefined;
		if (slot === undefined) return missing('Scene identity is missing from its manuscript; reassignment is required.');
		if (mode === 'world') return missing('A Scene does not establish a World date.', false);
		return { boundary: { kind: 'edge', at: project.offset + slot + (anchor.side === 'after' ? 1 : 0) }, reason: '', repair: false };
	}
	const folder = project.root ? `${project.root === '/' ? '' : `${project.root}/`}${anchor.relativeFolderPath}` : null;
	const chapter = project.manuscript.chapters.find(chapter => chapter.folder === folder);
	if (!chapter) return missing('Chapter is empty or missing; no current Scene span is established.', false);
	const slots = project.manuscript.scenes.flatMap((path, index) => project.manuscript.sceneChapter.get(path) === chapter.number ? [index] : []);
	if (!slots.length) return missing('Empty Chapter has no Scene span.', false);
	if (mode === 'world') return missing('A Chapter does not establish a World date.', false);
	return { boundary: { kind: 'edge', at: project.offset + (anchor.side === 'before' ? Math.min(...slots) : Math.max(...slots) + 1) }, reason: '', repair: false };
}

/** Event sides order only the same Event. Numeric span edges enclose proven members;
 * overlapping Event intervals retain the established partial comparator. */
export function historyBoundaryOrder(a: HistoryBoundary, b: HistoryBoundary, mode: TimelineMode): -1 | 0 | 1 | null {
	if (a.kind === 'edge' && b.kind === 'edge') return a.at < b.at ? -1 : a.at > b.at ? 1 : 0;
	if (a.kind === 'event' && b.kind === 'event') {
		if (a.item.event.path === b.item.event.path && a.item.event.project?.id === b.item.event.project?.id)
			return a.side === b.side ? 0 : a.side === 'before' ? -1 : 1;
		return confirmedOrder(a.item, b.item, mode);
	}
	const edge = a.kind === 'edge' ? a : b as Extract<HistoryBoundary, { kind: 'edge' }>;
	const event = a.kind === 'event' ? a : b as Extract<HistoryBoundary, { kind: 'event' }>;
	const scope = event.item[mode]; if (!scope) return null;
	const order = edge.at <= scope.start ? -1 : edge.at >= scope.end ? 1 : null;
	return order === null ? null : a.kind === 'edge' ? order : order === -1 ? 1 : -1;
}

export type HistoryCursor = { kind: 'latest' } | { kind: 'numeric'; at: number } | { kind: 'boundary'; anchor: HistoryAnchor }
	| { kind: 'world-stop'; at: number; key: string }
	| { kind: 'scene-stop'; projectId: string; path: string }
	/** A transient exact Event cursor uses the already acquired source. It never
	 * grants a persistent anchor identity or writes an ID merely for browsing. */
	| { kind: 'event' | 'scene'; projectId: string; path: string; side: 'before' | 'after' };
export const historyWorldGroupKey = (item: ChronologyEvent): string => `${item.world?.key}:${item.event.dayPart ?? 'date'}`;
export interface HistoryCursorStop { at: number; label: string; events: readonly ChronologyEvent[]; boundaries: HistoryAnchor[]; }
export function historyCursorStops(chronology: HistoryChronology, anchors: readonly HistoryAnchor[], mode: TimelineMode): HistoryCursorStop[] {
	const stops = timelineCursorSteps(chronology.events, mode).map(step => ({ at: step.at, label: step.label, events: step.events ?? (step.anchor ? [step.anchor] : []), boundaries: [] as HistoryAnchor[] }));
	for (const anchor of anchors) {
		if (anchor.kind !== 'scene' && anchor.kind !== 'chapter') continue;
		const positioned = positionHistoryAnchor(anchor, chronology, mode).boundary; if (positioned?.kind !== 'edge') continue;
		let stop = stops.find(stop => stop.at === positioned.at);
		if (!stop) { stop = { at: positioned.at, label: `${anchor.side === 'before' ? 'Before' : 'After'} ${anchor.kind}`, events: [], boundaries: [] }; stops.push(stop); }
		stop.boundaries.push(anchor);
	}
	return stops.sort((a, b) => a.at - b.at);
}

export function historyBoundaryAt(boundary: HistoryBoundary, mode: TimelineMode, at: number): 'applicable' | 'pending' | 'future' {
	if (boundary.kind === 'edge') return boundary.at <= at ? 'applicable' : 'future';
	const scope: NarrativeScope = boundary.item[mode]!;
	return chronologyIntervalAt(scope, boundary.item, at, boundary.side === 'before', mode === 'world');
}
