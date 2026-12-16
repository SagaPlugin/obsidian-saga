import type { PlanningCanvasObject } from './planning-canvas-adapter';

export interface PlanningBox { x: number; y: number; width: number; height: number }
export interface PlanningGeometryChange { id: string; before: PlanningBox; after: PlanningBox }
/** Height of the Chapter Summary band at the top of a Chapter group (`.saga-planning-group-summary-band` in styles.css). */
export const CHAPTER_HEADER_HEIGHT = 120;
/** Cards start this far below a Chapter's top: under the band, with room for a native card's name label above the card. */
export const CHAPTER_CONTENT_INSET = CHAPTER_HEADER_HEIGHT + 50;
/** Content inside a group starts this far below its top: under the Summary band for a Chapter, else the native margin. */
export function groupContentInset(node: PlanningCanvasObject | undefined): number {
	const saga = node?.data.saga;
	return saga && typeof saga === 'object' && (saga as { kind?: unknown }).kind === 'chapter-group' ? CHAPTER_CONTENT_INSET : 55;
}
export function planningBox(node: PlanningCanvasObject): PlanningBox | null {
	const { x, y, width, height } = node.data;
	return [x, y, width, height].every(value => typeof value === 'number' && Number.isFinite(value))
		&& Number(width) > 0 && Number(height) > 0 ? { x: Number(x), y: Number(y), width: Number(width), height: Number(height) } : null;
}
export function boxContains(a: PlanningBox, b: PlanningBox): boolean {
	return a.x <= b.x && a.y <= b.y && a.x + a.width >= b.x + b.width && a.y + a.height >= b.y + b.height;
}
export function boxesOverlap(a: PlanningBox, b: PlanningBox, gap = 0): boolean {
	return a.x < b.x + b.width + gap && a.x + a.width + gap > b.x
		&& a.y < b.y + b.height + gap && a.y + a.height + gap > b.y;
}
