import { configuredPathContains, configuredPathKey } from '../../core/projects';
import { newHistoryId, parseHistory, serializeHistory } from '../../lore/history/lore-history-model';
import type { HistoryOwnerDomain } from '../../lore/history/storage/lore-history-owner';
import { manuscriptOption, manuscriptTitle, type ManuscriptImpacts } from './impact';
import type { ManuscriptTopology } from './topology';

export interface HistoryProjection {
	projectId: string;
	/** The project's manuscript root before and after the operation (restructuring never moves it). */
	root: string;
	topology: ManuscriptTopology;
	/** Stable IDs of absorbed scenes mapped to the survivor's ID. */
	absorbedIds: ReadonlyMap<string, string>;
	/** Scene split: the original's ID and the continuation's ID and final path. */
	split: { sourceId: string; continuationId: string; continuation: string } | null;
	/** Chapter split: the original Chapter's original path and the new Chapter's final path. */
	chapterSplit: { from: string; to: string } | null;
	survivorPath: string | null;
}

const relative = (root: string, path: string) => {
	const key = configuredPathKey(root);
	return key ? path.slice(key.length + 1) : path;
};
const absolute = (root: string, path: string) => configuredPathKey(root) ? `${configuredPathKey(root)}/${path}` : path;

/**
 * One History document under the reviewed projection. Intact moves update locator hints and
 * Chapter folder paths (the History writer's own rename rule); scene identity stays authoritative.
 * Absorbed anchors move to the survivor with a review item; a split offers the new Scene or
 * Chapter for anchors on the original. Event anchors and World facts are never touched.
 */
export function restructureHistory(path: string, raw: string, owner: HistoryOwnerDomain, projection: HistoryProjection, review: ManuscriptImpacts): string {
	const document = parseHistory(raw, owner), original = serializeHistory(document);
	const { topology, projectId, root } = projection;
	const label = (state: { id: string }) => `${path.slice(path.lastIndexOf('/') + 1).replace(/\.json$/iu, '')} · ${state.id}`;
	for (const cell of document.values) cell.sourcePath = topology.physicalPath(cell.sourcePath);
	for (const capture of document.recoveryCaptures) capture.sourcePath = topology.physicalPath(capture.sourcePath);
	for (const state of document.states) {
		const anchor = state.anchor;
		if (anchor.kind === 'event') { anchor.pathHint = topology.physicalPath(anchor.pathHint); continue; }
		if (anchor.kind === 'scene' && anchor.projectId === projectId) {
			const survivor = projection.absorbedIds.get(anchor.sceneId);
			if (survivor && projection.survivorPath) {
				review.add({ key: `history/${path}/${state.id}`, group: 'Lore history', subject: label(state),
					consequence: `This state moves from “${manuscriptTitle(anchor.pathHint)}” to “${manuscriptTitle(projection.survivorPath)}”. States from different scenes now share one position.` });
				anchor.sceneId = survivor; anchor.pathHint = projection.survivorPath;
				continue;
			}
			if (projection.split && anchor.sceneId === projection.split.sourceId) {
				const final = topology.activePath(anchor.pathHint);
				const choice = review.choose({ key: `history/${path}/${state.id}`, group: 'Lore history', subject: label(state),
					consequence: 'Choose the scene this state is anchored to after the split.', defaultValue: 'original',
					options: [manuscriptOption(final, 'original'), manuscriptOption(projection.split.continuation, 'new')] });
				if (choice === 'new') { anchor.sceneId = projection.split.continuationId; anchor.pathHint = projection.split.continuation; }
				else anchor.pathHint = final;
				continue;
			}
			anchor.pathHint = topology.activePath(anchor.pathHint);
		} else if (anchor.kind === 'chapter' && anchor.projectId === projectId) {
			const full = absolute(root, anchor.relativeFolderPath);
			if (!configuredPathContains(root, full)) continue;
			let final = topology.activePath(full);
			if (topology.absorbed.has(full)) {
				review.add({ key: `history/${path}/${state.id}`, group: 'Lore history', subject: label(state),
					consequence: `This Chapter state moves from “${manuscriptTitle(full)}” to “${manuscriptTitle(final)}”. The separate Chapter span is merged.` });
			} else if (projection.chapterSplit && full === projection.chapterSplit.from) {
				const choice = review.choose({ key: `history/${path}/${state.id}`, group: 'Lore history', subject: label(state),
					consequence: 'Choose the Chapter this state is anchored to after the split.', defaultValue: 'original',
					options: [manuscriptOption(final, 'original'), manuscriptOption(projection.chapterSplit.to, 'new')] });
				if (choice === 'new') final = projection.chapterSplit.to;
			}
			if (!configuredPathContains(root, final) || final === configuredPathKey(root))
				throw new Error(`The History Chapter anchor in ${path} would leave the manuscript.`);
			anchor.relativeFolderPath = relative(root, final);
		}
	}
	if (serializeHistory(document) === original) return raw;
	document.revision++; document.lastOperationId = newHistoryId('operation');
	return serializeHistory(document);
}
