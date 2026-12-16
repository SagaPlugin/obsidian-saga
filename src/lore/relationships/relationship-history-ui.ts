import { TFile, TFolder } from 'obsidian';
import type SagaPlugin from '../../main';
import { stripBinderOrderPrefix } from '../../binder/binder-items';
import { anchorKey } from '../../planning/knowledge/knowledge-model';
import { SAGA_SCENE_ID_PROPERTY } from '../../planning/scenes/planning-scene-identity';
import { manuscriptScenePaths } from '../../timeline/events/timeline-event';
import { TIMELINE_EVENT_PROPERTIES } from '../../timeline/events/timeline-event-edit';
import { EVENT_ID_PROPERTY } from '../../timeline/events/timeline-event-identity';
import { timelineEventFiles, timelineSourceMembers } from '../../timeline/timeline-chronology-source';
import { parseTimelineLink } from '../../timeline/timeline-view-model';
import type { RelationshipBecomes } from './relationship-history';
import {
	presentedLabel, relationshipChain, relationshipChanges, type LoreRelationship, type RelationshipAnchor, type RelationshipChainPeriod,
	type RelationshipOwner, type RelationshipSide, type RelationshipType,
} from './relationship-model';

/**
 * Presentation of relationship history in Lore Details, the dialogs and Event Details
 * (docs/lore-relationships.md#relationship-history). Anchor titles come from the metadata cache of the owner's Events
 * folders and manuscripts, only for the anchors asked for: no chronology acquisition and no file read.
 */
export interface AnchorTitle { title: string; path: string | null; kind: 'event' | 'scene' }
const sceneTitle = (path: string) => stripBinderOrderPrefix(path.split('/').pop()!.replace(/\.md$/iu, ''));

function eventsFolder(plugin: SagaPlugin, projectId: string): TFolder | null {
	const scope = plugin.getEffectiveTimelineScope(projectId);
	const folder = scope.status === 'ready' && scope.folder ? plugin.app.vault.getAbstractFileByPath(scope.folder + '/Events') : null;
	return folder instanceof TFolder ? folder : null;
}
export function anchorTitles(plugin: SagaPlugin, owner: RelationshipOwner, anchors: readonly RelationshipAnchor[]): Map<string, AnchorTitle> {
	const wanted = new Map(anchors.map(anchor => [anchorKey(anchor), anchor])), result = new Map<string, AnchorTitle>();
	if (!wanted.size) return result;
	const kinds = new Set([...wanted.values()].map(anchor => anchor.kind));
	const cache = plugin.app.metadataCache;
	for (const project of timelineSourceMembers(plugin.settings, owner)) {
		const events = kinds.has('event') ? eventsFolder(plugin, project.id) : null;
		if (events) for (const file of timelineEventFiles(events)) {
			const id: unknown = cache.getFileCache(file)?.frontmatter?.[EVENT_ID_PROPERTY];
			const key = typeof id === 'string' ? anchorKey({ kind: 'event', projectId: project.id, eventId: id }) : '';
			if (wanted.has(key)) result.set(key, { title: file.basename, path: file.path, kind: 'event' });
		}
		if (kinds.has('scene') && project.manuscriptRoot) for (const path of manuscriptScenePaths(plugin.app, project.manuscriptRoot)) {
			const file = plugin.app.vault.getAbstractFileByPath(path);
			const id: unknown = file instanceof TFile ? cache.getFileCache(file)?.frontmatter?.[SAGA_SCENE_ID_PROPERTY] : null;
			const key = typeof id === 'string' ? anchorKey({ kind: 'scene', projectId: project.id, sceneId: id }) : '';
			if (wanted.has(key)) result.set(key, { title: sceneTitle(path), path, kind: 'scene' });
		}
		if (result.size === wanted.size) break;
	}
	for (const [key, anchor] of wanted) if (!result.has(key))
		result.set(key, { title: anchor.kind === 'event' ? 'a missing Event' : 'a missing Scene', path: null, kind: anchor.kind });
	return result;
}
/** The anchors' titles for relationships with history; nothing is read for the others. */
export function relationshipAnchorTitles(plugin: SagaPlugin, owner: RelationshipOwner, relationships: readonly LoreRelationship[]): Map<string, AnchorTitle> {
	return anchorTitles(plugin, owner, relationships.flatMap(relationship => relationship.history ? relationshipChanges(relationship).map(change => change.anchor) : []));
}
export function anchorPhrase(anchor: RelationshipAnchor, titles: ReadonlyMap<string, AnchorTitle>): string {
	const title = titles.get(anchorKey(anchor));
	return title ? (title.path ? (anchor.kind === 'scene' ? 'Scene ' : '') + title.title : title.title) : anchor.kind === 'event' ? 'an Event' : 'a Scene';
}

