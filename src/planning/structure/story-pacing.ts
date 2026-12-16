import type { BeatAssignment, BeatInventory, BeatInventoryCounts, BeatTarget } from './beat-inventory';
import type { PlotPointBeat, StoryStructureDefinition } from './planning-plot-structures';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { sceneName, storyStructure, type PacingBasis, type StoryPlotPointMarker, type StorySceneInput, type StoryStructure } from './planning-story-structure';

export interface PacingRow {
	beat: PlotPointBeat;
	nodeId?: string;
	personal: BeatTarget | null;
	assignments: readonly BeatAssignment[];
	primaryPath?: string;
	/** A primary scene inherited from assigned Chapters: those Chapter groups, whose marker stands for it. */
	primaryVia?: readonly string[];
	markers: StoryPlotPointMarker[];
	/** Disjoint closed intervals in basis units. A zero-width span is an approximate boundary. */
	spans: { start: number; end: number }[];
	status: string;
	note: string;
}

export interface StoryPacing extends StoryStructure {
	definition: StoryStructureDefinition | null;
	counts: BeatInventoryCounts | null;
	rows: PacingRow[];
}

function union(markers: readonly StoryPlotPointMarker[]): PacingRow['spans'] {
	const spans: PacingRow['spans'] = [];
	for (const { start, end } of markers.flatMap(marker => marker.intervals ?? [marker]).sort((a, b) => a.start - b.start)) {
		const previous = spans.at(-1);
		if (previous && previous.end >= start) previous.end = Math.max(previous.end, end);
		else spans.push({ start, end });
	}
	return spans;
}

/**
 * The marker a primary scene is measured by: its own scene marker, or, for a scene inherited from a Chapter, that
 * Chapter's marker. Inheritance adds no marker of its own.
 */
export function isPrimaryMarker(row: Pick<PacingRow, 'primaryPath' | 'primaryVia'>, marker: StoryPlotPointMarker): boolean {
	if (!row.primaryPath) return false;
	return marker.target.kind === 'scene' ? marker.target.path === row.primaryPath : !!row.primaryVia?.includes(marker.target.nodeId);
}

/** "Primary scene" on the scene's own marker; on a Chapter's marker, which of its scenes is primary. Null otherwise. */
export function primarySceneLabel(row: Pick<PacingRow, 'primaryPath' | 'primaryVia'>, marker: StoryPlotPointMarker): string | null {
	if (!isPrimaryMarker(row, marker)) return null;
	return marker.target.kind === 'scene' ? 'Primary scene' : `Primary scene: ${stripBinderOrderPrefix(sceneName(row.primaryPath!))}`;
}

export function pacingPosition(position: number): string {
	return `${Number((position * 100).toFixed(1))}%`;
}

export function pacingInterval(start: number, end: number): string {
	return start === end ? pacingPosition(start) : `${pacingPosition(start)}–${pacingPosition(end)}`;
}

function placementStatus(row: PacingRow, basis: PacingBasis): string {
	const window = row.personal ?? row.beat.placement;
	if (!window || basis === 'current' || basis === 'order') return 'Placed';
	const primary = row.markers.find(marker => isPrimaryMarker(row, marker));
	const reference = primary ?? (row.markers.length === 1 ? row.markers[0] : null);
	if (row.beat.kind === 'Moment' && !reference) return 'Multiple placements';
	const start = row.beat.kind === 'Phase' ? row.spans[0]!.start : reference!.position;
	const end = row.beat.kind === 'Phase' ? row.spans.at(-1)!.end : start;
	if (row.beat.kind === 'Moment' ? reference!.start === reference!.end : row.spans.every(span => span.start === span.end)) return 'Approx. boundary';
	const low = window.start / 100, high = window.end / 100;
	if (end < low) return 'Before window';
	if (start > high) return 'After window';
	if (row.beat.kind === 'Phase' && !row.spans.some(span => span.start <= high && span.end >= low)) return 'Gap at window';
	if (start < low || end > high) return 'Crosses window';
	return 'Within window';
}

