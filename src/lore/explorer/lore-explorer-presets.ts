import type { ProjectSettingsState } from '../../core/projects';

/** Presentation only. No note values, Base filters, story positions or selections are captured. */
export interface LoreExplorerPresentation {
	types: string[];
	properties: string[];
	columns: string[];
	order: string[];
	widths: Record<string, number>;
	sort: { column: string; direction: 1 | -1 };
	pageSize: number;
}
export interface LoreExplorerViewOwner { kind: 'project' | 'series'; id: string }
export interface LoreExplorerSavedView {
	id: string;
	name: string;
	owner: LoreExplorerViewOwner;
	presentation: LoreExplorerPresentation;
}
export type LoreExplorerTableOptions = Pick<LoreExplorerPresentation, 'types' | 'sort' | 'pageSize'>;
type Settings = Pick<ProjectSettingsState, 'projects' | 'series'>;
const record = (value: unknown): Record<string, unknown> | null => value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
const strings = (value: unknown): string[] => Array.isArray(value) ? [...new Set(value.filter((id): id is string => typeof id === 'string' && id.length > 0 && id.length <= 500))].slice(0, 500) : [];
export const readExplorerColumnOrder = strings;

/** Unknown/hidden keys keep their places for later reuse; new columns follow the saved run. */
export function orderExplorerColumns<T extends { id: string }>(columns: readonly T[], order: readonly string[]): T[] {
	const remaining = new Map(columns.map(column => [column.id, column]));
	const result: T[] = [];
	for (const id of order) { const column = remaining.get(id); if (column) { result.push(column); remaining.delete(id); } }
	return [...result, ...remaining.values()];
}

export function moveExplorerColumn(order: readonly string[], available: readonly string[], source: string, target: string, after: boolean): string[] {
	if (source === target || !available.includes(source) || !available.includes(target)) return [...order];
	const next = [...new Set([...order, ...available])].filter(id => id !== source);
	next.splice(next.indexOf(target) + (after ? 1 : 0), 0, source);
	return next;
}
export const sameExplorerOwner = (a: LoreExplorerViewOwner, b: LoreExplorerViewOwner): boolean => a.kind === b.kind && a.id === b.id;

export function readExplorerTableOptions(value: unknown): LoreExplorerTableOptions | null {
	const source = record(value), sort = record(source?.sort);
	if (!source || !Array.isArray(source.types) || !sort || typeof sort.column !== 'string' || sort.column.length > 500 || (sort.direction !== 1 && sort.direction !== -1)
		|| typeof source.pageSize !== 'number' || ![50, 100, 250].includes(source.pageSize)) return null;
	return { types: strings(source.types), sort: { column: sort.column, direction: sort.direction }, pageSize: source.pageSize };
}

export function readExplorerPresentation(value: unknown): LoreExplorerPresentation | null {
	const source = record(value), options = readExplorerTableOptions(value);
	if (!source || !options || !Array.isArray(source.properties) || !Array.isArray(source.columns) || !record(source.widths)) return null;
	const widths: Record<string, number> = {};
	for (const [id, width] of Object.entries(record(source.widths)!).slice(0, 500))
		if (typeof width === 'number' && Number.isFinite(width) && width >= 64 && width <= 1200) widths[id] = width;
	return { types: options.types, properties: strings(source.properties), columns: strings(source.columns).filter(id => ['name', 'type', 'applies', 'history', 'status'].includes(id)),
		order: strings(source.order), widths, sort: options.sort, pageSize: options.pageSize };
}

/** Invalid entries are ignored on read; merely opening an explorer never rewrites settings. */
export function readExplorerSavedViews(value: unknown): LoreExplorerSavedView[] {
	if (!Array.isArray(value)) return [];
	const result: LoreExplorerSavedView[] = [], ids = new Set<string>();
	for (const raw of value.slice(0, 1000)) {
		const source = record(raw), owner = record(source?.owner), presentation = readExplorerPresentation(source?.presentation);
		if (!source || typeof source.id !== 'string' || !source.id || source.id.length > 100 || ids.has(source.id)
			|| typeof source.name !== 'string' || !source.name.trim() || source.name.length > 100
			|| !owner || !['project', 'series'].includes(String(owner.kind)) || typeof owner.id !== 'string' || !owner.id || !presentation) continue;
		ids.add(source.id);
		result.push({ id: source.id, name: source.name.trim(), owner: { kind: owner.kind === 'series' ? 'series' : 'project', id: owner.id }, presentation });
	}
	return result;
}

/** Membership is derived from current project records; never read an inactive project's Lore or Base file. */
export function explorerViewOwners(settings: Settings, owner: LoreExplorerViewOwner): { owner: LoreExplorerViewOwner; label: string }[] {
	const project = owner.kind === 'project' ? settings.projects.find(project => project.id === owner.id) : null;
	const seriesId = owner.kind === 'series' ? owner.id : project?.seriesId;
	if (!seriesId) return project ? [{ owner, label: project.name }] : [];
	const series = settings.series.find(series => series.id === seriesId);
	if (!series) return [];
	return [{ owner: { kind: 'series', id: series.id }, label: series.name },
		...settings.projects.filter(project => project.seriesId === series.id).map(project => ({ owner: { kind: 'project' as const, id: project.id }, label: project.name }))];
}

export function explorerSavedViews(value: unknown, settings: Settings, owner: LoreExplorerViewOwner): (LoreExplorerSavedView & { ownerLabel: string })[] {
	const owners = explorerViewOwners(settings, owner);
	return readExplorerSavedViews(value).flatMap(view => {
		const origin = owners.find(entry => sameExplorerOwner(entry.owner, view.owner));
		return origin ? [{ ...view, ownerLabel: origin.label }] : [];
	}).sort((a, b) => Number(sameExplorerOwner(b.owner, owner)) - Number(sameExplorerOwner(a.owner, owner)) || a.ownerLabel.localeCompare(b.ownerLabel) || a.name.localeCompare(b.name));
}

/** Explicit saves only. Borrowed views must be saved as a local copy before they can be changed. */
export function changeExplorerSavedViews(value: unknown, owner: LoreExplorerViewOwner,
	change: { kind: 'save'; id: string; name: string; presentation: LoreExplorerPresentation } | { kind: 'update'; id: string; presentation: LoreExplorerPresentation } | { kind: 'delete'; id: string }): LoreExplorerSavedView[] {
	const views = readExplorerSavedViews(value), existing = views.find(view => view.id === change.id);
	if (change.kind === 'save') {
		const name = change.name.trim();
		if (!name || name.length > 100) throw new Error('Use a view name between 1 and 100 characters.');
		if (views.length >= 1000) throw new Error('The saved view limit has been reached. Delete an unused view first.');
		if (existing || views.some(view => sameExplorerOwner(view.owner, owner) && view.name.toLocaleLowerCase() === name.toLocaleLowerCase())) throw new Error('A view with that name already exists here. Choose another name or update it.');
		return [...views, { id: change.id, name, owner, presentation: change.presentation }];
	}
	if (!existing || !sameExplorerOwner(existing.owner, owner)) throw new Error('This view belongs to another explorer. Save a copy here to change it.');
	return change.kind === 'delete' ? views.filter(view => view !== existing) : views.map(view => view === existing ? { ...view, presentation: change.presentation } : view);
}