/** Which side the note is on in the record. */
export function noteSide(relationship: Pick<LoreRelationship, 'source'>, path: string): RelationshipSide {
	return relationship.source.path.toLowerCase() === path.toLowerCase() ? 'source' : 'target';
}
const opposite = (side: RelationshipSide): RelationshipSide => side === 'source' ? 'target' : 'source';
/** A period as the note reads it: its presented label, or `Ended`. */
export function periodLabel(period: Pick<RelationshipChainPeriod, 'typeId' | 'reversed'>, side: RelationshipSide, types: readonly RelationshipType[]): string {
	if (period.typeId === null) return 'Ended';
	const type = types.find(entry => entry.id === period.typeId);
	if (!type) return 'Unknown type';
	return presentedLabel(type, type.directionality === 'mutual' ? 'source' : period.reversed ? opposite(side) : side);
}
/** One line of history for a tooltip: `Friend of → Enemy of at Betrayal`, from the note's side. Empty without history. */
export function relationshipHistoryLine(relationship: LoreRelationship, side: RelationshipSide, types: readonly RelationshipType[], titles: ReadonlyMap<string, AnchorTitle>): string {
	if (!relationship.history) return '';
	return relationshipChain(relationship).map((period, i) => {
		const label = periodLabel(period, side, types);
		return !period.from ? label : i === 0 ? `${label} from ${anchorPhrase(period.from.anchor, titles)}` : `${label} at ${anchorPhrase(period.from.anchor, titles)}`;
	}).join(' → ');
}

/** The Ended choice in a **Becomes** list. */
export const ENDED_CHOICE = 'ended';
/** A period as a dialog choice (`typeId|side`, read from the note), or Ended. A mutual type is one choice. */
export function choiceOfPeriod(period: Pick<RelationshipChainPeriod, 'typeId' | 'reversed'>, side: RelationshipSide, types: readonly RelationshipType[]): string {
	if (period.typeId === null) return ENDED_CHOICE;
	const type = types.find(entry => entry.id === period.typeId);
	return period.typeId + '|' + (type?.directionality === 'mutual' ? 'source' : period.reversed ? opposite(side) : side);
}
/** A dialog choice as what the record becomes, against the record's source and target. */
export function becomesOfChoice(choice: string, side: RelationshipSide, types: readonly RelationshipType[]): RelationshipBecomes {
	if (choice === ENDED_CHOICE) return { ended: true };
	const [typeId, reads] = choice.split('|') as [string, RelationshipSide];
	const type = types.find(entry => entry.id === typeId);
	if (!type) throw new Error('That relationship type was removed. Choose another.');
	return { typeId, reversed: type.directionality === 'directional' && reads !== side };
}
/** The Event a Scene's Timeline Events link to, from the metadata cache: the suggestion when a Scene is chosen as an anchor. */
export function sceneEvents(plugin: SagaPlugin, projectId: string, scenePath: string): TFile[] {
	const folder = eventsFolder(plugin, projectId);
	if (!folder) return [];
	return timelineEventFiles(folder).filter(file => {
		const link = parseTimelineLink(plugin.app.metadataCache.getFileCache(file)?.frontmatter?.[TIMELINE_EVENT_PROPERTIES.scene]);
		return !!link && plugin.app.metadataCache.getFirstLinkpathDest(link.target, file.path)?.path === scenePath;
	});
}
