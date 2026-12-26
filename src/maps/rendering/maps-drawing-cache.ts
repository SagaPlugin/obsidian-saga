import type { MapDocument } from '../maps-model';
import type { PhysicalPath } from './maps-render-model';

/** What is derived to draw one map: its compositions and their fragments, its areas' borders, and the lines it hands its children. */
export interface DrawingParts { entries: Map<string, PhysicalPath[]>; areas: Map<string, string>; lines: Map<string, string>; }
export interface KeptDrawing extends DrawingParts { /** Something was derived into the parts: weigh them again. */ grown(): void; }
interface Held { drawing: KeptDrawing; content: string; bytes: number; }
/** Measured on 217 saved maps: a Region to World drawing holds 1 to 9 million characters, its file 2.5 to 8. */
export const DRAWING_LIMITS = { bytes: 96 * 1024 * 1024, maps: 24 };
export const presentationStamp = (doc: Pick<MapDocument, 'revision' | 'layers'>): string => `${doc.revision}:${doc.layers.map(l => `${l.id}@${l.revision}`).join(',')}`;

const links = new WeakMap<object, { drawings: MapsDrawings; mapId: string; content: string; stamp: string }>();
/** The drawing kept for this document's file text, while the document still carries the revisions it was read with. */
export function keptDrawing(document: MapDocument, stamp: string): KeptDrawing | null {
	const link = links.get(document); return link?.stamp === stamp ? link.drawings.open(link.mapId, link.content) : null;
}
/** One store's drawings of Region to World maps, shared by every copy of the same file text and disposed with the store.
 * A drawing follows from the stored text alone, so the exact text is its key: a map edited, reloaded or changed outside Saga has another text and
 * never finds the drawing it had. No document is held. Linked documents are not edited in place; an edit is made on a copy, which has no link.
 * Settlements stay out: one Village's paths alone take 10 million characters, before its buildings. */
export class MapsDrawings {
	private held = new Map<string, Held>();
	private disposed = false;
	link(document: MapDocument, content: string): void {
		if (!this.disposed && document.generator.v2 && document.scale !== 'city') links.set(document, { drawings: this, mapId: document.mapId, content, stamp: presentationStamp(document) });
	}
	open(mapId: string, content: string): KeptDrawing | null {
		if (this.disposed) return null;
		let held = this.held.get(mapId);
		if (held?.content !== content) {
			const made: Held = { content, bytes: content.length, drawing: { entries: new Map(), areas: new Map(), lines: new Map(), grown: () => { this.weigh(mapId, made); } } };
			held = made;
		}
		this.held.delete(mapId); this.held.set(mapId, held); this.trim();
		return held.drawing;
	}
	private weigh(mapId: string, held: Held): void {
		// A leaf may still show a drawing that was dropped or replaced; it keeps it for itself.
		if (this.held.get(mapId) !== held) return;
		const seen = new Set<string>(), { entries, areas, lines } = held.drawing;
		for (const paths of entries.values()) for (const { path, shaped, clipShape } of paths) { seen.add(path); if (shaped) seen.add(shaped); if (clipShape) seen.add(clipShape); }
		for (const line of [...areas.values(), ...lines.values()]) seen.add(line);
		// Measured heap is about one and a half bytes a character.
		let characters = 0; for (const text of seen) characters += text.length;
		held.bytes = held.content.length + characters * 1.5; this.trim();
	}
	private trim(): void {
		let bytes = 0; for (const held of this.held.values()) bytes += held.bytes;
		for (const [mapId, held] of this.held) { if (bytes <= DRAWING_LIMITS.bytes && this.held.size <= DRAWING_LIMITS.maps) break; this.held.delete(mapId); bytes -= held.bytes; }
	}
	dispose(): void { this.disposed = true; this.held.clear(); }
}
