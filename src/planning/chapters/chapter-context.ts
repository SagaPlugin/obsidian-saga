/**
 * What a Chapter's scenes contribute to it, derived on read. Nothing here is an assignment: connecting a scene's plot
 * point to the Chapter would hand it to every other scene in the Chapter (Chapter inheritance) and count in the Beat
 * Sheet and Pacing, so these values are only ever shown, with the scenes they come from.
 */
import { compareBinderPaths } from '../../binder/binder-selection';
import { configuredPathContains } from '../../core/projects';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { chapterFolder, connectedPlotPoints, containingGroups } from '../planning-model';
import { sceneThreadCards } from '../storylines/planning-thread-projection';
import type { ThreadEventMarker } from '../storylines/planning-threads';
import type { PlotPointBeat, StoryCatalogueResolver } from '../structure/planning-plot-structures';

/**
 * The Chapter's scene cards in Binder order. A connected Chapter holds the scenes of its manuscript folder at any
 * depth, as Chapter inheritance does, wherever their cards lie; a group without a folder holds the cards inside it.
 */
export function chapterSceneCards(snapshot: PlanningCanvasSnapshot, chapter: PlanningCanvasObject, manuscriptRoot: string): PlanningCanvasObject[] {
	const folder = chapterFolder(chapter, manuscriptRoot);
	return snapshot.nodes.filter(node => node.type === 'file' && readSagaCanvasMetadata(node.data)?.kind === 'scene'
		&& (folder ? !!node.filePath && configuredPathContains(folder, node.filePath)
			: containingGroups(snapshot, node.id).some(group => group.id === chapter.id)))
		.sort((left, right) => compareBinderPaths(left.filePath ?? '', right.filePath ?? ''));
}

export interface ChapterScenePoint {
	readonly node: PlanningCanvasObject;
	readonly beat: PlotPointBeat;
	readonly label: string;
	readonly scenes: readonly PlanningCanvasObject[];
}

/** Plot points assigned directly to the Chapter's scenes, once per beat in beat order, with those scenes. */
export function chapterScenePlotPoints(snapshot: PlanningCanvasSnapshot, scenes: readonly PlanningCanvasObject[],
	resolve?: StoryCatalogueResolver): ChapterScenePoint[] {
	const points = new Map<string, { node: PlanningCanvasObject; beat: PlotPointBeat; label: string; scenes: PlanningCanvasObject[] }>();
	for (const scene of scenes) for (const { node, beat, label } of connectedPlotPoints(snapshot, scene.id, resolve)) {
		const entry = points.get(node.id);
		if (entry) entry.scenes.push(scene); else points.set(node.id, { node, beat, label, scenes: [scene] });
	}
	return [...points.values()].sort((left, right) => left.beat.index - right.beat.index);
}

export interface ChapterThread {
	readonly threadId: string;
	/** Every Thread card behind the entry, once. */
	readonly cards: readonly { card: PlanningCanvasObject; marker: ThreadEventMarker }[];
	/** Whether a card is connected to the Chapter group itself. */
	readonly own: boolean;
	readonly scenes: readonly PlanningCanvasObject[];
}

/** Threads whose cards touch the Chapter group or one of its scene cards, in Canvas order. */
export function chapterThreads(snapshot: PlanningCanvasSnapshot, chapter: PlanningCanvasObject, scenes: readonly PlanningCanvasObject[]): ChapterThread[] {
	const threads = new Map<string, { threadId: string; cards: { card: PlanningCanvasObject; marker: ThreadEventMarker }[]; own: boolean; scenes: PlanningCanvasObject[] }>();
	for (const holder of [chapter, ...scenes]) for (const card of sceneThreadCards(snapshot, holder.id)) {
		const marker = readSagaCanvasMetadata(card.data);
		if (marker?.kind !== 'thread-event') continue;
		let entry = threads.get(marker.threadId);
		if (!entry) threads.set(marker.threadId, entry = { threadId: marker.threadId, cards: [], own: false, scenes: [] });
		if (!entry.cards.some(item => item.card.id === card.id)) entry.cards.push({ card, marker });
		if (holder === chapter) entry.own = true;
		else if (!entry.scenes.includes(holder)) entry.scenes.push(holder);
	}
	return [...threads.values()];
}
