import { areaBrushStroke } from '../rendering/maps-area-polygons';
import { influenceCell, influenceGrids, INFLUENCE_GROUPS, INFLUENCE_STRENGTHS, type InfluenceDrawing, type InfluenceGrids, type InfluenceGroup, type InfluenceStrength } from './maps-influence';
import { emptyInfluenceCells, influenceOutline, paintInfluenceLoop, paintInfluenceStroke } from './maps-influence-paint';
import type { MapPoint } from '../maps-model';
import { areaBrushRadius } from '../rendering/maps-v2-area-tools';
import { geometryPath } from '../landscape/maps-v2-validation';

/** The canvas's private draft. Only Apply, in `MapsView`, writes it; everything here dies with the leaf's edit. */
export type InfluenceTool = typeof INFLUENCE_GROUPS[InfluenceGroup][number];
export interface InfluenceDraft { grids: InfluenceGrids; group: InfluenceGroup; tool: InfluenceTool; strength: InfluenceStrength; shape: 'brush' | 'lasso'; erase: boolean; size: number; undo: { group: InfluenceGroup; cells: Uint8Array | undefined; /** Water as it was, where painting Land took ground back from a Lake. */ water?: Uint8Array | undefined }[]; }
/** The brushes this release offers. A brush appears here only once generation honours it, so nothing painted can be silently ignored. */
export const INFLUENCE_BRUSHES: readonly (readonly [InfluenceGroup, InfluenceTool, string, string])[] = [['land', 'land', 'Land', 'mountain-snow'], ['land', 'sea', 'Sea', 'waves'], ['relief', 'mountains', 'Mountains', 'mountain'], ['relief', 'highlands', 'Highlands', 'trending-up'], ['relief', 'lowlands', 'Lowlands', 'trending-down'], ['water', 'lake', 'Lake', 'droplets'], ['water', 'river', 'River', 'spline'], ['cover', 'forest', 'Forest', 'trees'], ['cover', 'desert', 'Desert', 'sun']];
/** Spacing of the shared brush-size progression: broad guidance wants a broader brush than an area's. */
const BRUSH_SPACING = .02;
const UNDO_STEPS = 32;
export function influenceDraft(drawing: InfluenceDrawing | undefined): InfluenceDraft { return { grids: influenceGrids(drawing), group: 'land', tool: 'land', strength: 'firm', shape: 'brush', erase: false, size: 6, undo: [] }; }
const cellValues = (group: InfluenceGroup): number[] => Array.from({ length: INFLUENCE_GROUPS[group].length * INFLUENCE_STRENGTHS.length }, (_, k) => k + 1);
export function undoInfluence(draft: InfluenceDraft): boolean {
	const step = draft.undo.pop(); if (!step) return false;
	if (step.cells) draft.grids[step.group] = step.cells; else delete draft.grids[step.group];
	if (step.water) draft.grids.water = step.water; return true;
}
/** Land painted on a Lake takes that ground back, however the Land beneath it was painted: an island is drawn this way. Land and Lake can't both hold a cell by being separate groups alone, because
 * Lake painted over Land must stay a lake and the grid keeps no order between groups. The latest gesture decides, and the gesture's one Undo restores both. Returns whether any Lake went. */
