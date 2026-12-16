import { orderBinderPaths } from '../../binder/binder-selection';
import { timelineManuscript, timelineRef } from '../../timeline/timeline-view-model';
import { timelineChapterFolder, timelineChapterFolders } from '../../timeline/events/timeline-event';
import { buildTimelineEventEdit, readTimelineEventNote, timelineEventValue, type TimelineEventChanges } from '../../timeline/events/timeline-event-edit';
import { beyondChapterNumbers, storedEventChapter } from '../manuscript-cut';
import type { ManuscriptTopology } from './topology';
import { manuscriptOption, manuscriptTitle, type ManuscriptImpacts } from './impact';

/**
 * The manuscript before and after the plan. Chapters are numbered without cut scenes (manuscript content
 * exclusion): `cutBefore` reads the current marks, `cutAfter` the marks the plan writes, so a cut Chapter the plan
 * moves keeps having no number.
 */
export function restructuringManuscripts(root: string, scenes: readonly string[], topology: ManuscriptTopology,
	cutBefore: (path: string) => boolean = () => false, cutAfter: (path: string) => boolean = cutBefore) {
	const paths = new Set(scenes.map(topology.activePath));
	if (topology.continuation) paths.add(topology.continuation);
	const afterScenes = orderBinderPaths([...paths]);
	return { root, before: timelineManuscript(root, scenes, cutBefore), after: timelineManuscript(root, afterScenes, cutAfter),
		/** Every folder directly holding a scene after the plan, numbered or cut. */
		afterChapterFolders: new Set(timelineChapterFolders(root, afterScenes, () => false)) };
}

interface EventContext {
	topology: ManuscriptTopology; manuscripts: ReturnType<typeof restructuringManuscripts>;
	splitScene: string | null; splitChapter: string | null;
	resolve: (target: string, source: string) => string | null;
	/**
	 * Manuscript content exclusion: the cut Chapter an Event is remembered for (pre-plan path), and the decisions
	 * this plan makes for the cut record (an Event path → the cut Chapter to remember, or null to forget it).
	 */
	remembered?: (eventPath: string) => string | null;
	cutRecord?: Map<string, string | null>;
	/** Stored numbers beyond the manuscript that this plan must raise (`restructuringBeyondNumbers`). */
	beyond?: ReadonlyMap<number, number>;
}

/**
 * The plan's answer for Chapter-only Events whose number is beyond the manuscript (`beyondChapterNumbers`). The second
 * part of a split Chapter is existing text, so it counts as an existing Chapter, never as the one an Event waits for.
 */
export function restructuringBeyondNumbers(events: readonly { path: string; raw: string }[], context: EventContext): ReadonlyMap<number, number> {
	const { topology, manuscripts: { before, after } } = context, folders = after.chapters.map(chapter => chapter.folder);
	const known = before.chapters.map(chapter => topology.activePath(chapter.folder));
	const numbers = events.flatMap(event => {
		const { values } = readTimelineEventNote(event.raw), stored = storedEventChapter(values);
		return stored !== null && !timelineRef(timelineEventValue(values, 'scene'), event.path, context.resolve) ? [stored] : [];
	});
	return beyondChapterNumbers(numbers, known, folders, topology.chapter === null ? [] : [topology.chapter]);
}

/** Source ordinals address original Chapter folders. Only the projected folder's ordinal
 * is written back. An absent Chapter stays absent even when the scene moves to a new one.
 *
 * An Event with a Scene is in that Scene's Chapter (the reading rule in `timelineEventItem`), so its stored number is
 * brought up to date from the Scene, never compared with it. Its Scene being missing or outside the manuscript, the
 * Event has no Chapter and its note is left as it is.
 *
 * Without a Scene, a stored value that names no Chapter never refuses the plan: text and 0 are kept, and a number beyond
 * the manuscript is kept or raised by `beyond`.
 *
 * A Chapter the plan leaves cut has no number: the Event's Chapter is left empty and the connection remembered
 * (reviewed). A remembered cut Chapter that the plan makes active again gets its number written back.
 */
