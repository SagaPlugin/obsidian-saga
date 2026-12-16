import { TFile, TFolder, type App } from 'obsidian';
import { orderedSeriesProjects, type EffectiveTimelineScope, type SagaProject } from '../../core/projects';
import { TIMELINE_EVENTS_FOLDER } from '../../timeline/timeline-base';
import { customTravelModes, transportationPropertyValue } from '../../timeline/timeline-transportation';
import { travelUnits, type TravelUnits } from '../../timeline/calendar/calendar-duration';
import type { ChronologyCalendarRequest, TimelineCalendarOwner } from '../../timeline/calendar/calendar-chronology';
import type { TravelChoice } from '../../timeline/timeline-travel-endurance';

/** What a travel estimate without a Timeline needs of an owner: its travel units and the custom modes its Events use. */
export interface TravelContext { units: TravelUnits; saved: readonly Extract<TravelChoice, { mode: 'custom' }>[]; }
export interface TravelContextHost {
	settings: { projects: readonly SagaProject[] };
	getEffectiveTimelineScope(projectId: string): EffectiveTimelineScope;
	chronologyCalendar(owner: TimelineCalendarOwner): ChronologyCalendarRequest | null;
}

/**
 * Finds the owner's Events where the Timeline does (its members, each one's ready Timeline scope, the direct Markdown
 * children of its Events folder) and reads their frontmatter from the metadata cache only: no file reads, recursion,
 * chronology, subscriptions or writes. A Standard-only owner builds no calendar context.
 */
export function mapsTravelContext(app: App, host: TravelContextHost, owner: TimelineCalendarOwner): TravelContext {
	const projects = host.settings.projects;
	const members = owner.kind === 'series' ? orderedSeriesProjects(projects, owner.id) : projects.filter(project => project.id === owner.id && !project.seriesId);
	const frontmatters: Record<string, unknown>[] = [], values: unknown[] = [];
	for (const project of members) {
		const scope = host.getEffectiveTimelineScope(project.id);
		const folder = scope.status === 'ready' && scope.folder ? app.vault.getAbstractFileByPath(`${scope.folder}/${TIMELINE_EVENTS_FOLDER}`) : null;
		if (!(folder instanceof TFolder)) continue;
		for (const file of folder.children) {
			if (!(file instanceof TFile) || file.extension !== 'md') continue;
			const frontmatter = app.metadataCache.getFileCache(file)?.frontmatter;
			if (!frontmatter) continue;
			frontmatters.push(frontmatter);
			const value = transportationPropertyValue(frontmatter);
			if (value !== undefined) values.push(value);
		}
	}
	return { units: travelUnits(host.chronologyCalendar(owner), owner, frontmatters), saved: customTravelModes(values) };
}
