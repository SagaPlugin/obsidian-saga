import { timelineCursorSteps, type ChronologyEvent } from '../../timeline/timeline-chronology';
import { historyWorldGroupKey, type HistoryChronology, type HistoryCursor } from './lore-history-chronology';
import type { TimelineMode } from '../../timeline/timeline-view-model';
import type { HistoryDocument, HistoryState } from './lore-history-model';

/** Resolve durable identities to an actual slider stop. Hints, nearby events and
 * empty Chapters cannot supply a missing story position. */
export function historyStateNavigation(state: HistoryState, chronology: HistoryChronology | null, preferred: TimelineMode): { mode: TimelineMode; stop: HistoryNavigationStop } | null {
	const anchor = state.anchor;
	if (!chronology || anchor.kind === 'unanchored') return null;
	const project = chronology.projects.find(project => project.id === anchor.projectId); if (!project) return null;
	const manuscript = historyNavigationStops(chronology, 'manuscript');
	const scene = (path: string | undefined) => manuscript.find(stop => stop.key === `${project.id}:${path}`);
	if (anchor.kind === 'event') {
		const path = project.eventIds.get(anchor.eventId), event = chronology.events.find(item => item.event.path === path && item.event.project?.id === project.id);
		if (!event) return null;
		const world = historyNavigationStops(chronology, 'world').find(stop => stop.events.includes(event));
		const narrative = event.manuscript ? scene(project.manuscript.scenes[event.manuscript.start - project.offset]) : undefined;
		return preferred === 'manuscript' && narrative ? { mode: 'manuscript', stop: narrative } : world ? { mode: 'world', stop: world } : narrative ? { mode: 'manuscript', stop: narrative } : null;
	}
	const path = anchor.kind === 'scene' ? project.sceneIds.get(anchor.sceneId) : project.manuscript.scenes.find(path => {
		const folder = `${project.root === '/' ? '' : `${project.root}/`}${anchor.relativeFolderPath}`;
		const chapter = project.manuscript.chapters.find(chapter => chapter.folder === folder);
		return chapter !== undefined && project.manuscript.sceneChapter.get(path) === chapter.number;
	});
	const stop = scene(path); return stop ? { mode: 'manuscript', stop } : null;
}

/** One Event as a History target: the project that owns it and its `saga-timeline-event-id`. */
export interface HistoryEventFocus { projectId: string; eventId: string; }
/** One saved state as a History target, by its record ID (Lore explorer's state actions). */
export interface HistoryStateFocus { stateId: string; }
export type HistoryFocus = HistoryEventFocus | HistoryStateFocus;
/** The note's state anchored to that exact Event (the latest, should several be), or the named state; else null. Never a nearby Event. */
export function historyEventState(document: HistoryDocument | null, focus: HistoryFocus): HistoryState | null {
	if ('stateId' in focus) return document?.states.find(state => state.id === focus.stateId) ?? null;
	return document?.states.filter(state => state.anchor.kind === 'event' && state.anchor.projectId === focus.projectId && state.anchor.eventId === focus.eventId).at(-1) ?? null;
}

export interface HistoryNavigationStop { key: string; label: string; cursor: HistoryCursor; events: readonly ChronologyEvent[]; }
/** Shared World grouping, plus every actual manuscript scene. Presentation order
 * never supplies missing Event order, and scene stops never invent World dates. */
export function historyNavigationStops(chronology: HistoryChronology | null, mode: TimelineMode): HistoryNavigationStop[] {
	if (!chronology) return [];
	if (mode === 'world') return timelineCursorSteps(chronology.events, 'world').filter(step => step.label !== 'Before the first event').map(step => {
		const events = step.events ?? [], key = events[0] ? historyWorldGroupKey(events[0]) : `boundary:${step.at}`;
		return { key, label: step.label, events, cursor: { kind: 'world-stop', key, at: step.at } };
	});
	return chronology.projects.flatMap(project => project.manuscript.scenes.map(path => {
		const chapter = project.manuscript.sceneChapter.get(path), title = path.split('/').at(-1)!.replace(/\.md$/u, '');
		const folder = path.slice(0, path.lastIndexOf('/')).split('/').at(-1);
		return { key: `${project.id}:${path}`, label: [chronology.projects.length > 1 ? project.name ?? project.id : '', chapter !== undefined ? `Chapter ${chapter}${folder ? `: ${folder}` : ''}` : folder, title].filter(Boolean).join(' · '), events: [], cursor: { kind: 'scene-stop' as const, projectId: project.id, path } };
	}));
}

/** Prepared once per selected-note refresh. Group only exact Scene associations;
 * a Chapter interval or nearby Event cannot invent Scene membership/order. */
export function historySceneStateGroups(document: HistoryDocument | null, chronology: HistoryChronology | null): ReadonlyMap<string, readonly HistoryState[]> {
	const groups = new Map<string, HistoryState[]>();
	if (!document || !chronology) return groups;
	const events = new Map(chronology.events.map(item => [`${item.event.project?.id}:${item.event.path}`, item]));
	const projects = new Map(chronology.projects.map(project => [project.id, project]));
	for (const state of document.states) {
		const anchor = state.anchor;
		if (state.kind === 'baseline' || anchor.kind !== 'event' && anchor.kind !== 'scene') continue;
		const project = projects.get(anchor.projectId); if (!project) continue;
		let path: string | undefined;
		if (anchor.kind === 'scene') path = project.sceneIds.get(anchor.sceneId);
		else {
			const event = events.get(`${project.id}:${project.eventIds.get(anchor.eventId)}`);
			if (event?.manuscript?.precision === 'scene') path = project.manuscript.scenes[event.manuscript.start - project.offset];
		}
		if (!path || !project.manuscript.sceneIndex.has(path)) continue;
		const key = `${project.id}:${path}`, states = groups.get(key) ?? []; states.push(state); groups.set(key, states);
	}
	return groups;
}