export function landOverLake(draft: InfluenceDraft, paint: (cells: Uint8Array) => void): boolean {
	const water = draft.grids.water; if (!water) return false;
	const under = emptyInfluenceCells(), lake = INFLUENCE_GROUPS.water.indexOf('lake'), next = water.slice(); paint(under); let taken = false;
	for (let i = 0; i < next.length; i++) if (under[i] && next[i] && Math.floor((next[i]! - 1) / INFLUENCE_STRENGTHS.length) === lake) { next[i] = 0; taken = true; }
	if (!taken) return false;
	draft.undo[draft.undo.length - 1]!.water = water; draft.grids.water = next; return true;
}
/** A River painted across a Lake runs into it and out again: it leaves the Lake's cells alone, or it would cut the lake in two. */
export function paintRiver(water: Uint8Array, paint: (cells: Uint8Array) => void, value: number): void {
	const under = emptyInfluenceCells(), lake = INFLUENCE_GROUPS.water.indexOf('lake'); paint(under);
	for (let i = 0; i < water.length; i++) if (under[i] && !(water[i] && Math.floor((water[i]! - 1) / INFLUENCE_STRENGTHS.length) === lake)) water[i] = value;
}
/** Empties the draft as one undoable step per group. */
export function clearInfluence(draft: InfluenceDraft): void {
	for (const group of Object.keys(draft.grids) as InfluenceGroup[]) { draft.undo.push({ group, cells: draft.grids[group] }); delete draft.grids[group]; }
	draft.undo.splice(0, Math.max(0, draft.undo.length - UNDO_STEPS));
}
export interface InfluenceSurface { /** Redraws the painted shapes, after Undo or Clear. */ refresh(): void; /** Follows a change of brush size. */ resize(): void; dispose(): void; }
/** The canvas's gestures and preview on a map's normalized plane. Completed gestures change the private draft; Shift-drag and the wheel stay with the map's own camera. */
export function mountInfluenceCanvas(root: SVGSVGElement, plane: SVGElement, draft: InfluenceDraft, actions: { aspect: number; coordinate: (event: PointerEvent) => MapPoint | null; lassoTolerance: () => number; editable: () => boolean; changed: () => void; /** No generated map beneath: the frame itself is the blank canvas. */ blank: boolean }): InfluenceSurface {
	const ns = 'http://www.w3.org/2000/svg', document = root.ownerDocument, layer = document.createElementNS(ns, 'g'), { aspect } = actions; layer.setAttribute('class', 'saga-map-influence'); layer.setAttribute('aria-hidden', 'true'); plane.appendChild(layer);
	// The map frame, so the extent being painted is visible whatever lies beneath it.
	const paper = document.createElementNS(ns, 'rect'); paper.setAttribute('class', `saga-map-influence-canvas${actions.blank ? ' is-blank' : ''}`); paper.setAttribute('width', '1'); paper.setAttribute('height', '1'); paper.setAttribute('vector-effect', 'non-scaling-stroke'); layer.appendChild(paper);
	const paths = new Map<string, SVGElement>(), cleanups: (() => void)[] = [], make = (cls: string) => { const path = document.createElementNS(ns, 'path'); path.setAttribute('class', cls); path.setAttribute('vector-effect', 'non-scaling-stroke'); return path; };
	for (const group of Object.keys(INFLUENCE_GROUPS) as InfluenceGroup[]) for (const value of cellValues(group)) {
		const per = INFLUENCE_STRENGTHS.length, tool = INFLUENCE_GROUPS[group][Math.floor((value - 1) / per)]!, path = make(`saga-map-influence-shape is-${tool} is-${INFLUENCE_STRENGTHS[(value - 1) % per]!}`); path.setAttribute('fill-rule', 'evenodd'); layer.appendChild(path); paths.set(`${group}:${value}`, path);
	}
	const stroke = document.createElementNS(ns, 'g'), loop = make('saga-map-influence-lasso'), brush = document.createElementNS(ns, 'ellipse'); brush.setAttribute('class', 'saga-map-influence-brush'); brush.setAttribute('visibility', 'hidden'); stroke.setAttribute('class', 'saga-map-influence-stroke'); layer.append(stroke, loop, brush);
	const radius = () => Math.max(.002, areaBrushRadius(draft.size, BRUSH_SPACING));
	const trace = (group: InfluenceGroup) => { const cells = draft.grids[group], present = new Set(cells); for (const value of cellValues(group)) { const path = paths.get(`${group}:${value}`)!; if (present.has(value)) path.setAttribute('d', influenceOutline(cells!, value)); else if (path.getAttribute('d')) path.setAttribute('d', ''); } };
	let hovered = false;
	const resize = () => { brush.setAttribute('rx', String(radius() / aspect)); brush.setAttribute('ry', String(radius())); brush.setAttribute('visibility', hovered && draft.shape === 'brush' ? 'visible' : 'hidden'); };
	const refresh = () => { for (const group of Object.keys(INFLUENCE_GROUPS) as InfluenceGroup[]) trace(group); resize(); };
	let gesture: { id: number; points: MapPoint[]; piece: SVGElement | null; preview: string; pieced: number; shape: 'brush' | 'lasso'; group: InfluenceGroup; tool: InfluenceTool; value: number; radius: number } | null = null;
	const on = (type: string, run: EventListener) => { root.addEventListener(type, run, true); cleanups.push(() => root.removeEventListener(type, run, true)); };
	const inside = (event: PointerEvent) => { const p = actions.coordinate(event); return p && p.every(v => v >= 0 && v <= 1) ? p : null; };
	const wipe = () => { while (stroke.firstChild) stroke.firstChild.remove(); loop.setAttribute('d', ''); };
	const clear = () => { const held = gesture; gesture = null; wipe(); if (held && root.hasPointerCapture?.(held.id)) root.releasePointerCapture(held.id); };
	const begin = (held: NonNullable<typeof gesture>) => { const before = draft.grids[held.group]; draft.undo.push({ group: held.group, cells: before }); draft.undo.splice(0, Math.max(0, draft.undo.length - UNDO_STEPS)); draft.grids[held.group] = before ? before.slice() : emptyInfluenceCells(); };
	on('pointerdown', raw => { const event = raw as PointerEvent; if (event.shiftKey || event.button !== 0 || !actions.editable()) return; const p = inside(event); if (!p) return; event.preventDefault(); event.stopImmediatePropagation();
		gesture = { id: event.pointerId, points: [p], piece: null, preview: '', pieced: 0, shape: draft.shape, group: draft.group, tool: draft.tool, value: draft.erase ? 0 : influenceCell(draft.group, draft.tool as never, draft.strength), radius: radius() }; root.setPointerCapture(event.pointerId); });
	on('pointerleave', () => { hovered = false; resize(); });
	on('pointermove', raw => { const event = raw as PointerEvent, p = inside(event); hovered = !!p; resize(); if (p) { brush.setAttribute('cx', String(p[0])); brush.setAttribute('cy', String(p[1])); }
		if (!gesture || event.pointerId !== gesture.id || !p) return; event.preventDefault(); event.stopImmediatePropagation(); const held = gesture, last = held.points.at(-1)!;
		if (Math.hypot((p[0] - last[0]) * aspect, p[1] - last[1]) < (held.shape === 'lasso' ? actions.lassoTolerance() : held.radius * .2)) return; held.points.push(p);
		if (held.shape === 'lasso') { loop.setAttribute('d', `M${held.points.map(q => q.join(',')).join('L')}Z`); return; }
		// Only the preview shows until the mouse is lifted. It grows in pieces, so a long stroke never makes the browser reread all of it.
		if (!held.piece || ++held.pieced >= 48) { held.piece = make(''); stroke.appendChild(held.piece); held.preview = ''; held.pieced = 0; }
		held.preview += areaBrushStroke([last, p], held.radius, aspect).map(part => geometryPath({ type: 'multipolygon', polygons: [part] })).join(''); held.piece.setAttribute('d', held.preview); });
	on('pointerup', raw => { const event = raw as PointerEvent, held = gesture; if (!held || held.id !== event.pointerId) return; event.preventDefault(); event.stopImmediatePropagation(); if (!actions.editable()) { clear(); return; } const p = inside(event);
		let painted = false;
		if (held.shape !== 'lasso' && p) held.points.push(p);
		if (held.shape !== 'lasso' || held.points.length >= 3) { const lay = (cells: Uint8Array) => { if (held.shape === 'lasso') paintInfluenceLoop(cells, held.points, held.value || 1); else paintInfluenceStroke(cells, held.points, held.radius, aspect, held.value || 1); };
			begin(held); if (held.tool === 'river' && held.value) paintRiver(draft.grids[held.group]!, lay, held.value); else if (held.shape === 'lasso') paintInfluenceLoop(draft.grids[held.group]!, held.points, held.value); else paintInfluenceStroke(draft.grids[held.group]!, held.points, held.radius, aspect, held.value); painted = true;
			if (held.group === 'land' && held.tool === 'land' && held.value && landOverLake(draft, lay)) trace('water'); }
		clear(); if (painted) { trace(held.group); actions.changed(); } });
	// An interrupted gesture leaves nothing behind.
	on('pointercancel', () => { clear(); }); on('lostpointercapture', () => { if (gesture) { gesture = null; wipe(); } });
	on('click', raw => { if (!(raw as MouseEvent).shiftKey) raw.stopImmediatePropagation(); });
	on('contextmenu', raw => { raw.preventDefault(); raw.stopImmediatePropagation(); });
	refresh();
	return { refresh, resize, dispose: () => { clear(); cleanups.forEach(remove => remove()); layer.remove(); } };
}
