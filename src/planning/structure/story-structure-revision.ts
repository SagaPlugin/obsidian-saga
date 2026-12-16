import { readSagaCanvasMetadata, type PlanningCanvasSnapshot } from '../canvas/planning-canvas-adapter';
import { plotPointColor } from '../canvas/planning-colors';
import { beatText } from '../planning-model';
import { customCardFields, isCustomId, storedCustomBeat } from './custom-story-structures';
import type { StoryStructureDefinition } from './planning-plot-structures';

/** Stored display fields are also the recovery baseline if settings were saved before Canvas closed. */
export function revisionCardChanges(snapshot: PlanningCanvasSnapshot, incoming: StoryStructureDefinition) {
	const points = new Map(incoming.points.map(b => [b.subtype, b]));
	const seen = new Set<string>();
	return snapshot.nodes.flatMap(node => {
		if (!isCustomId(incoming.id) || node.type !== 'text') return [];
		const raw = node.data.saga;
		if (!raw || typeof raw !== 'object' || !('plotPointStructure' in raw) || raw.plotPointStructure !== incoming.id) return [];
		const marker = readSagaCanvasMetadata(node.data);
		const old = marker?.kind === 'planning-card' && marker.type === 'Plot point' && storedCustomBeat(marker);
		if (!old || marker?.kind !== 'planning-card' || typeof node.data.text !== 'string') throw new Error(`Resolve conflicting custom beat card ${node.id} before updating.`);
		if (seen.has(old.subtype)) throw new Error(`Resolve duplicate cards for ${old.label} before updating.`);
		seen.add(old.subtype);
		const next = points.get(old.subtype);
		if (!next) return [];
		const expectedText = node.data.text, expectedColor = node.data.color;
		const { nameLine, separator, synopsis } = beatText(expectedText, old.label);
		const text = old.label !== next.label && nameLine !== null
			? nameLine.replace(old.label, () => next.label) + separator + synopsis : expectedText;
		const saga = { ...marker, ...customCardFields(next) };
		const oldColor = plotPointColor(old.index, old.count), newColor = plotPointColor(next.index, next.count);
		const color = typeof expectedColor === 'string' && expectedColor.toUpperCase() === oldColor && oldColor !== newColor ? newColor : undefined;
		if (JSON.stringify(saga) === JSON.stringify(marker) && text === expectedText && color === undefined) return [];
		return [{ nodeId: node.id, expected: marker, expectedText, expectedColor, saga, text, color }];
	}).sort((a, b) => a.nodeId.localeCompare(b.nodeId));
}
