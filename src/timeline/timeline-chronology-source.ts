import { MarkdownView, TFile, TFolder, type App } from 'obsidian';
import { effectiveTimelineCategories, normalizeConfiguredRoot, orderedSeriesProjects, type ProjectSettingsState, type EffectiveTimelineScope } from '../core/projects';
import { manuscriptScenePaths } from './events/timeline-event';
import { TIMELINE_EVENTS_FOLDER } from './timeline-base';
import { timelineEventItem, timelineManuscript, timelineSeriesManuscript, type TimelineCutContext, type TimelineManuscript } from './timeline-view-model';
import { chronologyEvent } from './timeline-chronology';
import { readTimelineEventNote } from './events/timeline-event-edit';
import { chronologyCalendar, chronologyCalendarView, type ChronologyCalendarRequest } from './calendar/calendar-chronology';

export interface TimelineSourceHost {
	settings: Pick<ProjectSettingsState, 'projects' | 'series'>;
	getEffectiveTimelineScope(projectId: string): EffectiveTimelineScope;
	/** Marks Events in cut scenes and cut Chapters (manuscript content exclusion); absent = no markers. */
	timelineCutContext?(): TimelineCutContext | null;
}
export function timelineSourceMembers(settings: TimelineSourceHost['settings'], owner: { kind: 'series' | 'project'; id: string }) {
	return owner.kind === 'series' ? orderedSeriesProjects(settings.projects, owner.id) : settings.projects.filter(project => project.id === owner.id && !project.seriesId);
}
export function timelineEventFiles(folder: TFolder) { return folder.children.filter((file): file is TFile => file instanceof TFile && file.extension === 'md'); }
export function authoritativeChronologyEvent(input: Parameters<typeof timelineEventItem>[0], context: Parameters<typeof timelineEventItem>[1],
	project: NonNullable<ReturnType<typeof timelineEventItem>['project']>, offset: number) {
	const event = timelineEventItem(input, context); event.project = project;
	return chronologyEvent(event, context.manuscript, offset);
}
/** Explicit scoped acquisition only. No subscriptions, map storage, file writes or vault-wide index.
 * A consumer owns/invalidate its scene cache and reacquires after semantic source changes.
 * All Events participate, independently of their Character/Location fields.
 * `calendar` (custom calendars) places custom and converted dates on the owner's display
 * calendar, exactly as the Timeline does; without it, or for a Standard-only owner, the output is unchanged. */
export function collectTimelineChronology(app: App, host: TimelineSourceHost, owner: { kind: 'project' | 'series'; id: string }, sceneCache = new Map<string, TimelineManuscript>(),
	calendar: ChronologyCalendarRequest | null = null) {
	const settings = host.settings;
	const native = new Map<string, MarkdownView[]>();
	for (const leaf of app.workspace.getLeavesOfType('markdown')) if (leaf.view instanceof MarkdownView && leaf.view.file) {
		const path = leaf.view.file.path, views = native.get(path) ?? []; views.push(leaf.view); native.set(path, views);
	}
	const members = timelineSourceMembers(settings, owner);
	const parts = members.map((project, order) => {
		const root = normalizeConfiguredRoot(project.manuscriptRoot) ?? null, cached = root ? sceneCache.get(root) : undefined;
		const manuscript = cached ?? timelineManuscript(root, root ? manuscriptScenePaths(app, root) : []);
		if (root) sceneCache.set(root, manuscript);
		const scope = host.getEffectiveTimelineScope(project.id), eventsRoot = scope.folder ? `${scope.folder}/${TIMELINE_EVENTS_FOLDER}` : '';
		const folder = eventsRoot ? app.vault.getAbstractFileByPath(eventsRoot) : null;
		const inputs = folder instanceof TFolder && scope.status === 'ready' ? timelineEventFiles(folder)
			.map(file => {
				const views = native.get(file.path), content = views?.[0]?.getViewData();
				if (views?.some(view => view.getViewData() !== content)) throw new Error('Timeline Event buffers conflict. Close one representation before showing travel.');
				return { path: file.path, title: file.basename, frontmatter: content !== undefined ? readTimelineEventNote(content).values : app.metadataCache.getFileCache(file)?.frontmatter };
			}) : [];
		return { project: { id: project.id, name: project.name, order }, categories: effectiveTimelineCategories(settings, project.id), manuscript, inputs, root, eventsRoot, message: scope.status !== 'ready' && scope.status !== 'missing' ? scope.message ?? 'Timeline source is unavailable.' : '' };
	});

	const { offsets } = timelineSeriesManuscript(parts);
	const view = chronologyCalendarView(calendar, owner, parts.flatMap(part => part.inputs.map(input => input.frontmatter)));
	const events = parts.flatMap(part => part.inputs.map(input => {
		const event = timelineEventItem(input, { categories: part.categories, manuscript: part.manuscript,
			resolveLink: (target, source) => app.metadataCache.getFirstLinkpathDest(target, source)?.path ?? null, ...view ? { calendar: view.placer } : {} });
		event.project = part.project;
		return chronologyEvent(event, part.manuscript, offsets.get(part.project.id) ?? 0);
	}));
	return { owner: { kind: owner.kind, id: owner.id }, members, parts, events, offsets, eventRoots: parts.flatMap(part => part.eventsRoot ? [part.eventsRoot] : []), sceneRoots: parts.flatMap(part => part.root ? [part.root] : []),
		...view ? { calendar: chronologyCalendar(view, events.map(item => item.event)), calendarView: view } : {}, ...calendar ? { calendarRequest: calendar } : {} };
}
