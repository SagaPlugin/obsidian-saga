import type { ProjectSettingsState } from '../core/projects';
import { narrativeLensApplicable, type NarrativeLensCondition, type NarrativeLensQuery } from './narrative-lens';

export interface NarrativeLensPresetScope {
	/** Null for a Series' own scope (a Series Timeline): its presets only. */
	projectId: string | null;
	seriesId: string | null;
	/** The scope of a chosen owner, whichever project is active; absent, the scope follows the active project. */
	fixed?: true;
}

export interface NarrativeLensPreset {
	id: string;
	name: string;
	owner: { kind: 'project' | 'series'; id: string };
	query: NarrativeLensQuery;
}

export type NarrativeLensPresetChange =
	| { kind: 'save'; previous: NarrativeLensPreset | null; name: string; owner: NarrativeLensPreset['owner']['kind']; query: NarrativeLensQuery }
	| { kind: 'remove'; previous: NarrativeLensPreset };

export function narrativeLensPresetScope(settings: Pick<ProjectSettingsState, 'activeProjectId' | 'projects' | 'series'>): NarrativeLensPresetScope | null {
	const project = settings.projects.find(record => record.id === settings.activeProjectId);
	if (!project) return null;
	const seriesId = settings.series.find(record => record.id === project.seriesId)?.id ?? null;
	return { projectId: project.id, seriesId };
}

/** The presets a Timeline offers: its project's and that project's Series', or a Series Timeline's Series' only. */
export function narrativeLensOwnerPresetScope(settings: Pick<ProjectSettingsState, 'projects' | 'series'>,
	owner: { kind: 'project' | 'series'; id: string }): NarrativeLensPresetScope | null {
	if (owner.kind === 'series') return settings.series.some(record => record.id === owner.id) ? { projectId: null, seriesId: owner.id, fixed: true } : null;
	const scope = narrativeLensPresetScope({ ...settings, activeProjectId: owner.id });
	return scope && { ...scope, fixed: true };
}

/** Whether a scope an open dialog holds still describes the same owner and membership. */
export function narrativeLensPresetScopeCurrent(settings: Pick<ProjectSettingsState, 'activeProjectId' | 'projects' | 'series'>, scope: NarrativeLensPresetScope): boolean {
	const current = !scope.fixed ? narrativeLensPresetScope(settings)
		: narrativeLensOwnerPresetScope(settings, scope.projectId ? { kind: 'project', id: scope.projectId } : { kind: 'series', id: scope.seriesId ?? '' });
	return current?.projectId === scope.projectId && current.seriesId === scope.seriesId;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isCondition(value: unknown): value is NarrativeLensCondition {
	if (!isRecord(value)) return false;
	switch (value.kind) {
		case 'pov': return typeof value.path === 'string';
		case 'lore': return typeof value.path === 'string' && (value.match === 'either' || value.match === 'assigned' || value.match === 'mentioned');
		case 'tension': return typeof value.min === 'number' && typeof value.max === 'number';
		case 'plotline': case 'thread': case 'promise': case 'status': case 'endingType': case 'tone': case 'plotPoint':
		case 'character': case 'location': case 'eventPlotline': case 'eventThread': case 'seriesPlotline': case 'seriesThread': return typeof value.id === 'string';
		case 'worldDate': return (value.calendar === null || isRecord(value.calendar) && typeof value.calendar.id === 'string' && Number.isInteger(value.calendar.revision))
			&& [value.from, value.to].every(tokens => Array.isArray(tokens) && tokens.every(token => typeof token === 'string'));
		default: return false;
	}
}

function isQuery(value: unknown): value is NarrativeLensQuery {
	return isRecord(value) && (value.match === 'all' || value.match === 'any')
		&& Array.isArray(value.conditions) && value.conditions.every(isCondition)
		&& narrativeLensApplicable({ match: value.match, conditions: value.conditions });
}

function isVisiblePreset(value: unknown, scope: NarrativeLensPresetScope): value is NarrativeLensPreset {
	if (!isRecord(value) || !isRecord(value.owner)) return false;
	const owner = value.owner.kind === 'project' ? scope.projectId : value.owner.kind === 'series' ? scope.seriesId : null;
	return owner !== null && value.owner.id === owner && typeof value.id === 'string' && value.id.length > 0
		&& typeof value.name === 'string' && value.name.trim().length > 0 && isQuery(value.query);
}

/** Keep record identity so an edit or removal from another open dialog can invalidate a stale draft. */
export function visibleNarrativeLensPresets(stored: unknown, scope: NarrativeLensPresetScope): NarrativeLensPreset[] {
	if (!Array.isArray(stored)) return [];
	const ids = new Set<string>();
	return stored.filter((value: unknown): value is NarrativeLensPreset => {
		if (!isVisiblePreset(value, scope) || ids.has(value.id)) return false;
		ids.add(value.id);
		return true;
	});
}

export function changeNarrativeLensPresets(stored: readonly NarrativeLensPreset[] | undefined, scope: NarrativeLensPresetScope,
	change: NarrativeLensPresetChange): NarrativeLensPreset[] {
	const presets: readonly NarrativeLensPreset[] = Array.isArray(stored) ? stored : [];
	const previous = change.previous;
	if (previous && !visibleNarrativeLensPresets(presets, scope).includes(previous))
		throw new Error('This preset changed. Open it again from Manage presets.');
	if (change.kind === 'remove') return presets.filter(preset => preset !== previous);

	const name = change.name.trim();
	if (!name) throw new Error('Enter a preset name.');
	if (!isQuery(change.query)) throw new Error('Complete every condition before saving the preset.');
	const ownerId = change.owner === 'series' ? scope.seriesId : scope.projectId;
	if (!ownerId) throw new Error(change.owner === 'series' ? 'The active project does not belong to a Series.' : 'Presets of a Series timeline belong to the Series.');
	const preset: NarrativeLensPreset = {
		id: previous?.id ?? crypto.randomUUID(),
		name,
		owner: { kind: change.owner, id: ownerId },
		query: { match: change.query.match, conditions: change.query.conditions.map(condition => ({ ...condition })) },
	};
	return previous ? presets.map(entry => entry === previous ? preset : entry) : [...presets, preset];
}
