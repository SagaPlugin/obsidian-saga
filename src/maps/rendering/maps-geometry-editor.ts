// Transient geometry editing only; no stored drawing collection or semantic authority.
export const PATH_VERTEX_LIMIT = 2048;
export interface EditablePath { type: 'polyline'; points: MapPoint[]; }
import type { MapPoint } from '../maps-model';

const NS = 'http://www.w3.org/2000/svg';
export interface GeometryEditor { refresh(): void; resize(): void; dispose(): void; }
export function geometryPath(geometry: EditablePath): string {
	const points = geometry.points;
	return points.length ? `M${points.map(p => p.join(',')).join('L')}` : '';
}
/** The caller owns a private route draft and its guarded Apply/Cancel lifecycle. */
export function mountGeometryEditor(plane: SVGSVGElement, draft: EditablePath,
 actions: { changed: () => void; vertex: (index: number) => void; editable?: () => boolean; fixedEndpoints?: boolean; snap?: (point: MapPoint) => MapPoint }): GeometryEditor {
 const document = plane.ownerDocument, root = plane.ownerSVGElement ?? plane, layer = document.createElementNS(NS, 'g');
 layer.setAttribute('class', 'saga-map-geometry-editor'); plane.appendChild(layer);
 const cleanups: (() => void)[] = [];
 const on = (target: SVGElement, type: string, callback: EventListener, capture = false) => { target.addEventListener(type, callback, capture); cleanups.push(() => target.removeEventListener(type, callback, capture)); };
 const path = (value: EditablePath) => {
  const group = document.createElementNS(NS, 'g'); layer.appendChild(group); group.setAttribute('pointer-events', 'none');
  const halo = document.createElementNS(NS, 'path'), ink = document.createElementNS(NS, 'path'); group.append(halo, ink);
  halo.setAttribute('class', 'saga-map-geometry-halo'); ink.setAttribute('class', 'saga-map-geometry-ink');
  for (const line of [halo, ink]) { line.setAttribute('d', geometryPath(value)); line.setAttribute('vector-effect', 'non-scaling-stroke'); }
  return { group, halo, ink };
 };
	const preview = draft ? path(draft) : null, handles: SVGEllipseElement[] = [];
	let pointer: number | null = null, moving: number | null = null, disposed = false, scaleX = 0, scaleY = 0;
	const coordinate = (event: MouseEvent): MapPoint | null => {
		const matrix = plane.getScreenCTM(); if (!matrix) return null;
		const point = root.createSVGPoint(); point.x = event.clientX; point.y = event.clientY;
		const local = point.matrixTransform(matrix.inverse());
		return Number.isFinite(local.x) && Number.isFinite(local.y) && local.x >= 0 && local.x <= 1 && local.y >= 0 && local.y <= 1 ? [local.x, local.y] : null;
	};
	const resize = () => {
		if (!draft || disposed) return; const matrix = plane.getScreenCTM(); if (!matrix) return;
		const x = Math.hypot(matrix.a, matrix.b), y = Math.hypot(matrix.c, matrix.d); if (!(x > 0 && y > 0) || x === scaleX && y === scaleY) return;
		scaleX = x; scaleY = y; for (const handle of handles) { handle.setAttribute('rx', String(5 / x)); handle.setAttribute('ry', String(5 / y)); }
	};
	const refresh = () => {
		if (!draft || !preview || disposed) return;
		const d = geometryPath(draft); preview.halo.setAttribute('d', d); preview.ink.setAttribute('d', d);
		preview.group.setAttribute('class', 'saga-map-geometry is-draft');
		while (handles.length > draft.points.length) handles.pop()!.remove();
		while (handles.length < draft.points.length) { const handle = document.createElementNS(NS, 'ellipse'); handle.setAttribute('class', 'saga-map-geometry-vertex'); handle.setAttribute('data-geometry-vertex', String(handles.length)); layer.appendChild(handle); handles.push(handle); }
		handles.forEach((handle, i) => { const point = draft.points[i]!; handle.setAttribute('cx', String(point[0])); handle.setAttribute('cy', String(point[1])); handle.setAttribute('data-geometry-vertex', String(i)); });
		scaleX = scaleY = 0; resize();
	};
	if (draft) {
		on(root, 'pointerdown', raw => {
			const event = raw as PointerEvent; if (event.shiftKey || event.button !== 0) return;
			if (actions.editable?.() === false) { event.preventDefault(); event.stopImmediatePropagation(); return; }
			const rawPoint = coordinate(event); if (!rawPoint) return; const point = actions.snap?.(rawPoint) ?? rawPoint; event.preventDefault(); event.stopImmediatePropagation();
			const target = event.target as Element | null, index = target?.getAttribute('data-geometry-vertex');
			if (index !== null && index !== undefined && /^\d+$/u.test(index) && Number(index) < draft.points.length) {
				if (actions.fixedEndpoints && (Number(index) === 0 || Number(index) === draft.points.length - 1)) { actions.vertex(Number(index)); return; }
				moving = Number(index); pointer = event.pointerId; root.setPointerCapture(pointer); actions.vertex(moving);
			} else if (draft.points.length < PATH_VERTEX_LIMIT) {
				if (actions.fixedEndpoints) { draft.points.splice(draft.points.length - 1, 0, point); actions.vertex(draft.points.length - 2); }
				else { const last = draft.points.at(-1); if (!last || last[0] !== point[0] || last[1] !== point[1]) draft.points.push(point); actions.vertex(draft.points.length - 1); }
				refresh(); actions.changed();
			}
		}, true);
		on(root, 'pointermove', raw => { const event = raw as PointerEvent; if (actions.editable?.() === false || pointer !== event.pointerId || moving === null) return; const rawPoint = coordinate(event); if (!rawPoint) return; const point = actions.snap?.(rawPoint) ?? rawPoint;
			event.preventDefault(); event.stopImmediatePropagation(); draft.points[moving] = point; refresh(); actions.changed();
		}, true);
		const stop = (raw: Event) => { const event = raw as PointerEvent; if (pointer !== event.pointerId) return; const held = pointer; pointer = moving = null; if (root.hasPointerCapture(held)) root.releasePointerCapture(held); event.stopImmediatePropagation(); };
		on(root, 'pointerup', stop, true); on(root, 'pointercancel', stop, true); on(root, 'lostpointercapture', () => { pointer = moving = null; });
		on(root, 'click', event => { if (!(event as MouseEvent).shiftKey) event.stopImmediatePropagation(); }, true);
		refresh();
	}
	return { refresh, resize, dispose: () => { disposed = true; if (pointer !== null && root.hasPointerCapture(pointer)) root.releasePointerCapture(pointer); cleanups.forEach(cleanup => cleanup()); handles.length = 0; layer.remove(); } };
}
