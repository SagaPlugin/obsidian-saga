import { NODE_HEIGHT, NODE_WIDTH } from './relationship-graph';

const NS = 'http://www.w3.org/2000/svg';
/** A drawn note. `cue` is the Lore file explorer's applicability glyph, if any. */
export interface SurfaceNode {
	key: string; path: string; title: string; type: string; x: number; y: number; missing: boolean; cue?: { glyph: string; label: string; cls: string };
	/** The exploration's centre. */
	focus?: boolean;
	/** Followed relationships of this note whose other note is not shown. */
	more?: number;
	/** The note's active image, resolved only when the card is visible (lazy, within the image budget). */
	image?: () => string | null;
}
/** At most this many card images are loaded at once: the visible cards nearest the view's centre. */
export const IMAGE_BUDGET = 40;
/** A drawn relationship: its label reads from source to target; directional ones get an arrowhead at the target. */
export interface SurfaceEdge {
	id: string; source: string; target: string; label: string; directional: boolean; color?: string; offset: number; description?: string; reading: string;
	/** At a point in time: Ended there, drawn muted (former relationships shown), or uncertain (may have changed), with its reason. */
	former?: boolean; uncertain?: boolean; status?: string;
}
/** One note, several notes (a selection box, Shift-click, Ctrl/Cmd+A) or one connection. */
export type SurfaceSelection = { kind: 'node'; key: string } | { kind: 'nodes'; keys: string[] } | { kind: 'edge'; id: string } | null;
/** The notes a selection holds. */
export function selectedKeys(selection: SurfaceSelection): string[] {
	return selection?.kind === 'node' ? [selection.key] : selection?.kind === 'nodes' ? [...selection.keys] : [];
}
/** A selection of notes: none, one, or several. */
export function selectionOf(keys: readonly string[]): SurfaceSelection {
	return !keys.length ? null : keys.length === 1 ? { kind: 'node', key: keys[0]! } : { kind: 'nodes', keys: [...keys] };
}
export interface SurfaceHost {
	select(selection: SurfaceSelection): void;
	/** Double-click: make this note the centre of the exploration. */
	focus(key: string): void;
	/** Cards moved together, reported once when the move ends. */
	moved(positions: ReadonlyMap<string, { x: number; y: number }>): void;
	/** A connection drawn to another note, or to empty space (`to` null, at world point `at`). */
	connect(from: string, to: string | null, at: { x: number; y: number }): void;
	zoomed(percent: number): void;
	/** Notes dropped on the surface (from the file explorer or a link), as the plain text the drag carried, at a world point. */
	dropped?(text: string, at: { x: number; y: number }): void;
	/** Where a dragged card may go; Family tree and Hierarchy keep it on its row (owner decision O3). */
	constrain?(key: string, x: number, y: number): { x: number; y: number };
}
interface Transform { x: number; y: number; scale: number }
type Gesture =
	| { kind: 'pan'; pointer: number; x: number; y: number; start: Transform; moved: boolean }
	| { kind: 'node'; pointer: number; key: string; keys: string[]; x: number; y: number; origins: Map<string, { x: number; y: number }>; moved: boolean; joined: boolean }
	| { kind: 'connect'; pointer: number; key: string; line: SVGLineElement }
	| { kind: 'marquee'; pointer: number; x: number; y: number; start: { x: number; y: number }; base: string[]; additive: boolean; rect: SVGRectElement; keys: string[]; moved: boolean };

/**
 * The Relationships workspace's graphical surface (approved at review stop R2). One SVG with a world group transformed
 * for pan and zoom. Pointer handling follows native Canvas: a left drag on the background draws a selection box that
 * selects every card it touches (with Shift, toggling against the previous selection); Shift-click toggles one card;
 * dragging a selected card moves the whole selection; a right or middle drag pans; the wheel zooms around the pointer.
 * A press becomes a drag only after 4 px and pointers are captured. Nodes and connections are focusable buttons with
 * accessible names. A node's connector handle draws a connection. It owns no data: the view gives it nodes and edges
 * and receives selection, moves and connections.
 */
