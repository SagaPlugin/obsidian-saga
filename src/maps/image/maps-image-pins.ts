import { setIcon } from 'obsidian';
import type { MapPoint } from '../maps-model';
import { mapMarkerStyle, type MapLocationRow } from '../rendering/maps-presentation';
import type { MapsImageStage } from './maps-image-stage';

const NS = 'http://www.w3.org/2000/svg';
export interface ImagePinSurface { resize(): void; cancel(): void; dispose(): void; }
/** Manual image pins reuse the existing marker presentation and placement
 * authority. A hold is private preview; moving never writes during pointer input. */
export function mountImagePins(stage: MapsImageStage, rows: readonly MapLocationRow[], visible: boolean, selected: string,
	actions: { editable: () => boolean; select: (row: MapLocationRow) => void; move: (row: MapLocationRow, point: MapPoint) => Promise<void>; open: (row: MapLocationRow) => void }): ImagePinSurface {
	const document = stage.plane.ownerDocument, root = stage.svg, timers = document.defaultView ?? window;
	const group = document.createElementNS(NS, 'g'); stage.overlays.appendChild(group);
	const cleanups: (() => void)[] = [], nodes: { row: MapLocationRow; point: MapPoint; shape: SVGEllipseElement; holder: SVGForeignObjectElement }[] = [];
	let scaleX = 0, scaleY = 0, disposed = false;
	type Hold = { pointer: number; row: MapLocationRow; x: number; y: number; ready: boolean; panning: boolean; timer?: number; preview: MapPoint; node: typeof nodes[number] };
	let hold: Hold | null = null;
	let clicked: { row: MapLocationRow; x: number; y: number; at: number } | null = null;
	const on = (target: Element, type: string, callback: EventListener, capture = false) => { target.addEventListener(type, callback, capture); cleanups.push(() => target.removeEventListener(type, callback, capture)); };
	const position = (node: typeof nodes[number], point: MapPoint) => {
		node.shape.setAttribute('cx', String(point[0])); node.shape.setAttribute('cy', String(point[1]));
		if (scaleX > 0 && scaleY > 0) { node.shape.setAttribute('rx', String(7 / scaleX)); node.shape.setAttribute('ry', String(7 / scaleY)); node.holder.setAttribute('transform', `translate(${point[0]} ${point[1]}) scale(${1 / scaleX} ${1 / scaleY})`); }
	};
	const cancel = () => {
		if (!hold) return; const previous = hold; hold = null; if (previous.timer !== undefined) timers.clearTimeout(previous.timer);
		previous.node.holder.classList.remove('is-drag-ready'); position(previous.node, previous.node.point);
	};
	if (visible) for (const row of rows) {
		if (row.object?.geometry?.type !== 'point') continue;
		const point: MapPoint = [...row.object.geometry.point], style = mapMarkerStyle(row), shape = document.createElementNS(NS, 'ellipse');
		shape.setAttribute('class', `saga-map-feature saga-map-point${selected === row.key ? ' is-selected' : ''}`); shape.setAttribute('data-map-selection', row.key);
		shape.setAttribute('role', 'button'); shape.setAttribute('tabindex', '0'); shape.setAttribute('aria-label', row.title);
		const title = document.createElementNS(NS, 'title'); title.textContent = row.title; shape.appendChild(title); group.appendChild(shape);
		const holder = document.createElementNS(NS, 'foreignObject'); holder.setAttribute('class', 'saga-map-marker'); holder.setAttribute('width', '1'); holder.setAttribute('height', '1'); holder.setAttribute('aria-hidden', 'true');
		const pin = document.createElement('div'); pin.setAttribute('class', `saga-map-pin${style.pin ? '' : ' is-plain'}${style.candidate ? ' is-candidate' : ''}${style.color ? ' has-color' : ''}`);
		if (style.color) pin.setCssProps({ '--saga-map-pin-color': style.color });
		for (const cls of !style.pin ? ['saga-map-pin-dot'] : ['saga-map-pin-stem', 'saga-map-pin-chip', 'saga-map-pin-dot', ...(row.path ? ['saga-map-pin-label'] : [])]) {
			const part = document.createElement('span'); part.setAttribute('class', `${cls}${selected === row.key ? ' is-selected' : ''}`); part.setAttribute('data-map-selection', row.key); part.setAttribute('title', row.title);
			if (cls === 'saga-map-pin-chip') setIcon(part, style.icon); if (cls === 'saga-map-pin-label') part.textContent = row.title; pin.appendChild(part);
		}
		holder.appendChild(pin); group.appendChild(holder); const node = { row, point, shape, holder }; nodes.push(node); position(node, point);
		for (const target of [shape, pin]) {
			on(target, 'pointerdown', raw => {
				const event = raw as PointerEvent; if (event.shiftKey || event.button !== 0 || !actions.editable()) return; cancel();
				const gesture: Hold = { pointer: event.pointerId, row, x: event.clientX, y: event.clientY, ready: false, panning: false, preview: [...point], node }; hold = gesture;
				gesture.timer = timers.setTimeout(() => { gesture.timer = undefined; if (hold !== gesture || disposed || !actions.editable()) { cancel(); return; } gesture.ready = true; stage.cancelPan(); holder.classList.add('is-drag-ready'); }, 500);
			});
			on(target, 'dblclick', event => { event.stopPropagation(); if (actions.editable()) actions.open(row); });
		}
		on(shape, 'keydown', raw => { const event = raw as KeyboardEvent; if ((event.key === 'Enter' || event.key === ' ') && actions.editable()) { event.preventDefault(); event.stopPropagation(); actions.select(row); } });
	}
	on(root, 'pointermove', raw => {
		const event = raw as PointerEvent, gesture = hold; if (!gesture || gesture.pointer !== event.pointerId) return;
		if (!actions.editable()) { cancel(); return; }
		if (!gesture.ready) { if (Math.hypot(event.clientX - gesture.x, event.clientY - gesture.y) > 4) { if (gesture.timer !== undefined) timers.clearTimeout(gesture.timer); gesture.timer = undefined; gesture.panning = true; } return; }
		const point = stage.coordinate(event); if (!point || !point.every(n => n >= 0 && n <= 1)) return;
		event.preventDefault(); event.stopImmediatePropagation(); gesture.preview = point; position(gesture.node, point);
	}, true);
	on(root, 'pointerup', raw => {
		const event = raw as PointerEvent, gesture = hold; if (!gesture || gesture.pointer !== event.pointerId) return;
		hold = null; if (gesture.timer !== undefined) timers.clearTimeout(gesture.timer); gesture.node.holder.classList.remove('is-drag-ready');
		if (gesture.ready) {
			event.preventDefault(); event.stopImmediatePropagation(); if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
			if (gesture.preview[0] !== gesture.node.point[0] || gesture.preview[1] !== gesture.node.point[1]) { void actions.move(gesture.row, gesture.preview).finally(() => { if (!disposed) position(gesture.node, gesture.node.point); }); }
			else actions.select(gesture.row);
		} else if (!gesture.panning) {
			// Stage capture retargets pointerup to the root. Consume the pin click
			// before the background handler could clear its new selection.
			event.preventDefault(); event.stopImmediatePropagation(); stage.cancelPan(); if (root.hasPointerCapture(event.pointerId)) root.releasePointerCapture(event.pointerId);
			clicked = { row: gesture.row, x: gesture.x, y: gesture.y, at: Date.now() }; actions.select(gesture.row);
		}
	}, true);
	on(root, 'dblclick', raw => { const event = raw as MouseEvent; if (clicked && Date.now() - clicked.at < 800 && Math.hypot(event.clientX - clicked.x, event.clientY - clicked.y) < 4 && actions.editable()) { event.stopPropagation(); actions.open(clicked.row); } });
	on(root, 'pointercancel', cancel); on(root, 'lostpointercapture', cancel);
	const keydown = (event: KeyboardEvent) => { if (event.key === 'Escape' && hold) { event.preventDefault(); stage.cancelPan(); cancel(); } };
	document.addEventListener('keydown', keydown); cleanups.push(() => document.removeEventListener('keydown', keydown));
	return { cancel, resize: () => {
		const matrix = stage.plane.getScreenCTM(); if (!matrix || disposed) return; const x = Math.hypot(matrix.a, matrix.b), y = Math.hypot(matrix.c, matrix.d);
		if (!(x > 0 && y > 0) || x === scaleX && y === scaleY) return; scaleX = x; scaleY = y; nodes.forEach(node => position(node, hold?.node === node && hold.ready ? hold.preview : node.point));
	}, dispose: () => { disposed = true; cancel(); cleanups.forEach(cleanup => cleanup()); nodes.length = 0; group.remove(); } };
}
