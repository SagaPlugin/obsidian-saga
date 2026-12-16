import { Notice, type App, type Plugin } from 'obsidian';
import { baseCreationNotice, type BaseCreationResult } from '../shared/base-files';
import type { PlanningBaseKind, PlanningService } from '../planning/planning-service';
import type { EffectiveTimelineScope } from './projects';
import { createTimelineBaseOnRequest } from '../timeline/timeline-base';

export interface BaseCommandHost {
	app: App;
	planning: PlanningService;
	activeProjectId(): string | null;
	/** The active project's Series, only while that Series record exists. */
	activeSeriesId(): string | null;
	timelineScope(): EffectiveTimelineScope;
	/** Whether Obsidian can open Bases (1.9+); the Timeline Bases have a native table fallback. */
	basesAvailable(): boolean;
	/** Whether Saga's Timeline Bases views registered; new Timeline Bases then name them first. */
	timelineViewRegistered(): boolean;
	/** Whether Saga's Knowledge Bases view registered; new Timeline Bases then add its entry after the table. */
	knowledgeViewRegistered?(): boolean;
	/** Whether new Timeline Bases add the raw custom calendar columns (owners with custom calendars only). */
	calendarColumns?(): boolean;
	claimProjectFolder(projectId: string): Promise<string>;
}

type BaseCommandKind = PlanningBaseKind | 'timeline' | 'series-timeline';

/** Stable command IDs, in Command palette order; names follow the owner's spelling. */
const BASE_COMMANDS: readonly { id: string; name: string; kind: BaseCommandKind }[] = [
	{ id: 'create-timeline-base', name: 'Create Timeline Base', kind: 'timeline' },
	{ id: 'create-statistics-base', name: 'Create Statistics Base', kind: 'statistics' },
	{ id: 'create-lore-explorer-base', name: 'Create Lore Explorer Base', kind: 'lore-explorer' },
	{ id: 'create-story-structure-base', name: 'Create Story Structure Base', kind: 'story-structure' },
	{ id: 'create-plotlines-base', name: 'Create Plotlines Base', kind: 'plotlines' },
	{ id: 'create-series-timeline-base', name: 'Create Series Timeline Base', kind: 'series-timeline' },
	{ id: 'create-series-statistics-base', name: 'Create Series Statistics Base', kind: 'series-statistics' },
	{ id: 'create-series-plotlines-base', name: 'Create Series Plotlines Base', kind: 'series-plotlines' },
	{ id: 'create-series-lore-explorer-base', name: 'Create Series Lore Explorer Base', kind: 'series-lore-explorer' },
];

/** Whether a command is offered: an active project, its Base's view or Bases support, and a Series for Series Bases. */
export function baseCommandAvailable(host: BaseCommandHost, kind: BaseCommandKind): boolean {
	if (!host.activeProjectId()) return false;
	if (kind === 'timeline' || kind === 'series-timeline') return host.basesAvailable() && (kind === 'timeline' || !!host.activeSeriesId());
	return host.planning.baseAvailable(kind);
}

/** Creates the Base now through the owning module; reports, never throws. */
export function runBaseCommand(host: BaseCommandHost, kind: BaseCommandKind): Promise<BaseCreationResult> {
	if (kind !== 'timeline' && kind !== 'series-timeline') return host.planning.createBase(kind);
	const scope = host.timelineScope();
	const projectId = scope.projectId;
	return createTimelineBaseOnRequest(host.app, scope, kind === 'series-timeline', {
		customView: host.timelineViewRegistered(),
		knowledgeView: host.knowledgeViewRegistered?.() === true,
		calendarColumns: host.calendarColumns?.() === true,
		claimProjectFolder: () => projectId ? host.claimProjectFolder(projectId) : Promise.reject(new Error('Select an active project first.')),
	});
}

/**
 * Command palette commands that create or restore one of Saga's existing Bases on request, independent of the
 * automatic creation triggers. Each only creates a missing file; an existing one is reported and left unchanged.
 */
export function registerBaseCommands(plugin: Plugin, host: BaseCommandHost): void {
	for (const command of BASE_COMMANDS) plugin.addCommand({ id: command.id, name: command.name, checkCallback: checking => {
		if (!baseCommandAvailable(host, command.kind)) return false;
		if (!checking) void runBaseCommand(host, command.kind).then(
			result => new Notice(baseCreationNotice(result)),
			error => new Notice(error instanceof Error ? error.message : String(error)));
		return true;
	} });
}
