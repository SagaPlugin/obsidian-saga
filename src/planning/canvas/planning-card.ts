import { beatCardState } from '../planning-model';
import { readSagaCanvasMetadata, type PlanningCanvasObject, type SagaCanvasMetadata } from './planning-canvas-adapter';
import { threadHeaderName, threadRoleLabel } from '../storylines/planning-threads';

export const PLANNING_CARD_TYPES = ['Idea', 'Promise', 'Payoff'] as const;

/** Compact identity only; native body text is never rewritten. */
export function planningDisplayName(node: PlanningCanvasObject): { label: string; tooltip: string } {
	const text = typeof node.data.text === 'string' ? node.data.text : '';
	if (node.type === 'file') return { label: node.filePath?.split('/').pop()?.replace(/\.md$/iu, '') ?? 'Scene', tooltip: node.filePath ?? '' };
	if (node.type === 'group') return { label: typeof node.data.label === 'string' && node.data.label.trim() ? node.data.label : 'Group', tooltip: '' };
	const marker = readSagaCanvasMetadata(node.data);
	if (marker?.kind === 'thread-event') {
		const name = threadHeaderName(text);
		return { label: `${name ?? 'Thread card'} · ${threadRoleLabel(marker)}`, tooltip: text };
	}
	const state = beatCardState(node.data, null);
	if (state) return { label: state.status === 'unresolved' ? 'Unresolved plot point' : state.beat.label, tooltip: text };
	const title = marker?.kind === 'planning-card' ? marker.title?.trim() : '';
	const words = text.trim().split(/\s+/u).filter(Boolean);
	return { label: title || (words.length ? words.slice(0, 6).join(' ') + (words.length > 6 ? '…' : '') : 'Untitled card'), tooltip: text };
}

/** Identity a Card-details content edit is checked against: card ID, Thread ID, or '' for an unmarked card. */
export function cardContentIdentity(node: PlanningCanvasObject): string | null {
	const marker = readSagaCanvasMetadata(node.data);
	if (marker?.kind === 'planning-card') return marker.cardId;
	if (marker?.kind === 'thread-event') return marker.threadId;
	return marker === null && node.data.saga === undefined ? '' : null;
}

export function planningCardEdit(node: PlanningCanvasObject, type: string, category: string, title?: string): SagaCanvasMetadata {
	const marker = readSagaCanvasMetadata(node.data);
	if (node.type !== 'text' || (marker && marker.kind !== 'planning-card')) throw new Error('Select an ordinary native planning card.');
	if (node.data.saga !== undefined && !marker) throw new Error('This card has malformed Saga metadata.');
	if (beatCardState(node.data, null)?.status === 'unresolved') throw new Error('Resolve the plot point identity before editing this card.');
	const old = marker?.kind === 'planning-card' ? marker : null;
	if (old?.plotPointSubtype || old?.type === 'Plot point') {
		if (type !== 'Plot point' || title !== undefined) throw new Error('Canonical plot points keep their dedicated type and title.');
	} else if (!(PLANNING_CARD_TYPES as readonly string[]).includes(type) && (!old || type !== (old.type ?? '')))
		throw new Error('Choose Idea, Promise, or Payoff.');
	return { ...old, kind: 'planning-card', cardId: old?.cardId ?? crypto.randomUUID(), type, category: category.trim(),
		...(title !== undefined ? { title: title.trim() } : {}) };
}