export function restructureEvent(path: string, raw: string, context: EventContext, review: ManuscriptImpacts) {
	const values = readTimelineEventNote(raw).values;
	const { topology, manuscripts: { before, after } } = context;
	const property = (field: 'scene' | 'chapter') => {
		if (Object.keys(values).filter(key => key.toLowerCase() === field).length > 1) throw new Error('Duplicate ' + field + ' in ' + path);
		return timelineEventValue(values, field);
	};
	const rawScene = property('scene'), rawChapter = property('chapter');
	const scene = timelineRef(rawScene, path, context.resolve);
	const chapter = rawChapter === undefined || rawChapter === null || rawChapter === '' ? null
		: typeof rawChapter === 'number' || typeof rawChapter === 'string' && rawChapter.trim() ? Number(rawChapter) : NaN;
	const originalFolder = chapter === null ? null : before.chapters[chapter - 1]?.folder;
	const invalidChapter = chapter !== null && (!Number.isSafeInteger(chapter) || !originalFolder);
	const sceneInScope = scene?.path && before.sceneIndex.has(scene.path) ? scene.path : null;
	if (scene && !sceneInScope) return raw;
	let finalScene = sceneInScope && topology.activePath(sceneInScope);
	const sceneSplit = !!sceneInScope && sceneInScope === context.splitScene && !!topology.continuation;
	if (!scene && invalidChapter) {
		const raised = chapter === null ? undefined : context.beyond?.get(chapter);
		return raised === undefined ? raw : buildTimelineEventEdit(raw, { chapter: raised }) ?? raw;
	}
	const changes: TimelineEventChanges = {};
	if (sceneSplit) {
		finalScene = review.choose({ key: 'event-scene/' + path, group: 'Timeline Events', subject: manuscriptTitle(path), consequence: 'Choose the scene that contains this Event.',
			defaultValue: finalScene!, options: [finalScene!, topology.continuation!].map(value => manuscriptOption(value)) });
	} else if (sceneInScope && topology.absorbed.has(sceneInScope))
		review.add({ key: 'event-scene/' + path, group: 'Timeline Events', subject: manuscriptTitle(path), consequence: 'The Event moves from “' + manuscriptTitle(sceneInScope) + '” to “' + manuscriptTitle(finalScene!) + '”.' });
	if (sceneInScope && finalScene && sceneInScope !== finalScene) {
		if (/[#|[\]]/u.test(finalScene)) throw new Error('The new Event scene path cannot be represented: ' + finalScene);
		changes.scene = '[[' + finalScene.replace(/\.md$/iu, '') + ']]';
	}
	// The folder holding a scene after the plan when it is a cut Chapter (a Chapter with no number).
	const cutChapterOf = (scenePath: string) => {
		const folder = timelineChapterFolder(context.manuscripts.root, scenePath);
		return folder && context.manuscripts.afterChapterFolders.has(folder) && !after.chapters.some(c => c.folder === folder) ? folder : null;
	};
	const remembered = chapter === null && context.cutRecord ? context.remembered?.(path) ?? null : null;
	if (remembered) {
		const target = finalScene ? after.chapters[(after.sceneChapter.get(finalScene) ?? 0) - 1]?.folder ?? cutChapterOf(finalScene) : topology.activePath(remembered);
		const ordinal = target ? after.chapters.find(c => c.folder === target)?.number : undefined;
		if (ordinal) { changes.chapter = ordinal; context.cutRecord!.set(path, null); }
		else if (target && target !== remembered) context.cutRecord!.set(path, target);
	}
	// Stored text that isn't a Chapter number is kept; with a Scene, a number that fits no Chapter is corrected.
	const sceneChapter = !!finalScene && chapter !== null && Number.isSafeInteger(chapter) && chapter > 0;
	if (finalScene ? sceneChapter : originalFolder) {
		let folder = originalFolder ? topology.activePath(originalFolder) : '';
		if (finalScene) folder = after.chapters[(after.sceneChapter.get(finalScene) ?? 0) - 1]?.folder ?? cutChapterOf(finalScene) ?? '';
		else if (originalFolder && originalFolder === context.splitChapter && topology.chapter)
			folder = review.choose({ key: 'event-chapter/' + path, group: 'Timeline Events', subject: manuscriptTitle(path), consequence: 'This Event has a Chapter and no Scene. Choose its Chapter after the split.',
				defaultValue: folder, options: [folder, topology.chapter].map(value => manuscriptOption(value)) });
		else if (originalFolder && topology.absorbed.has(originalFolder))
			review.add({ key: 'event-chapter/' + path, group: 'Timeline Events', subject: manuscriptTitle(path), consequence: 'The separate span of “' + manuscriptTitle(originalFolder) + '” becomes part of “' + manuscriptTitle(folder) + '”.' });
		const ordinal = after.chapters.find(c => c.folder === folder)?.number;
		if (ordinal) { if (chapter !== ordinal) changes.chapter = ordinal; }
		else if (folder && context.cutRecord && context.manuscripts.afterChapterFolders.has(folder)) {
			// Its Chapter is cut after the plan: no number to store, so the Event stays connected through the cut record.
			changes.chapter = null;
			context.cutRecord.set(path, folder);
			review.add({ key: 'event-cut/' + path, group: 'Timeline Events', subject: manuscriptTitle(path),
				consequence: 'Its Chapter “' + manuscriptTitle(folder) + '” is cut from the manuscript: the Chapter is left empty and is written back when the Chapter returns.' });
		} else if (finalScene) changes.chapter = null; // A scene directly in the manuscript root has no Chapter.
		else throw new Error('Cannot preserve the Chapter of ' + path);
	}
	return buildTimelineEventEdit(raw, changes) ?? raw;
}
