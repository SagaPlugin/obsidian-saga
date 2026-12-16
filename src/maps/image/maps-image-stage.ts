import type { Vault } from 'obsidian';
import type { MapsOwnerScope } from '../storage/maps-owner';
import type { ImageMapDocument } from './maps-image-model';
import type { MapPoint } from '../maps-model';
import { readMapImage } from './maps-image-assets';

const NS = 'http://www.w3.org/2000/svg';
export interface ImageMapViewport { x: number; y: number; width: number; height: number; }
/** A leaf-owned alternative background and coordinate adapter. It never invokes
 * terrain/tile/fabric preparation and retains no pixels outside its leaf. */
export class MapsImageStage {
	readonly element: HTMLElement;
	readonly svg: SVGSVGElement;
	readonly plane: SVGSVGElement;
	readonly overlays: SVGGElement;
	private image: SVGImageElement;
	private url: string | null = null;
	private generation = 0;
	private disposed = false;
	private cleanups: (() => void)[] = [];
	private aspect: number;
	private active = true;
	private decoding: HTMLImageElement | null = null;
	private loading = false;
	private failed = false;
	private drag: { pointer: number; x: number; y: number; viewport: ImageMapViewport; moved: boolean } | null = null;
	private pointerDown?: (event: PointerEvent, point: MapPoint | null) => boolean;
	private clicked?: (event: MouseEvent, point: MapPoint | null) => void;
	constructor(document: Document, readonly viewport: ImageMapViewport, readonly map: ImageMapDocument,
		private changed: () => void, private status: (message: string) => void) {
		this.aspect = map.image.width / map.image.height;
		this.element = document.createElement('div'); this.element.className = 'saga-maps-surface';
		this.element.style.setProperty('--saga-maps-aspect', String(this.aspect));
		this.svg = document.createElementNS(NS, 'svg'); this.svg.setAttribute('class','saga-image-map-surface is-political'); this.element.append(this.svg);
		this.svg.setAttribute('role', 'group'); this.svg.setAttribute('tabindex', '0'); this.svg.setAttribute('aria-label', 'Image map');
		this.svg.classList.add('saga-map-landscape-surface');
		this.plane = document.createElementNS(NS, 'svg'); this.svg.append(this.plane);
		this.plane.setAttribute('viewBox', '0 0 1 1'); this.plane.setAttribute('width', String(this.aspect)); this.plane.setAttribute('height', '1');
		this.plane.setAttribute('preserveAspectRatio', 'none'); this.plane.setAttribute('overflow', 'visible'); this.plane.setAttribute('data-map-plane', 'image');
		this.image = document.createElementNS(NS, 'image'); this.image.setAttribute('width', '1'); this.image.setAttribute('height', '1');
		this.image.setAttribute('preserveAspectRatio', 'none'); this.image.setAttribute('pointer-events', 'none'); this.plane.append(this.image);
		this.overlays = document.createElementNS(NS, 'g'); this.plane.append(this.overlays);
		this.listen('wheel', event => {
			if (!this.active || this.disposed) return;
			event.preventDefault(); const ticks = (event as WheelEvent & { wheelDeltaY?: number }).wheelDeltaY;
			const distance = event.isTrusted && ticks && Number.isFinite(ticks) ? Math.abs(ticks) * (document.defaultView?.devicePixelRatio || 1) / 120 : event.deltaMode === 0 ? Math.abs(event.deltaY) / 100 : 1;
			this.zoom((event.deltaY > 0 ? 1.15 : .87) ** distance, this.coordinate(event));
		});
		this.listen('pointerdown', event => {
			if (!this.active || this.disposed) return;
			if (event.button !== 0) return;
			if (!event.shiftKey && this.pointerDown?.(event, this.coordinate(event))) return;
			this.drag = { pointer: event.pointerId, x: event.clientX, y: event.clientY, viewport: { ...this.viewport }, moved: false };
			this.svg.setPointerCapture(event.pointerId);
		});
		this.listen('pointermove', event => {
			const drag = this.drag; if (!drag || drag.pointer !== event.pointerId) return;
			const rect = this.svg.getBoundingClientRect(), fit = Math.min(rect.width / (drag.viewport.width * this.aspect), rect.height / drag.viewport.height);
			if (!(fit > 0)) return; const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
			if (Math.hypot(dx, dy) < 4 && !drag.moved) return; drag.moved = true;
			this.viewport.x = drag.viewport.x - dx / (fit * this.aspect); this.viewport.y = drag.viewport.y - dy / fit; this.present();
		});
		this.listen('pointerup', event => {
			const drag = this.drag; if (!drag || drag.pointer !== event.pointerId) return;
			this.drag = null; if (this.svg.hasPointerCapture(event.pointerId)) this.svg.releasePointerCapture(event.pointerId);
			if (!drag.moved && !event.shiftKey) this.clicked?.(event, this.coordinate(event));
		});
		this.listen('pointercancel', () => { this.drag = null; }); this.listen('lostpointercapture', () => { this.drag = null; }); this.present();
	}
	private listen<K extends keyof SVGElementEventMap>(type: K, callback: (event: SVGElementEventMap[K]) => void): void {
		const listener = callback as EventListener; this.svg.addEventListener(type, listener, type === 'wheel' ? { passive: false } : undefined);
		this.cleanups.push(() => this.svg.removeEventListener(type, listener));
	}
	coordinate(event: MouseEvent): MapPoint | null {
		const matrix = this.plane.getScreenCTM(); if (!matrix) return null;
		const transformed = new DOMPoint(event.clientX, event.clientY).matrixTransform(matrix.inverse());
		return Number.isFinite(transformed.x) && Number.isFinite(transformed.y) ? [transformed.x, transformed.y] : null;
	}
	onClick(callback: (event: MouseEvent, point: MapPoint | null) => void): void { this.clicked = callback; }
	get ready(): boolean { return this.active && !this.disposed && !!this.image.getAttribute('href'); }
	onPointerDown(callback: (event: PointerEvent, point: MapPoint | null) => boolean): void { this.pointerDown = callback; }
	cancelPan(): void { this.drag = null; }
	zoom(factor: number, anchor?: MapPoint | null): void {
		if (!Number.isFinite(factor) || factor <= 0) return;
		const width = Math.max(.05, Math.min(4, this.viewport.width * factor)), change = 1 - width / this.viewport.width;
		const point = anchor ?? [this.viewport.x + this.viewport.width / 2, this.viewport.y + this.viewport.height / 2];
		this.viewport.x += (point[0] - this.viewport.x) * change; this.viewport.y += (point[1] - this.viewport.y) * change;
		this.viewport.width = this.viewport.height = width; this.present();
	}
	fit(): void { Object.assign(this.viewport, { x: 0, y: 0, width: 1, height: 1 }); this.present(); }
	private present(): void {
		this.svg.setAttribute('viewBox', `${this.viewport.x * this.aspect} ${this.viewport.y} ${this.viewport.width * this.aspect} ${this.viewport.height}`); this.changed();
	}
	async load(vault: Vault, owner: MapsOwnerScope): Promise<void> {
		if (!this.active || this.disposed || this.url || this.loading || this.failed) return; const generation = ++this.generation; this.loading = true;
		try {
			const read = await readMapImage(vault, owner, this.map.image); if (!this.current(generation)) return;
			const url = URL.createObjectURL(new Blob([read.bytes], { type: this.map.image.mime })), decoded = this.element.ownerDocument.createElement('img');
			this.url = url;
			this.decoding = decoded;
			try {
				decoded.src = url; await decoded.decode();
				if (!this.current(generation) || !read.current()) return;
				if (decoded.naturalWidth !== this.map.image.width || decoded.naturalHeight !== this.map.image.height) throw new Error('Image orientation/dimensions changed. Relink image after reviewing alignment.');
				this.image.setAttribute('href', url); this.status('');
			} finally {
				decoded.removeAttribute('src'); decoded.remove();
				if (this.decoding === decoded) this.decoding = null;
				if (!this.current(generation) || this.image.getAttribute('href') !== url) { URL.revokeObjectURL(url); if (this.url === url) this.url = null; }
			}
		} catch (error) { if (this.current(generation)) { this.failed = true; this.status(error instanceof Error ? error.message : 'Image could not be decoded. Relink image to recover.'); } }
		finally { if (generation === this.generation) this.loading = false; }
	}
	private current(generation: number): boolean { return !this.disposed && this.active && generation === this.generation; }
	setActive(active: boolean): void {
		this.active = active; if (active) return; this.generation++;
		if (this.drag && this.svg.hasPointerCapture(this.drag.pointer)) this.svg.releasePointerCapture(this.drag.pointer);
		this.drag = null; this.image.removeAttribute('href');
		this.decoding?.removeAttribute('src'); this.decoding = null; this.loading = false; this.failed = false;
		if (this.url) URL.revokeObjectURL(this.url); this.url = null;
	}
	dispose(): void { this.disposed = true; this.setActive(false); for (const cleanup of this.cleanups) cleanup(); this.cleanups = []; this.clicked = undefined; this.pointerDown = undefined; this.element.remove(); }
}
