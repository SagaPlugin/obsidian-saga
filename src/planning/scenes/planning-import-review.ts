import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { chapterAtCard, chapterFolder, chapterForScenePath } from '../planning-model';
import type { ScrivenerProposal } from '../../scrivener/scrivener-proposal';

/** Verify the actual managed cards and connections before declaring Planning complete. */
export function reviewImportedCanvas(plan: ScrivenerProposal, snapshot: PlanningCanvasSnapshot) {
	const root = plan.manuscriptRoot, problems: string[] = [], omissions: string[] = [];
	const groups = new Map<string, typeof snapshot.nodes[number][]>();
	const cards = new Map<string, typeof snapshot.nodes[number][]>();
	for (const node of snapshot.nodes) {
		const folder = chapterFolder(node, root), marker = readSagaCanvasMetadata(node.data);
		if (folder) { const list = groups.get(folder) ?? []; list.push(node); groups.set(folder, list); }
		if (marker?.kind === 'scene') { const list = cards.get(marker.sceneId) ?? []; list.push(node); cards.set(marker.sceneId, list); }
	}
	const summaries = [];
	for (const folder of plan.folders) {
		const matches = groups.get(folder.path) ?? [];
		if (folder.chapterCandidate && matches.length !== 1) problems.push('Expected one connected Chapter for ' + folder.path);
		if (!folder.synopsis) continue;
		const node = matches.length === 1 ? matches[0] : undefined;
		const marker = node && readSagaCanvasMetadata(node.data);
		if (!node || marker?.kind !== 'chapter-group') {
			omissions.push(`The synopsis of ${folder.path} was not transferred: the folder has no connected Chapter group.`);
		} else if (marker.summary && marker.summary !== folder.synopsis) {
			omissions.push(`The synopsis of ${folder.path} was not transferred: its Chapter group already has a different summary.`);
		} else if (marker.summary !== folder.synopsis) summaries.push({ node, marker, summary: folder.synopsis });
	}
	for (const scene of plan.scenes) {
		const matches = cards.get(scene.sceneId) ?? [], node = matches[0];
		if (!node || matches.length !== 1 || (node.linkedFilePath ?? node.filePath) !== scene.path) {
			problems.push('Managed scene card needs reconciliation: ' + scene.path); continue;
		}
		const at = chapterAtCard(snapshot, node.id, root);
		if (at.ambiguous || at.chapter?.id !== chapterForScenePath(snapshot, root, scene.path)?.id) problems.push('Check Chapter placement: ' + scene.path);
	}
	return { problems, omissions, summaries };
}