export class RelationshipSurface {
	readonly element: HTMLElement;
	private readonly svg: SVGSVGElement;
	private readonly world: SVGGElement;
	private readonly grid: SVGPatternElement;
	private readonly edgeLayer: SVGGElement;
	private readonly bandLayer: SVGGElement;
	private readonly nodeLayer: SVGGElement;
	private transform: Transform = { x: 0, y: 0, scale: 1 };
	private gesture: Gesture | null = null;
	private nodes = new Map<string, SurfaceNode>();
	private edges: SurfaceEdge[] = [];
	private selection: SurfaceSelection = null;
	private readonly related = new Set<string>();
	private imageFrame: number | undefined;
	private readonly cleanups: (() => void)[] = [];
	private disposed = false;
	constructor(document: Document, private host: SurfaceHost) {
		this.element = document.createElement('div');
		this.element.className = 'saga-relationships-stage';
		this.svg = document.createElementNS(NS, 'svg');
		this.svg.setAttribute('class', 'saga-relationships-surface');
		this.svg.setAttribute('role', 'group');
		this.svg.setAttribute('aria-label', 'Relationship network. Drag the background to select notes, right-drag to pan, use the wheel to zoom, drag from a note’s handle to connect it.');
		// Obsidian's own Canvas background: its theme variables and a 0.7 px dot grid that coarsens as you zoom out.
		const defs = document.createElementNS(NS, 'defs'), id = 'saga-rel-grid-' + Math.random().toString(36).slice(2);
		this.grid = document.createElementNS(NS, 'pattern'); this.grid.setAttribute('id', id); this.grid.setAttribute('patternUnits', 'userSpaceOnUse');
		const dot = document.createElementNS(NS, 'circle');
		for (const name of ['cx', 'cy', 'r']) dot.setAttribute(name, '0.7');
		this.grid.append(dot); defs.append(this.grid); this.svg.append(defs);
		const background = document.createElementNS(NS, 'rect');
		background.setAttribute('class', 'saga-rel-background'); background.setAttribute('width', '100%'); background.setAttribute('height', '100%'); background.setAttribute('fill', `url(#${id})`);
		this.svg.append(background);
		this.world = document.createElementNS(NS, 'g');
		this.edgeLayer = document.createElementNS(NS, 'g'); this.edgeLayer.setAttribute('class', 'saga-rel-edges');
		this.nodeLayer = document.createElementNS(NS, 'g'); this.nodeLayer.setAttribute('class', 'saga-rel-nodes');
		this.bandLayer = document.createElementNS(NS, 'g'); this.bandLayer.setAttribute('class', 'saga-rel-bands');
		this.world.append(this.bandLayer); this.world.append(this.edgeLayer); this.world.append(this.nodeLayer); this.svg.append(this.world); this.element.append(this.svg);
		this.listen(this.svg, 'wheel', event => {
			const wheel = event as WheelEvent; wheel.preventDefault();
			const distance = wheel.deltaMode === 0 ? Math.min(4, Math.abs(wheel.deltaY) / 100) : 1;
			this.zoom((wheel.deltaY > 0 ? 0.87 : 1.15) ** distance, this.local(wheel));
		}, { passive: false });
		this.listen(this.svg, 'pointerdown', event => this.pointerDown(event as PointerEvent));
		// Dragging notes in from the file explorer: the surface claims the drop, so Obsidian does not open or split panes.
		this.listen(this.svg, 'dragover', event => {
			const drag = event as DragEvent;
			if (!this.host.dropped || !drag.dataTransfer?.types.includes('text/plain')) return;
			drag.preventDefault(); drag.stopPropagation(); drag.dataTransfer.dropEffect = 'link';
		});
		this.listen(this.svg, 'drop', event => {
			const drag = event as DragEvent, text = drag.dataTransfer?.getData('text/plain');
			if (!this.host.dropped || !text) return;
			drag.preventDefault(); drag.stopPropagation();
			this.host.dropped(text, this.toWorld(this.local(drag)));
		});
		this.listen(this.svg, 'pointermove', event => this.pointerMove(event as PointerEvent));
		this.listen(this.svg, 'pointerup', event => this.pointerUp(event as PointerEvent));
		this.listen(this.svg, 'pointercancel', () => this.cancel());
		this.listen(this.svg, 'lostpointercapture', () => this.cancel());
		// A right drag pans, so the surface keeps the browser's context menu away.
		this.listen(this.svg, 'contextmenu', event => event.preventDefault());
		this.listen(this.svg, 'dblclick', event => { const key = this.nodeAt(event.target); if (key) this.host.focus(key); });
		this.listen(this.svg, 'keydown', event => {
			const key = (event as KeyboardEvent).key, item = (event.target as Element).closest?.('[data-node], [data-edge]');
			if (key === 'Escape' && this.selection) { event.preventDefault(); this.host.select(null); return; }
			const keyboard = event as KeyboardEvent;
			if ((keyboard.ctrlKey || keyboard.metaKey) && key.toLowerCase() === 'a') { event.preventDefault(); this.host.select(selectionOf([...this.nodes.keys()])); return; }
			if ((key === 'Enter' || key === ' ') && item) {
				event.preventDefault();
				const node = item.getAttribute('data-node'), edge = item.getAttribute('data-edge');
				this.host.select(node ? { kind: 'node', key: node } : edge ? { kind: 'edge', id: edge } : null);
			}
		});
	}
	private listen(target: EventTarget, type: string, listener: (event: Event) => void, options?: AddEventListenerOptions) {
		target.addEventListener(type, listener, options); this.cleanups.push(() => target.removeEventListener(type, listener, options));
	}
	/** Pointer position in the SVG's own pixels. */
	private local(event: MouseEvent) { const rect = this.svg.getBoundingClientRect(); return { x: event.clientX - rect.left, y: event.clientY - rect.top }; }
	private toWorld(point: { x: number; y: number }) { return { x: (point.x - this.transform.x) / this.transform.scale, y: (point.y - this.transform.y) / this.transform.scale }; }
	private nodeAt(target: EventTarget | null) { return (target as Element | null)?.closest?.('[data-node]')?.getAttribute('data-node') ?? null; }
	private pointerDown(event: PointerEvent) {
		if (this.gesture) return;
		// A right or middle drag pans, wherever it starts.
		if (event.button === 1 || event.button === 2) {
			event.preventDefault();
			this.gesture = { kind: 'pan', pointer: event.pointerId, x: event.clientX, y: event.clientY, start: { ...this.transform }, moved: false };
			this.svg.setPointerCapture(event.pointerId); return;
		}
		if (event.button !== 0) return;
		const target = event.target as Element, handle = target.closest?.('[data-handle]'), key = this.nodeAt(target), selected = selectedKeys(this.selection);
		if (handle && key) {
			const node = this.nodes.get(key)!, line = this.svg.ownerDocument.createElementNS(NS, 'line');
			line.setAttribute('class', 'saga-rel-rubber'); line.setAttribute('x1', String(node.x + NODE_WIDTH / 2)); line.setAttribute('y1', String(node.y));
			line.setAttribute('x2', String(node.x + NODE_WIDTH / 2)); line.setAttribute('y2', String(node.y));
			this.world.append(line);
			this.gesture = { kind: 'connect', pointer: event.pointerId, key, line };
		} else if (key) {
			// Shift-click toggles a card in the selection.
			if (event.shiftKey) { this.host.select(selectionOf(selected.includes(key) ? selected.filter(item => item !== key) : [...selected, key])); return; }
			// Dragging a selected card moves the selection; any other card moves alone and becomes the selection.
			const joined = selected.includes(key), keys = joined ? selected : [key];
			const origins = new Map(keys.flatMap(item => { const node = this.nodes.get(item); return node ? [[item, { x: node.x, y: node.y }] as const] : []; }));
			this.gesture = { kind: 'node', pointer: event.pointerId, key, keys, x: event.clientX, y: event.clientY, origins, moved: false, joined };
		} else if (target.closest?.('[data-edge]')) {
			const id = target.closest('[data-edge]')!.getAttribute('data-edge')!;
			this.host.select({ kind: 'edge', id }); return;
		} else {
			const start = this.toWorld(this.local(event)), rect = this.create('rect', { class: 'saga-rel-marquee', x: start.x, y: start.y, width: 0, height: 0 });
			this.gesture = { kind: 'marquee', pointer: event.pointerId, x: event.clientX, y: event.clientY, start, base: event.shiftKey ? selected : [], additive: event.shiftKey, rect, keys: [], moved: false };
		}
		this.svg.setPointerCapture(event.pointerId);
	}
	private pointerMove(event: PointerEvent) {
		const gesture = this.gesture;
		if (!gesture || gesture.pointer !== event.pointerId) return;
		if (gesture.kind === 'connect') {
			const point = this.toWorld(this.local(event));
			gesture.line.setAttribute('x2', String(point.x)); gesture.line.setAttribute('y2', String(point.y));
			const over = this.nodeAt(this.svg.ownerDocument.elementFromPoint(event.clientX, event.clientY));
			for (const element of Array.from(this.nodeLayer.querySelectorAll('.is-connect-target'))) element.classList.remove('is-connect-target');
			if (over && over !== gesture.key) this.nodeLayer.querySelector(`[data-node="${CSS.escape(over)}"]`)?.classList.add('is-connect-target');
			return;
		}
		const dx = event.clientX - gesture.x, dy = event.clientY - gesture.y;
		if (!gesture.moved && Math.hypot(dx, dy) < 4) return;
		if (!gesture.moved && gesture.kind === 'marquee') this.world.append(gesture.rect);
		gesture.moved = true;
		if (gesture.kind === 'pan') { this.svg.classList.add('is-panning'); this.transform.x = gesture.start.x + dx; this.transform.y = gesture.start.y + dy; this.present(); return; }
		if (gesture.kind === 'marquee') {
			// Every card the box touches is selected as the box grows; with Shift the box toggles against the previous selection.
			const point = this.toWorld(this.local(event)), box = { left: Math.min(gesture.start.x, point.x), right: Math.max(gesture.start.x, point.x),
				top: Math.min(gesture.start.y, point.y), bottom: Math.max(gesture.start.y, point.y) };
			for (const [name, value] of [['x', box.left], ['y', box.top], ['width', box.right - box.left], ['height', box.bottom - box.top]] as const) gesture.rect.setAttribute(name, String(value));
			const hits = [...this.nodes.values()].filter(node => node.x + NODE_WIDTH / 2 >= box.left && node.x - NODE_WIDTH / 2 <= box.right
				&& node.y + NODE_HEIGHT / 2 >= box.top && node.y - NODE_HEIGHT / 2 <= box.bottom).map(node => node.key);
			gesture.keys = gesture.additive ? [...gesture.base.filter(key => !hits.includes(key)), ...hits.filter(key => !gesture.base.includes(key))] : hits;
			this.markSelected(new Set(gesture.keys));
			return;
		}
		for (const [key, origin] of gesture.origins) {
			const node = this.nodes.get(key);
			if (!node) continue;
			const wanted = { x: Math.round(origin.x + dx / this.transform.scale), y: Math.round(origin.y + dy / this.transform.scale) };
			const allowed = this.host.constrain?.(key, wanted.x, wanted.y) ?? wanted;
			node.x = allowed.x; node.y = allowed.y;
			this.nodeLayer.querySelector(`[data-node="${CSS.escape(key)}"]`)?.setAttribute('transform', `translate(${node.x} ${node.y})`);
		}
		this.drawEdges();
	}
	private pointerUp(event: PointerEvent) {
		const gesture = this.gesture;
		if (!gesture || gesture.pointer !== event.pointerId) return;
		this.gesture = null; this.svg.classList.remove('is-panning');
		if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
		if (gesture.kind === 'connect') {
			gesture.line.remove();
			for (const element of Array.from(this.nodeLayer.querySelectorAll('.is-connect-target'))) element.classList.remove('is-connect-target');
			const target = this.nodeAt(this.svg.ownerDocument.elementFromPoint(event.clientX, event.clientY));
			if (target !== gesture.key) this.host.connect(gesture.key, target, this.toWorld(this.local(event)));
			return;
		}
		if (gesture.kind === 'node') {
			if (!gesture.moved) { this.host.select({ kind: 'node', key: gesture.key }); return; }
			this.host.moved(new Map(gesture.keys.flatMap(key => { const node = this.nodes.get(key); return node ? [[key, { x: node.x, y: node.y }] as const] : []; })));
			if (!gesture.joined) this.host.select({ kind: 'node', key: gesture.key });
			return;
		}
		if (gesture.kind === 'marquee') {
			gesture.rect.remove();
			if (gesture.moved) this.host.select(selectionOf(gesture.keys));
			else if (!gesture.additive) this.host.select(null);
			return;
		}
	}
	/** Marks cards selected while a selection box is drawn, before the selection is reported. */
	private markSelected(keys: ReadonlySet<string>) {
		for (const element of Array.from(this.nodeLayer.querySelectorAll<SVGGElement>('[data-node]'))) {
			const on = keys.has(element.getAttribute('data-node')!);
			element.classList.toggle('is-selected', on); element.setAttribute('aria-pressed', String(on));
		}
	}
	private cancel() {
		if (this.gesture?.kind === 'connect') this.gesture.line.remove();
		if (this.gesture?.kind === 'marquee') { this.gesture.rect.remove(); this.markSelected(new Set(selectedKeys(this.selection))); }
		this.svg.classList.remove('is-panning');
		this.gesture = null;
	}
	/** Replaces what is drawn. Bounded by the graph's capacity, so a full redraw is cheap. */
	draw(nodes: readonly SurfaceNode[], edges: readonly SurfaceEdge[], selection: SurfaceSelection, bands: readonly { y: number; label: string }[] = []) {
		if (this.disposed) return;
		// Strip labels (notes shown apart in Family tree and Hierarchy), drawn behind everything, left of the cards.
		const left = Math.min(0, ...nodes.map(node => node.x)) - NODE_WIDTH / 2;
		this.bandLayer.replaceChildren(...bands.map(band => { const text = this.create('text', { x: left, y: band.y, class: 'saga-rel-band' }); text.textContent = band.label; return text; }));
		const focused = this.svg.ownerDocument.activeElement?.closest?.('[data-node], [data-edge]');
		const refocus = focused && this.svg.contains(focused) ? focused.getAttribute('data-node') ?? 'edge:' + focused.getAttribute('data-edge') : null;
		this.nodes = new Map(nodes.map(node => [node.key, { ...node }])); this.edges = [...edges]; this.selection = selection;
		// A selection brings its note's connections and neighbours forward and quietens the rest.
		this.related.clear();
		if (selection?.kind === 'node') { this.related.add(selection.key); for (const edge of edges) if (edge.source === selection.key || edge.target === selection.key) { this.related.add(edge.source); this.related.add(edge.target); this.related.add('edge:' + edge.id); } }
		if (selection?.kind === 'edge') { const edge = edges.find(e => e.id === selection.id); if (edge) { this.related.add(edge.source); this.related.add(edge.target); this.related.add('edge:' + edge.id); } }
		// Several selected cards are marked without fading the rest.
		this.svg.classList.toggle('has-selection', selection?.kind === 'node' || selection?.kind === 'edge');
		// Loaded pictures move to their card's replacement when it shows the same image, so a redraw (a slider step) never
		// blanks and reloads them; at most the image budget's elements are carried.
		const pictures = new Map<string, SVGImageElement>();
		for (const slot of Array.from(this.nodeLayer.querySelectorAll<SVGGElement>('[data-image]'))) {
			const image = slot.querySelector('image'), key = slot.getAttribute('data-image');
			if (image && key) pictures.set(key, image);
		}
		this.nodeLayer.replaceChildren(...nodes.map(node => this.nodeElement(this.nodes.get(node.key)!)));
		if (pictures.size) for (const slot of Array.from(this.nodeLayer.querySelectorAll<SVGGElement>('[data-image]'))) {
			const key = slot.getAttribute('data-image') ?? '', image = pictures.get(key);
			if (image && image.getAttribute('href') === this.nodes.get(key)?.image?.()) slot.append(image);
		}
		this.drawEdges();
		// A redraw replaces the elements; keep keyboard focus on the same note or connection.
		this.scheduleImages();
		if (refocus) this.svg.querySelector<SVGGElement>(refocus.startsWith('edge:') ? `[data-edge="${CSS.escape(refocus.slice(5))}"]` : `[data-node="${CSS.escape(refocus)}"]`)?.focus();
	}
	private create<K extends keyof SVGElementTagNameMap>(tag: K, attributes: Record<string, string | number> = {}, parent?: Element): SVGElementTagNameMap[K] {
		const element = this.svg.ownerDocument.createElementNS(NS, tag);
		for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, String(value));
		parent?.append(element); return element;
	}
	private nodeElement(node: SurfaceNode): SVGGElement {
		const selected = selectedKeys(this.selection).includes(node.key);
		const group = this.create('g', { class: 'saga-rel-node' + (selected ? ' is-selected' : '') + (node.missing ? ' is-missing' : '') + (node.focus ? ' is-focus' : '')
			+ (this.related.has(node.key) ? ' is-related' : ''), transform: `translate(${node.x} ${node.y})`,
			'data-node': node.key, tabindex: 0, role: 'button', 'aria-pressed': String(selected),
			'aria-label': node.title + (node.type ? ', ' + node.type : '') + (node.focus ? ', centre' : '') + (node.missing ? ', not found' : '') + (node.cue ? ', ' + node.cue.label : '')
				+ (node.more ? `, ${node.more} more not shown` : '') });
		this.create('rect', { x: -NODE_WIDTH / 2, y: -NODE_HEIGHT / 2, width: NODE_WIDTH, height: NODE_HEIGHT, rx: 8, class: 'saga-rel-node-box' }, group);
		// A note with an image keeps its slot from the start, so a lazily loaded picture never shifts the text.
		const pictured = !!node.image && !node.missing, left = -NODE_WIDTH / 2 + (pictured ? 46 : 12);
		if (pictured) {
			const slot = this.create('g', { class: 'saga-rel-node-image', 'data-image': node.key }, group);
			this.create('rect', { x: -NODE_WIDTH / 2 + 6, y: -16, width: 32, height: 32, rx: 6, class: 'saga-rel-node-image-slot' }, slot);
		}
		const title = this.create('text', { x: left, y: -3, class: 'saga-rel-node-title' }, group);
		title.textContent = clip(node.title, pictured ? 15 : 20) + (node.cue ? ' ' + node.cue.glyph : '');
		const type = this.create('text', { x: left, y: 13, class: 'saga-rel-node-type' }, group);
		type.textContent = clip(node.missing ? 'Not found' : node.type || 'Unclassified', pictured ? 18 : 24);
		if (node.more) {
			const more = this.create('text', { x: NODE_WIDTH / 2 - 14, y: -NODE_HEIGHT / 2 + 14, class: 'saga-rel-node-more', 'text-anchor': 'end' }, group);
			more.textContent = '+' + node.more;
		}
		const tooltip = this.create('title', {}, group);
		tooltip.textContent = node.path + (node.cue ? '\n' + node.cue.label : '') + (node.more ? `\n${node.more} more relationship${node.more === 1 ? '' : 's'} to notes not shown` : '');
		if (!node.missing) {
			const handle = this.create('g', { class: 'saga-rel-handle', 'data-handle': 'true', transform: `translate(${NODE_WIDTH / 2} 0)` }, group);
			this.create('circle', { r: 7 }, handle);
			const tip = this.create('title', {}, handle); tip.textContent = 'Drag to another note to add a relationship';
		}
		return group;
	}
	private drawEdges() {
		const parts: SVGGElement[] = [];
		for (const edge of this.edges) {
			const from = this.nodes.get(edge.source), to = this.nodes.get(edge.target);
			if (!from || !to) continue;
			const geometry = edgeGeometry(from, to, edge.offset);
			const selected = this.selection?.kind === 'edge' && this.selection.id === edge.id;
			const group = this.create('g', { class: 'saga-rel-edge' + (selected ? ' is-selected' : '') + (this.related.has('edge:' + edge.id) ? ' is-related' : '')
				+ (edge.former ? ' is-former' : '') + (edge.uncertain ? ' is-uncertain' : ''), 'data-edge': edge.id, tabindex: 0, role: 'button',
				'aria-pressed': String(selected), 'aria-label': edge.reading + (edge.status ? ' · ' + edge.status : '') });
			if (edge.color) group.setAttribute('style', `--saga-relationship-color: ${edge.color}`);
			if (edge.color) group.classList.add('has-color');
			this.create('path', { d: geometry.path, class: 'saga-rel-edge-hit' }, group);
			this.create('path', { d: geometry.path, class: 'saga-rel-edge-line' }, group);
			if (edge.directional) this.create('path', { d: geometry.arrow, class: 'saga-rel-edge-arrow' }, group);
			const label = this.create('text', { x: geometry.label.x, y: geometry.label.y, class: 'saga-rel-edge-label', 'text-anchor': 'middle' }, group);
			label.textContent = clip(edge.label, 24);
			const tooltip = this.create('title', {}, group); tooltip.textContent = [edge.reading, edge.status, edge.description].filter(Boolean).join('\n');
			parts.push(group);
		}
		this.edgeLayer.replaceChildren(...parts);
	}
	/** Connection labels can be hidden in a dense view; a selected or hovered connection keeps its label. */
	setLabels(shown: boolean) { this.svg.classList.toggle('hide-labels', !shown); }
	private present() {
		this.world.setAttribute('transform', `translate(${this.transform.x} ${this.transform.y}) scale(${this.transform.scale})`);
		// Native Canvas spacing: 20 units, doubling at its zoom thresholds (log2 scale −0.91, −2.16, −3.3).
		const zoom = Math.log2(this.transform.scale), spacing = (zoom < -3.3 ? 160 : zoom < -2.16 ? 80 : zoom < -0.91 ? 40 : 20) * this.transform.scale;
		this.grid.setAttribute('x', String(this.transform.x % spacing)); this.grid.setAttribute('y', String(this.transform.y % spacing));
		this.grid.setAttribute('width', String(spacing)); this.grid.setAttribute('height', String(spacing));
		this.scheduleImages();
		this.host.zoomed(Math.round(this.transform.scale * 100));
	}
	/** Zooms around a point in the surface's own pixels (its centre by default). */
	zoom(factor: number, anchor?: { x: number; y: number }) {
		if (!Number.isFinite(factor) || factor <= 0) return;
		const rect = this.svg.getBoundingClientRect(), point = anchor ?? { x: rect.width / 2, y: rect.height / 2 };
		const scale = Math.max(0.1, Math.min(3, this.transform.scale * factor)), ratio = scale / this.transform.scale;
		this.transform = { scale, x: point.x - (point.x - this.transform.x) * ratio, y: point.y - (point.y - this.transform.y) * ratio };
		this.present();
	}
	/** Fits every drawn note in view, never enlarging beyond 100 %. */
	fit() {
		const rect = this.svg.getBoundingClientRect();
		if (!this.nodes.size || !rect.width || !rect.height) { this.transform = { x: rect.width / 2, y: rect.height / 2, scale: 1 }; this.present(); return; }
		let left = Infinity, top = Infinity, right = -Infinity, bottom = -Infinity;
		for (const node of this.nodes.values()) {
			left = Math.min(left, node.x - NODE_WIDTH / 2); right = Math.max(right, node.x + NODE_WIDTH / 2 + 8);
			top = Math.min(top, node.y - NODE_HEIGHT / 2); bottom = Math.max(bottom, node.y + NODE_HEIGHT / 2);
		}
		const margin = 40, scale = Math.max(0.1, Math.min(1, (rect.width - 2 * margin) / (right - left), (rect.height - 2 * margin) / (bottom - top)));
		this.transform = { scale, x: rect.width / 2 - (left + right) / 2 * scale, y: rect.height / 2 - (top + bottom) / 2 * scale };
		this.present();
	}
	/** Loads the images of visible cards, nearest the centre first, up to the budget; releases the rest. One frame per burst. */
	private scheduleImages() {
		if (this.imageFrame !== undefined || this.disposed) return;
		const view = this.svg.ownerDocument.defaultView ?? window;
		this.imageFrame = view.requestAnimationFrame(() => { this.imageFrame = undefined; this.loadImages(); });
	}
	private loadImages() {
		if (this.disposed) return;
		const rect = this.svg.getBoundingClientRect(), view = { x: rect.width / 2, y: rect.height / 2 };
		const toScreen = (node: SurfaceNode) => ({ x: node.x * this.transform.scale + this.transform.x, y: node.y * this.transform.scale + this.transform.y });
		const visible = [...this.nodes.values()].filter(node => {
			if (!node.image || node.missing) return false;
			const point = toScreen(node), margin = NODE_WIDTH * this.transform.scale;
			return point.x > -margin && point.y > -margin && point.x < rect.width + margin && point.y < rect.height + margin;
		}).sort((a, b) => { const p = toScreen(a), q = toScreen(b); return Math.hypot(p.x - view.x, p.y - view.y) - Math.hypot(q.x - view.x, q.y - view.y) || a.key.localeCompare(b.key); })
			.slice(0, IMAGE_BUDGET);
		const wanted = new Set(visible.map(node => node.key));
		for (const slot of Array.from(this.nodeLayer.querySelectorAll<SVGGElement>('[data-image]'))) {
			const key = slot.getAttribute('data-image')!, image = slot.querySelector('image');
			if (!wanted.has(key)) { image?.remove(); continue; }
			if (image) continue;
			const href = this.nodes.get(key)?.image?.();
			if (!href) continue;
			const element = this.create('image', { x: -NODE_WIDTH / 2 + 6, y: -16, width: 32, height: 32, preserveAspectRatio: 'xMidYMid slice', class: 'saga-rel-node-picture' }, slot);
			element.setAttribute('href', href);
		}
	}
	/** Centres the view on a drawn note without changing the zoom. */
	reveal(key: string) {
		const node = this.nodes.get(key), rect = this.svg.getBoundingClientRect();
		if (!node) return;
		this.transform = { ...this.transform, x: rect.width / 2 - node.x * this.transform.scale, y: rect.height / 2 - node.y * this.transform.scale };
		this.present(); this.focusNode(key);
	}
	/** Keyboard focus on a drawn note, for a selection made outside the surface. */
	focusNode(key: string) { this.nodeLayer.querySelector<SVGGElement>(`[data-node="${CSS.escape(key)}"]`)?.focus(); }
	dispose() {
		this.disposed = true; this.cancel();
		if (this.imageFrame !== undefined) (this.svg.ownerDocument.defaultView ?? window).cancelAnimationFrame(this.imageFrame);
		this.imageFrame = undefined;
		for (const cleanup of this.cleanups.splice(0)) cleanup();
		this.element.remove();
	}
}