/** Full manuscript offsets and the same canonical inventory that supplies the Beat Sheet. No view-owned targets. */
export function storyPacing(scenes: readonly StorySceneInput[], definition: StoryStructureDefinition | null,
	inventory: BeatInventory | null, shown: ReadonlySet<string> | null, basis: PacingBasis, projectGoal: number | null,
	chapterGoals?: ReadonlyMap<string, number | null>): StoryPacing {
	const points = (inventory?.beats ?? []).flatMap(entry => entry.node && !entry.planning.omitted ? [{
		nodeId: entry.node.id, label: entry.beat.label, index: entry.beat.index, count: entry.beat.count,
		targets: entry.assignments.map(item => item.kind === 'scene' ? { kind: 'scene' as const, path: item.path }
			: { kind: 'chapter' as const, nodeId: item.nodeId, folderPath: item.path, name: item.name }),
	}] : []);
	const chart = storyStructure(scenes, points, shown, basis, projectGoal, chapterGoals);
	const byNode = new Map<string, StoryPlotPointMarker[]>();
	for (const marker of chart.plotPoints) {
		const list = byNode.get(marker.nodeId);
		if (list) list.push(marker); else byNode.set(marker.nodeId, [marker]);
	}
	const rows = (inventory?.beats ?? []).map((entry): PacingRow => {
		const markers = byNode.get(entry.node?.id ?? '') ?? [];
		const row: PacingRow = { beat: entry.beat, nodeId: entry.node?.id, assignments: entry.assignments, personal: entry.planning.target,
			primaryPath: entry.primary?.status === 'valid' ? entry.primary.assignment?.path : undefined,
			...(entry.primary?.status === 'valid' && entry.primary.assignment?.via && { primaryVia: entry.primary.assignment.via }), markers,
			spans: entry.beat.kind === 'Phase' ? union(markers) : [], status: '', note: '' };
		if (entry.planning.omitted) row.status = 'Omitted';
		else if (entry.status === 'conflict') row.status = 'Identity conflict';
		else if (entry.status === 'missing') row.status = 'Missing card';
		else if (!entry.assignments.length) row.status = 'Unassigned';
		else if (!markers.length) row.status = 'Unmeasurable';
		else if (markers.length < new Set(entry.assignments.map(a => a.kind + ':' + a.path)).size) row.status = 'Partly measured';
		else if (entry.primary && entry.primary.status !== 'valid') row.status = 'Review primary';
		else row.status = placementStatus(row, basis);
		const notes: string[] = [];
		if (row.status !== 'Omitted') {
			if (entry.primary && entry.primary.status !== 'valid') notes.push('Primary scene designation needs review.');
			if (row.status === 'Unmeasurable' || row.status === 'Partly measured') {
				if (!chart.denominator || !scenes.length || !chart.totalWords && (basis === 'target' || basis === 'current'))
					notes.push('No measurable manuscript position on this basis.');
				else {
					const missing = entry.assignments.filter(a => !markers.some(m => m.target.kind === 'scene'
						? a.kind === 'scene' && m.target.path === a.path : m.target.nodeId === a.nodeId));
					notes.push(`Outside the tracked manuscript or empty: ${missing.map(a => a.name).join(', ')}.`);
				}
			}
			if (markers.some(m => m.start === m.end)) notes.push('Zero-length assignment at an approximate boundary.');
			if (row.spans.length > 1) notes.push(`Extent ${pacingInterval(row.spans[0]!.start, row.spans.at(-1)!.end)} with ${row.spans.length} separate covered spans.`);
		}
		row.note = notes.join(' ');
		return row;
	});
	return { ...chart, definition, counts: inventory?.counts ?? null, rows,
		...(inventory?.unresolved.length && { plotPointNotice: `Unresolved plot point identities: ${inventory.unresolved.join(', ')}.` }) };
}