function clip(text: string, length: number) { return text.length > length ? text.slice(0, length - 1) + '…' : text; }
/** Where a line from a node's centre in direction (dx, dy) leaves its box. */
function boundary(node: { x: number; y: number }, dx: number, dy: number) {
	const length = Math.hypot(dx, dy) || 1, ux = dx / length, uy = dy / length;
	const t = Math.min(Math.abs(ux) > 1e-6 ? (NODE_WIDTH / 2 + 3) / Math.abs(ux) : Infinity, Math.abs(uy) > 1e-6 ? (NODE_HEIGHT / 2 + 3) / Math.abs(uy) : Infinity);
	return { x: node.x + ux * t, y: node.y + uy * t };
}
/** A quadratic curve between two boxes, bent by `offset`, with its arrowhead at the target and its label's anchor. */
export function edgeGeometry(from: { x: number; y: number }, to: { x: number; y: number }, offset: number) {
	const mx = (from.x + to.x) / 2, my = (from.y + to.y) / 2, dx = to.x - from.x, dy = to.y - from.y, length = Math.hypot(dx, dy) || 1;
	const control = { x: mx - dy / length * offset * 2, y: my + dx / length * offset * 2 };
	const start = boundary(from, control.x - from.x, control.y - from.y), end = boundary(to, control.x - to.x, control.y - to.y);
	const ux = end.x - control.x, uy = end.y - control.y, unit = Math.hypot(ux, uy) || 1, ax = ux / unit, ay = uy / unit;
	const arrow = `M ${end.x} ${end.y} L ${end.x - ax * 10 - ay * 5} ${end.y - ay * 10 + ax * 5} L ${end.x - ax * 10 + ay * 5} ${end.y - ay * 10 - ax * 5} Z`;
	const label = { x: 0.25 * start.x + 0.5 * control.x + 0.25 * end.x, y: 0.25 * start.y + 0.5 * control.y + 0.25 * end.y - 4 };
	return { path: `M ${start.x} ${start.y} Q ${control.x} ${control.y} ${end.x} ${end.y}`, arrow, label };
}
