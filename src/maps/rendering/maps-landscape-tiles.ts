import { cityPathPieces } from '../city/rendering/maps-city-tiles';

const NS = 'http://www.w3.org/2000/svg';
export const LANDSCAPE_TILE_LIMITS = { pixels: 384, entries: 256, bytes: 48 * 1024 * 1024, mounted: 256 } as const;
interface Camera { x: number; y: number; width: number; height: number; }
interface Screen { width: number; height: number; x: number; y: number; dpr: number; }
/** Bound native clip-mask rasterization, independently of decoded tile residency.
 * Letterboxing and two device pixels of sampling margin remain inside the clip. */
export function landscapeClipWindow(camera: Camera, screen: Screen): number[] | undefined {
	if (![camera.x,camera.y,camera.width,camera.height,screen.x,screen.y,screen.width,screen.height,screen.dpr].every(Number.isFinite) || camera.width <= 0 || camera.height <= 0 || screen.width <= 0 || screen.height <= 0 || screen.x <= 0 || screen.y <= 0 || screen.dpr <= 0) return;
	const sx = screen.x/camera.width, sy = screen.y/camera.height;
	const width = screen.width/sx, height = screen.height/sy, px = 2/(sx*screen.dpr), py = 2/(sy*screen.dpr);
	const left = camera.x+(camera.width-width)/2, top = camera.y+(camera.height-height)/2;
	const box = [left-px,top-py,left+width+px,top+height+py];
	if ([sx,sy,width,height,px,py,...box].every(Number.isFinite) && sx > 0 && sy > 0 && px > 0 && py > 0 && box[2]! > box[0]! && box[3]! > box[1]!) return box;
	return;
}
/** Refuse oversized or singular coverage before enumeration. Transient layout
 * transforms must never turn a per-leaf bounded cache into an unbounded loop. */
export function landscapeTileCoverage(camera: Camera, screen: Screen, previewBytes = 0): { band: number; size: number; px: number; py: number; x0: number; y0: number; x1: number; y1: number } | undefined {
	if (![camera.x,camera.y,camera.width,camera.height,screen.x,screen.y,screen.width,screen.height,screen.dpr,previewBytes].every(Number.isFinite) || camera.width <= 0 || camera.height <= 0 || screen.width <= 0 || screen.height <= 0 || screen.x <= 0 || screen.y <= 0 || screen.dpr <= 0 || previewBytes < 0) return;
	const sx = screen.x/camera.width, sy = screen.y/camera.height;
	const band = Math.ceil(4*Math.log2(Math.max(sx,sy)*screen.dpr)), size = LANDSCAPE_TILE_LIMITS.pixels/2**(band/4);
	const px = Math.ceil(LANDSCAPE_TILE_LIMITS.pixels*sx/Math.max(sx,sy)), py = Math.ceil(LANDSCAPE_TILE_LIMITS.pixels*sy/Math.max(sx,sy));
	const wide = screen.width/sx, high = screen.height/sy, left = camera.x+(camera.width-wide)/2, top = camera.y+(camera.height-high)/2;
	const x0=Math.floor(left/size),y0=Math.floor(top/size),x1=Math.ceil((left+wide)/size),y1=Math.ceil((top+high)/size);
	if (![band,size,px,py].every(Number.isFinite) || size <= 0 || px <= 0 || py <= 0 || ![x0,y0,x1,y1].every(Number.isSafeInteger)) return;
	const columns=x1-x0,rows=y1-y0,count=columns*rows;
	if (columns <= 0 || rows <= 0 || columns > LANDSCAPE_TILE_LIMITS.mounted || rows > LANDSCAPE_TILE_LIMITS.mounted || count+1 > LANDSCAPE_TILE_LIMITS.mounted || count*(px+2)*(py+2)*4+previewBytes > LANDSCAPE_TILE_LIMITS.bytes) return;
	return {band,size,px,py,x0,y0,x1,y1};
}
interface Tile { key: string; node: SVGElement; image: SVGImageElement; url?: string; bytes: number; ready: boolean; aligned?: boolean; loading?: boolean; x: number; y: number; size: number; px: number; py: number; }
type TileJob = Pick<Tile, 'key' | 'x' | 'y' | 'size' | 'px' | 'py'>;
interface Paint {
	matrix: number[]; world: number[]; clip?: { d: string; matrix: number[] }[]; clipRule?: CanvasFillRule; opacity: number; children: Paint[]; d?: string;
	fill: string; stroke: string; fillOpacity: number; strokeOpacity: number; width: number;
	cap: CanvasLineCap; join: CanvasLineJoin; miter: number; dash: number[]; dashOffset: number; rule: CanvasFillRule;
}
interface PathSegment { d: string; end: string; box: number[]; }
interface PathChunk extends PathSegment { segments: PathSegment[]; }
interface PathWindow { original: string; loops: { start: string; closed: boolean; chunks: PathChunk[] }[]; }
interface FallbackPath { node: SVGPathElement; pieces: { d: string; box: number[]; window?: PathWindow }[]; pad: number; shown?: string; }
interface FallbackClip { node: SVGPathElement; window: PathWindow; shown?: string; }

/** Parse individual segments, including packed/implicit command repetitions.
 * Bounds use the transformed control hull, so excluded curves cannot cross ink. */
export function landscapePathWindow(data: string, matrix: number[]): PathWindow | undefined {
	if (/[^MLQCZ0-9eE+.,\s-]/u.test(data)) return;
	const result: PathWindow = { original: data, loops: [] };
	let loop: PathWindow['loops'][number] | undefined, segments: PathSegment[] = [], at = [0, 0], first = at;
	const [a,b,c,d,e,f] = matrix as [number,number,number,number,number,number];
	const finish = () => {
		if (!loop) return;
		for (let i = 0; i < segments.length; i += 32) {
			const part = segments.slice(i,i+32);
			loop.chunks.push({ d: part.map(s=>s.d).join(''), end: part[part.length-1]!.end,
				box: [Math.min(...part.map(s=>s.box[0]!)),Math.min(...part.map(s=>s.box[1]!)),Math.max(...part.map(s=>s.box[2]!)),Math.max(...part.map(s=>s.box[3]!))], segments: part });
		}
		result.loops.push(loop); segments = [];
	};
	const append = (op: string, values: number[]) => {
		const points = [at]; for (let i=0;i<values.length;i+=2) points.push([values[i]!,values[i+1]!]);
		const world = points.map(([x,y])=>[a*x!+c*y!+e,b*x!+d*y!+f]); at = values.slice(-2);
		segments.push({ d: op+values.join(' '), end: at.join(' '), box: [Math.min(...world.map(p=>p[0]!)),Math.min(...world.map(p=>p[1]!)),Math.max(...world.map(p=>p[0]!)),Math.max(...world.map(p=>p[1]!))] });
	};
	for (const [,op,raw] of data.matchAll(/([MLQCZ])([^MLQCZ]*)/gu)) {
		const values = (raw!.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/gu) ?? []).map(Number);
		const count = op === 'C' ? 6 : op === 'Q' ? 4 : op === 'Z' ? 0 : 2;
		if (values.some(v=>!Number.isFinite(v)) || (count ? !values.length || values.length % count : values.length)) return;
		if (op === 'M') {
			finish(); first = values.slice(0,2); at = first; loop = {start:'M'+first.join(' '),closed:false,chunks:[]};
			for (let i=2;i<values.length;i+=2) append('L',values.slice(i,i+2));
		} else {
			if (!loop || loop.closed) return;
			if (op === 'Z') { append('L',first); loop.closed = true; }
			else for (let i=0;i<values.length;i+=count) append(op!,values.slice(i,i+count));
		}
	}
	finish(); return result;
}

/** Chords replace only runs wholly inside one excluded half-plane. Visible
 * curves and compound winding stay exact; callers include stroke/sample margins. */
export function windowLandscapePath(path: PathWindow, box: number[]): string {
	const outside = (b: number[]) => (b[2]! < box[0]! ? 1 : 0) | (b[0]! > box[2]! ? 2 : 0) | (b[3]! < box[1]! ? 4 : 0) | (b[1]! > box[3]! ? 8 : 0);
	let changed = false;
	const loops = path.loops.map(loop => {
		let result = loop.start, pending = '', mask = 0;
		const emit = (segment: PathSegment, excluded: number) => {
			if (excluded && (!pending || (mask & excluded))) { mask = pending ? mask & excluded : excluded; pending = segment.end; changed = true; return; }
			if (pending) { result += 'L'+pending; pending = ''; }
			if (excluded) { pending = segment.end; mask = excluded; changed = true; } else result += segment.d;
		};
		for (const chunk of loop.chunks) {
			const excluded = outside(chunk.box);
			if (excluded) emit(chunk,excluded); else for (const segment of chunk.segments) emit(segment,outside(segment.box));
		}
		return result+(pending ? 'L'+pending : '')+(loop.closed ? 'Z' : '');
	});
	return changed ? loops.join('') : path.original;
}
declare const splitLandscapePath: typeof cityPathPieces;

/** Self-contained worker: only immutable presentation strings/styles cross this boundary. */
function landscapeWorker(): void {
	interface Segment { op: string; values: number[]; from: number[]; box: number[]; }
	interface Loop { path: Path2D; segments: Segment[]; closed: boolean; }
	interface Ink extends Paint { path?: Path2D; clipPath?: Path2D; pieces?: { box: number[] }[]; children: Ink[]; loops?: Loop[]; }
	let root: Ink;
	const scratch: OffscreenCanvas[] = [];
	// CPU unorm8 compositing accumulates rounding bias in the many translucent
	// terrain layers. Use float16 readback, or the native-quality GPU path when the
	// owning runtime cannot supply it; never trade cartographic color for latency.
	const probe = new OffscreenCanvas(1, 1), readback = { willReadFrequently: true, colorType: 'float16' };
	type PrecisionContext = OffscreenCanvasRenderingContext2D & { getContextAttributes?: () => { colorType?: string } };
	const precision: PrecisionContext | null = probe.getContext('2d', readback);
	const supported = precision?.getContextAttributes?.()?.colorType === 'float16';
	const settings = supported ? readback : { willReadFrequently: false };
	probe.width = probe.height = 0;
	const bounds = (points: number[][], matrix: number[]): number[] => {
		const [a, b, c, d, e, f] = matrix as [number, number, number, number, number, number], transformed = points.map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f]);
		return [Math.min(...transformed.map(p => p[0]!)), Math.min(...transformed.map(p => p[1]!)), Math.max(...transformed.map(p => p[0]!)), Math.max(...transformed.map(p => p[1]!))];
	};
	const loops = (data: string, matrix: number[]): Loop[] | undefined => {
		const result: Loop[] = [];
		for (const piece of splitLandscapePath(data)) {
			const loop: Loop = { path: new Path2D(piece.d), segments: [], closed: /Z\s*$/u.test(piece.d) }; let at = [0, 0], first = at;
			for (const [, op, raw] of piece.d.matchAll(/([A-DF-Za-df-z])([^A-DF-Za-df-z]*)/gu)) {
				const values = (raw!.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/gu) ?? []).map(Number);
				if (op === 'M') { if (values.length !== 2) return; at = values; first = at; continue; }
				const count = op === 'L' ? 2 : op === 'Q' ? 4 : op === 'C' ? 6 : op === 'Z' ? 0 : -1; if (count < 0 || count && values.length % count) return;
				for (let offset = 0; offset < (count ? values.length : 1); offset += count || 1) {
					const part = count ? values.slice(offset, offset + count) : first, points = [at];
					for (let i = 0; i < part.length; i += 2) points.push([part[i]!, part[i + 1]!]);
					loop.segments.push({ op: op!, values: part, from: at, box: bounds(points, matrix) }); at = part.slice(-2);
				}
			}
			result.push(loop);
		}
		return result;
	};
	const strokeWindow = (paint: Ink, tile: TileJob): Path2D => {
		if (!paint.loops || paint.dash.length) return paint.path!;
		const scale = Math.hypot(paint.world[0]!, paint.world[1]!) + Math.hypot(paint.world[2]!, paint.world[3]!);
		const pad = paint.width * scale * Math.max(1, paint.miter) + tile.size * 2 / Math.min(tile.px, tile.py), path = new Path2D();
		for (const loop of paint.loops) {
			const shown = loop.segments.map(s => s.box[0]! <= tile.x + tile.size + pad && s.box[2]! >= tile.x - pad && s.box[1]! <= tile.y + tile.size + pad && s.box[3]! >= tile.y - pad), gap = shown.indexOf(false);
			if (gap < 0) { path.addPath(loop.path); continue; }
			// Start beyond a culled segment, so an original closed-ring join is never
			// replaced by a cap inside the tile. New caps lie beyond its stroke margin.
			let active = false;
			for (let i = 0; i < loop.segments.length; i++) {
				const index = loop.closed ? (gap + 1 + i) % loop.segments.length : i, segment = loop.segments[index]!;
				if (!shown[index]) { active = false; continue; }
				if (!active) { path.moveTo(segment.from[0]!, segment.from[1]!); active = true; }
				const v = segment.values;
				if (segment.op === 'Q') path.quadraticCurveTo(v[0]!, v[1]!, v[2]!, v[3]!);
				else if (segment.op === 'C') path.bezierCurveTo(v[0]!, v[1]!, v[2]!, v[3]!, v[4]!, v[5]!);
				else path.lineTo(v[0]!, v[1]!);
			}
		}
		return path;
	};
	const read = (paint: Paint): Ink => {
		const result: Ink = { ...paint, children: paint.children.map(read) };
		if (paint.d !== undefined) {
			result.path = new Path2D(paint.d);
			if (paint.stroke !== 'none' && paint.width > 0) result.loops = loops(paint.d, paint.world);
			const [a, b, c, d, e, f] = paint.world as [number, number, number, number, number, number];
			result.pieces = splitLandscapePath(paint.d).map(piece => {
				const [x0, y0, x1, y1] = piece.box, points = [[x0, y0], [x1, y0], [x0, y1], [x1, y1]].map(([x, y]) => [a * x! + c * y! + e, b * x! + d * y! + f]);
				return { box: [Math.min(...points.map(p => p[0]!)), Math.min(...points.map(p => p[1]!)), Math.max(...points.map(p => p[0]!)), Math.max(...points.map(p => p[1]!))] };
			});
		}
		if (paint.clip) { result.clipPath = new Path2D(); for (const path of paint.clip) result.clipPath.addPath(new Path2D(path.d), new DOMMatrix(path.matrix)); }
		return result;
	};
	const draw = (context: OffscreenCanvasRenderingContext2D, paint: Ink, tile: TileJob): void => {
		if (!paint.opacity) return;
		context.save(); context.transform(...paint.matrix as [number, number, number, number, number, number]);
		if (paint.clipPath) context.clip(paint.clipPath, paint.clipRule ?? 'nonzero');
		let target = context, layer: OffscreenCanvas | undefined;
		if (paint.opacity !== 1 && (!paint.path || paint.fill !== 'none' && paint.stroke !== 'none' && paint.width > 0)) {
			layer = scratch.pop() ?? new OffscreenCanvas(tile.px + 2, tile.py + 2); layer.width = tile.px + 2; layer.height = tile.py + 2;
			target = layer.getContext('2d', settings)!; target.setTransform(context.getTransform());
		}
		if (paint.path) {
			const scale = Math.hypot(paint.world[0]!, paint.world[1]!) + Math.hypot(paint.world[2]!, paint.world[3]!);
			const pad = paint.width * scale * Math.max(1, paint.miter) + tile.size * 2 / Math.min(tile.px, tile.py);
			if (paint.pieces!.some(p => p.box[0]! <= tile.x + tile.size + pad && p.box[2]! >= tile.x - pad && p.box[1]! <= tile.y + tile.size + pad && p.box[3]! >= tile.y - pad)) {
				const opacity = layer ? 1 : paint.opacity;
				if (paint.fill !== 'none') { target.fillStyle = paint.fill; target.globalAlpha = opacity * paint.fillOpacity; target.fill(paint.path, paint.rule); }
				if (paint.stroke !== 'none' && paint.width > 0) {
					target.strokeStyle = paint.stroke; target.globalAlpha = opacity * paint.strokeOpacity; target.lineWidth = paint.width; target.lineCap = paint.cap; target.lineJoin = paint.join; target.miterLimit = paint.miter;
					target.setLineDash(paint.dash); target.lineDashOffset = paint.dashOffset; target.stroke(strokeWindow(paint, tile));
				}
			}
		} else for (const child of paint.children) draw(target, child, tile);
		if (layer) { context.setTransform(1, 0, 0, 1, 0, 0); context.globalAlpha = paint.opacity; context.drawImage(layer, 0, 0); scratch.push(layer); }
		context.restore();
	};
	let queue = Promise.resolve();
	self.onmessage = (event: MessageEvent<{ paint?: Paint; tiles?: TileJob[] }>) => {
		// Encoding yields: keep source changes and batches in message order.
		const data = event.data;
		queue = queue.then(async () => {
			if (data.paint) { root = read(data.paint); return; }
			const results: { key: string; blob: Blob }[] = [];
			const jobs = data.tiles ?? [], first = jobs[0];
			const bx = first ? Math.floor(Math.round(first.x / first.size) / 2) * 2 : 0, by = first ? Math.floor(Math.round(first.y / first.size) / 2) * 2 : 0;
			const cluster = jobs.length >= 3 && jobs.every(t => t.size === first!.size && t.px === first!.px && t.py === first!.py && Math.floor(Math.round(t.x / t.size) / 2) * 2 === bx && Math.floor(Math.round(t.y / t.size) / 2) * 2 === by);
			// Adjacent tiles share one exact composition. The pixel scale and sample
			// origin are unchanged; each PNG still includes its own one-pixel gutter.
			const batches = cluster ? [jobs] : jobs.map(job => [job]);
			for (const batch of batches) {
				const source = batch[0]!, tile = cluster ? { ...source, x: bx * source.size, y: by * source.size, size: source.size * 2, px: source.px * 2, py: source.py * 2 } : source;
				const canvas = new OffscreenCanvas(tile.px + 2, tile.py + 2), context = canvas.getContext('2d', settings)!;
				context.setTransform(tile.px / tile.size, 0, 0, tile.py / tile.size, 1 - tile.x * tile.px / tile.size, 1 - tile.y * tile.py / tile.size);
				draw(context, root, tile);
				// Quantize once after all compositing. Float16 PNGs would double decoded
				// image residency and inflate the retained payload for no displayed gain.
				const output = supported ? new OffscreenCanvas(canvas.width, canvas.height) : canvas;
				if (output !== canvas) output.getContext('2d', { willReadFrequently: true })!.drawImage(canvas, 0, 0);
				for (const job of batch) {
					const png = cluster ? new OffscreenCanvas(job.px + 2, job.py + 2) : output;
					if (png !== output) png.getContext('2d', { willReadFrequently: true })!.drawImage(output, Math.round((job.x-tile.x)/job.size)*job.px, Math.round((job.y-tile.y)/job.size)*job.py, png.width, png.height, 0, 0, png.width, png.height);
					results.push({ key: job.key, blob: await png.convertToBlob({ type: 'image/png' }) }); if (png !== output) png.width = png.height = 0;
				}
				canvas.width = canvas.height = output.width = output.height = 0;
			}
			self.postMessage(results);
		}).catch(() => { self.postMessage({ error: true }); });
	};
}
let landscapeId = 0;

/** Bounded per-leaf tiles. Zoom temporarily scales accepted terrain; after input
 * stops, unfinished regions immediately return to their exact native vectors. */
export class LandscapeTiles {
	private tiles = new Map<string, Tile>();
	private wanted = new Set<string>();
	private queue: Tile[] = [];
	private disposed = false;
	private bytes = 0;
	private group: SVGGElement;
	private fallback: SVGElement;
	private missing: SVGPathElement;
	private signature = '';
	private worker: Worker;
	private pending = new Set<string>();
	private readPaint: () => Paint;
	private scenes = new Map<number, Paint>();
	private paintedScene: number;
	private screen?: Screen;
	private document: Document;
	private fallbackPaths: FallbackPath[] = [];
	private fallbackClips: FallbackClip[] = [];
	private fallbackScenes = new Map<number, { element: SVGElement; paths: FallbackPath[]; clips: FallbackClip[] }>();
	private alignTimer?: number;
	private presentFrame?: number;
	private alignmentCamera?: Camera;
	private preview?: Tile;
	private zoomTimer?: number;
	private zoomCamera?: Camera;
	zooming = false;
	get needsRemount(): boolean { return this.physical.ownerDocument !== this.document; }
	/** The native SVG stays laid out (its paint is read) but is hidden while tiles present it. */
	private hidePhysical(hidden: boolean): void { this.physical.setCssProps({ opacity: hidden ? '0' : '' }); }
	constructor(private physical: SVGElement, private plane: SVGSVGElement, private visible: () => boolean, private scene = 1, private zoomEnded?: () => void) {
		const document = physical.ownerDocument, view = document.defaultView!; let base = plane.getScreenCTM()!.inverse();
		this.document = document;
		const tuple = (m: DOMMatrix) => [m.a, m.b, m.c, m.d, m.e, m.f];
		const read = (node: SVGGraphicsElement): Paint => {
			const css = view.getComputedStyle(node);
			// Unsupported external styles retain native SVG rather than approximate their ink.
			if (css.filter !== 'none' || css.vectorEffect !== 'none' || css.mixBlendMode !== 'normal' || css.maskImage !== 'none' || css.paintOrder !== 'normal' || /url\(/u.test(css.fill + css.stroke) || /%/u.test(css.strokeWidth + css.strokeDasharray)) throw new Error('Native SVG is required for this landscape style.');
			const matrix = node.transform.baseVal.consolidate()?.matrix ?? new DOMMatrix();
			const result: Paint = { matrix: tuple(matrix), world: tuple(base.multiply(node.getScreenCTM()!)), opacity: Number(css.opacity), children: [],
				fill: css.fill, stroke: css.stroke, fillOpacity: Number(css.fillOpacity), strokeOpacity: Number(css.strokeOpacity), width: parseFloat(css.strokeWidth) || 0,
				cap: css.strokeLinecap as CanvasLineCap, join: css.strokeLinejoin as CanvasLineJoin, miter: Number(css.strokeMiterlimit),
				dash: css.strokeDasharray === 'none' ? [] : css.strokeDasharray.split(/[ ,]+/u).map(Number.parseFloat), dashOffset: parseFloat(css.strokeDashoffset) || 0, rule: css.fillRule as CanvasFillRule };
			if (css.display === 'none' || css.visibility === 'hidden') { result.opacity = 0; return result; }
			const clipId = css.clipPath.match(/#([^)"']+)/u)?.[1];
			if (css.clipPath !== 'none' && !clipId) throw new Error('Native SVG is required for this landscape clip.');
			if (clipId) {
				const clip = document.getElementById(clipId), paths = clip?.querySelectorAll<SVGPathElement>('path');
				if (!clip || !paths || paths.length !== 1 || clip.getAttribute('clipPathUnits') === 'objectBoundingBox' || clip.hasAttribute('transform')) throw new Error('Native SVG is required for this landscape clip.');
				result.clipRule = view.getComputedStyle(paths[0]!).clipRule as CanvasFillRule;
				result.clip = Array.from(paths).map(path => ({ d: path.getAttribute('d') ?? '', matrix: tuple(path.transform.baseVal.consolidate()?.matrix ?? new DOMMatrix()) }));
			}
			if (node.tagName.toLowerCase() === 'path') {
				result.d = node.getAttribute('d') ?? '';
				if (/[^MLQCZ0-9eE+.,\s-]/u.test(result.d)) throw new Error('Native SVG is required for these landscape commands.');
			}
			else for (const child of Array.from(node.children)) if (child.tagName.toLowerCase() === 'g' || child.tagName.toLowerCase() === 'path') result.children.push(read(child as SVGGraphicsElement));
			return result;
		};
		this.readPaint = () => { base = plane.getScreenCTM()!.inverse(); return read(physical as SVGGraphicsElement); };
		const paint = this.readPaint(), id = `landscape-${++landscapeId}`;
		this.scenes.set(scene, paint); this.paintedScene = scene;
		const url = URL.createObjectURL(new Blob([`const splitLandscapePath = ${cityPathPieces.toString()}; (${landscapeWorker.toString()})();`], { type: 'text/javascript' }));
		try { this.worker = new Worker(url); } finally { URL.revokeObjectURL(url); }
		this.group = document.createElementNS(NS, 'g'); this.group.setAttribute('aria-hidden', 'true'); this.group.setAttribute('pointer-events', 'none'); this.group.setAttribute('data-landscape-tiles', '');
		this.fallback = physical.cloneNode(true) as SVGElement; this.fallback.setAttribute('pointer-events', 'none'); this.fallback.setAttribute('aria-hidden', 'true'); this.fallback.setAttribute('class', 'saga-map-physical-fallback');
		const ids = new Map<string, string>();
		for (const node of Array.from(this.fallback.querySelectorAll('[id]'))) { const old = node.id; node.id = `${id}-${old}`; ids.set(old, node.id); }
		for (const node of [this.fallback, ...Array.from(this.fallback.querySelectorAll('*'))]) for (const attr of Array.from(node.attributes)) {
			const value = attr.value.replace(/url\(#([^)]+)\)/gu, (match, old: string) => ids.has(old) ? `url(#${ids.get(old)})` : match); if (value !== attr.value) node.setAttribute(attr.name, value);
		}
		const clip = document.createElementNS(NS, 'clipPath'); clip.id = `${id}-missing`; this.missing = document.createElementNS(NS, 'path'); this.missing.setAttribute('clip-rule','evenodd'); clip.appendChild(this.missing); this.group.appendChild(clip);
		this.fallback.setAttribute('clip-path', `url(#${clip.id})`); physical.parentNode!.insertBefore(this.group, physical); physical.parentNode!.insertBefore(this.fallback, physical);
		try { this.readFallback(paint); this.fallbackScenes.set(scene, { element: this.fallback, paths: this.fallbackPaths, clips: this.fallbackClips }); }
		catch (error) { this.dispose(); throw error; }
		this.hidePhysical(true);
		this.worker.onmessage = (event: MessageEvent<{ key: string; blob: Blob }[] | { error: true }>) => {
			this.pending.clear();
			if ('error' in event.data || this.disposed || this.needsRemount || !this.visible()) { this.dispose(); return; }
			for (const { key, blob } of event.data) {
				const tile = this.tiles.get(key); if (!tile) continue;
				this.evict(blob.size); if (this.tiles.get(key) !== tile) continue;
				if (this.bytes + blob.size > LANDSCAPE_TILE_LIMITS.bytes) { this.dispose(); return; }
				tile.url = URL.createObjectURL(blob); tile.bytes += blob.size; this.bytes += blob.size; tile.loading = true;
				tile.image.onload = () => {
					if (this.disposed || this.tiles.get(key) !== tile) return;
					if (this.needsRemount || !this.visible()) { this.dispose(); return; }
					tile.loading = false; tile.ready = true; this.requestPresent();
				};
				tile.image.onerror = () => this.dispose(); tile.image.setAttribute('href', tile.url);
			} this.requestPresent(); this.work();
		};
		this.worker.onerror = () => this.dispose(); this.worker.postMessage({ paint });
		// One bounded overview covers all accepted ink, including transformed parent
		// context and stroke margins, when zooming out beyond the last painted view.
		const bounds = (ink: Paint): number[] | undefined => {
			const transform = (box: number[], m: number[]) => {
				const points = [[box[0]!,box[1]!],[box[0]!,box[3]!],[box[2]!,box[1]!],[box[2]!,box[3]!]].map(([x,y])=>[m[0]!*x!+m[2]!*y!+m[4]!,m[1]!*x!+m[3]!*y!+m[5]!]);
				return [Math.min(...points.map(p=>p[0]!)),Math.min(...points.map(p=>p[1]!)),Math.max(...points.map(p=>p[0]!)),Math.max(...points.map(p=>p[1]!))];
			};
			if (!ink.opacity) return;
			const boxes = ink.d === undefined ? ink.children.flatMap(child=>{const b=bounds(child);return b?[b]:[];}) : cityPathPieces(ink.d).map(piece=>{
				const b = transform(piece.box,ink.world), pad = ink.stroke === 'none' ? 0 : ink.width*(Math.hypot(ink.world[0]!,ink.world[1]!)+Math.hypot(ink.world[2]!,ink.world[3]!))*Math.max(1,ink.miter);
				return [b[0]!-pad,b[1]!-pad,b[2]!+pad,b[3]!+pad];
			});
			if (!boxes.length) return;
			const b = [Math.min(...boxes.map(b=>b[0]!)),Math.min(...boxes.map(b=>b[1]!)),Math.max(...boxes.map(b=>b[2]!)),Math.max(...boxes.map(b=>b[3]!))];
			if (ink.clip) {
				const clips = ink.clip.flatMap(clip=>{const m=new DOMMatrix(ink.world).multiply(new DOMMatrix(clip.matrix));return cityPathPieces(clip.d).map(piece=>transform(piece.box,[m.a,m.b,m.c,m.d,m.e,m.f]));});
				if (!clips.length) return;
				b[0]=Math.max(b[0]!,Math.min(...clips.map(b=>b[0]!)));b[1]=Math.max(b[1]!,Math.min(...clips.map(b=>b[1]!)));
				b[2]=Math.min(b[2]!,Math.max(...clips.map(b=>b[2]!)));b[3]=Math.min(b[3]!,Math.max(...clips.map(b=>b[3]!)));
			}
			return b[2]!>b[0]!&&b[3]!>b[1]!?b:undefined;
		};
		try {
			const box = bounds(paint) ?? [0,0,1,1], size = Math.max(box[2]!-box[0]!,box[3]!-box[1]!) * 1.01;
			this.preview = this.createTile(`${scene}:preview`,(box[0]!+box[2]!-size)/2,(box[1]!+box[3]!-size)/2,size,768,768);
			this.preview.node.setAttribute('clip-path',`url(#${clip.id})`);
			this.group.appendChild(this.preview.node); this.queue.push(this.preview);
		} catch (error) { this.dispose(); throw error; }
	}
	/** Pause terrain painting, retain the last view and cover newly exposed ground
	 * with the accepted overview. Foreground and native hit geometry stay live. */
	beginZoom(): void {
		if (this.disposed) return;
		if (this.needsRemount || !this.visible()) { this.dispose(); return; }
		if (this.zoomTimer !== undefined) this.document.defaultView!.clearTimeout(this.zoomTimer);
		this.zooming = true;
		this.zoomTimer = this.document.defaultView!.setTimeout(() => {
			this.endZoom();
			if (this.needsRemount || !this.visible()) { this.dispose(); return; }
			this.zoomEnded?.();
			const camera = this.zoomCamera;
			if (camera && !this.disposed) { this.signature = ''; this.update(camera); if (!this.disposed) { this.alignTiles(camera); this.present(); } }
		},250);
	}
	endZoom(): void {
		if (this.zoomTimer !== undefined) this.document.defaultView!.clearTimeout(this.zoomTimer);
		this.zoomTimer = undefined; this.zooming = false;
	}
	/** The two accepted terrain tiers share this leaf's byte/entry budget. A tier
	 * switch changes the source, never the authority or the already painted tiles. */
	changeScene(scene: number): void {
		if (this.disposed || this.scene === scene) return;
		this.hidePhysical(false); const paint = this.scenes.get(scene) ?? this.readPaint(); this.scenes.set(scene, paint);
		this.fallback.remove();
		const retained = this.fallbackScenes.get(scene);
		if (retained) { this.fallback = retained.element; this.fallbackPaths = retained.paths; this.fallbackClips = retained.clips; }
		else {
			this.fallback = this.physical.cloneNode(true) as SVGElement;
			this.fallback.setAttribute('class', 'saga-map-physical-fallback'); this.fallback.setAttribute('pointer-events', 'none'); this.fallback.setAttribute('aria-hidden', 'true');
			const prefix = `landscape-${++landscapeId}`, ids = new Map<string, string>();
			for (const node of Array.from(this.fallback.querySelectorAll('[id]'))) { const old = node.id; node.id = `${prefix}-${old}`; ids.set(old, node.id); }
			for (const node of [this.fallback, ...Array.from(this.fallback.querySelectorAll('*'))]) for (const attr of Array.from(node.attributes)) {
				const value = attr.value.replace(/url\(#([^)]+)\)/gu, (match, old: string) => ids.has(old) ? `url(#${ids.get(old)})` : match); if (value !== attr.value) node.setAttribute(attr.name, value);
			}
			this.fallback.setAttribute('clip-path', `url(#${this.missing.parentElement!.id})`);
		}
		this.physical.parentNode!.insertBefore(this.fallback, this.physical); this.hidePhysical(true);
		if (!retained) { this.readFallback(paint); this.fallbackScenes.set(scene, { element: this.fallback, paths: this.fallbackPaths, clips: this.fallbackClips }); }
		this.scene = scene; this.signature = ''; this.queue = []; this.wanted.clear();
	}
	update(camera: Camera, resized = false): void {
		if (this.disposed) return;
		if (this.needsRemount || !this.visible()) { this.dispose(); return; }
		const view = this.plane.ownerDocument.defaultView!, dpr = view.devicePixelRatio || 1;
		this.zoomCamera = { ...camera };
		if (resized) this.endZoom();
		const prior = this.alignmentCamera;
		if (!prior || prior.x !== camera.x || prior.y !== camera.y || prior.width !== camera.width || prior.height !== camera.height || resized || dpr !== this.screen?.dpr) {
			this.alignmentCamera = { ...camera };
			if (this.alignTimer !== undefined) view.clearTimeout(this.alignTimer);
			for (const tile of this.tiles.values()) if (tile.aligned) { this.placeTile(tile, tile.x, tile.y, tile.size, tile.size); tile.aligned = false; }
			// Changing every tile viewport during input forces fresh browser raster
			// work. Align only the clipping edges after the camera rests; the image
			// coordinates, resolution and native foreground never change.
			this.alignTimer = view.setTimeout(() => {
				this.alignTimer = undefined;
				if (this.needsRemount || !this.visible()) { this.dispose(); return; }
				if (!this.zooming) this.alignTiles(this.alignmentCamera!); this.present();
			}, 250);
		}
		if (!this.screen || resized || dpr !== this.screen.dpr) {
			const matrix = this.plane.getScreenCTM(); if (!matrix) return;
			const rect = (this.plane.ownerSVGElement ?? this.plane).getBoundingClientRect();
			this.screen = { width: rect.width, height: rect.height, x: Math.abs(matrix.a) * camera.width, y: Math.abs(matrix.d) * camera.height, dpr };
		}
		if (this.zooming && this.preview?.ready) { this.present(); this.work(); return; }
		// Whole octaves can allocate almost four times the required pixels. At DPR 2
		// an ordinary wide leaf then exceeded the budget and permanently fell back
		// to SVG. Quarter octaves still meet/exceed device resolution, with at most
		// sqrt(2) pixel overhead, and retain reusable bands during continuous zoom.
		const coverage = landscapeTileCoverage(camera,this.screen,this.preview?.bytes);
		if (!coverage) { this.dispose(); return; }
		const {band,size,px,py,x0,y0,x1,y1} = coverage, wanted = new Set<string>();
		// Include the visible letterbox/outside-map area: edge strokes may extend
		// beyond normalized bounds, and the native presentation keeps that ink.
		for (let y = y0; y < y1; y++)
			for (let x = x0; x < x1; x++) wanted.add(`${this.scene}:${band}:${x}:${y}`);
		const signature = [...wanted].join('|'); if (signature === this.signature) { this.present(); return; } this.signature = signature;
		this.wanted = wanted;
		for (const tile of this.tiles.values()) if (!wanted.has(tile.key) && tile !== this.preview) tile.node.remove();
		this.queue = this.queue.filter(tile => wanted.has(tile.key) || tile === this.preview);
		for (const key of wanted) {
			let tile = this.tiles.get(key);
			if (tile) { this.tiles.delete(key); this.tiles.set(key, tile); }
			else {
				const [, , xx, yy] = key.split(':').map(Number), x = xx! * size, y = yy! * size;
				tile = this.createTile(key,x,y,size,px,py);
			}
			if (!tile.ready && !tile.loading && !this.pending.has(key) && !this.queue.includes(tile)) this.queue.push(tile);
			if (tile.node.parentNode !== this.group) this.group.appendChild(tile.node);
		}
		const cx = camera.x + camera.width / 2, cy = camera.y + camera.height / 2;
		this.queue.sort((a,b)=>Math.hypot(a.x+a.size/2-cx,a.y+a.size/2-cy)-Math.hypot(b.x+b.size/2-cx,b.y+b.size/2-cy));
		this.evict(); this.present(); this.work();
	}
	private createTile(key: string, x: number, y: number, size: number, px: number, py: number): Tile {
		const node = this.document.createElementNS(NS,'svg'), image = this.document.createElementNS(NS,'image');
		this.evict((px+2)*(py+2)*4,1);
		for (const [name,value] of Object.entries({x,y,width:size,height:size,viewBox:`${x} ${y} ${size} ${size}`,preserveAspectRatio:'none',overflow:'hidden',visibility:'hidden'})) node.setAttribute(name,String(value));
		for (const [name,value] of Object.entries({x:x-size/px,y:y-size/py,width:size*(1+2/px),height:size*(1+2/py),preserveAspectRatio:'none'})) image.setAttribute(name,String(value));
		node.appendChild(image);
		const tile: Tile = {key,node,image,bytes:(px+2)*(py+2)*4,ready:false,x,y,size,px,py}; this.tiles.set(key,tile); this.bytes += tile.bytes; return tile;
	}
	private placeTile(tile: Tile, x: number, y: number, width: number, height: number): void {
		for (const [name,value] of Object.entries({x,y,width,height,viewBox:`${x} ${y} ${width} ${height}`})) if (tile.node.getAttribute(name) !== String(value)) tile.node.setAttribute(name,String(value));
	}
	private alignTiles(camera: Camera): void {
		if (!this.screen) return;
		const screen = this.screen, sx = screen.x / camera.width, sy = screen.y / camera.height;
		const left = camera.x + camera.width / 2 - screen.width / sx / 2, top = camera.y + camera.height / 2 - screen.height / sy / 2;
		const snapX = (x: number) => left + Math.round((x-left)*sx*screen.dpr)/(screen.dpr*sx);
		const snapY = (y: number) => top + Math.round((y-top)*sy*screen.dpr)/(screen.dpr*sy);
		for (const key of this.wanted) {
			const tile = this.tiles.get(key)!;
			const x = snapX(tile.x), y = snapY(tile.y), width = snapX((Math.round(tile.x/tile.size)+1)*tile.size)-x, height = snapY((Math.round(tile.y/tile.size)+1)*tile.size)-y;
			this.placeTile(tile,x,y,width,height); tile.aligned = true;
		}
	}
	private readFallback(paint: Paint): void {
		this.fallbackPaths = [];
		const clips = new Map<SVGPathElement,{ matrix: string; clip?: FallbackClip }>();
		// The immutable paint tree already captured these exact source transforms
		// and stroke styles. Do not force a second style/layout read on the clone.
		const read = (node: SVGElement, paint: Paint) => {
			if (paint.clip?.length === 1) {
				const id = node.getAttribute('clip-path')?.match(/#([^)'" ]+)/u)?.[1], clip = id ? this.document.getElementById(id)?.querySelector('path') : null;
				if (clip && this.fallback.contains(clip)) {
					const world = new DOMMatrix(paint.world).multiply(new DOMMatrix(paint.clip[0]!.matrix)), matrix = [world.a,world.b,world.c,world.d,world.e,world.f], key = matrix.join(','), prior = clips.get(clip);
					if (!prior) { const window = landscapePathWindow(paint.clip[0]!.d,matrix); clips.set(clip,{matrix:key,clip:window ? {node:clip,window} : undefined}); }
					else if (prior.matrix !== key) prior.clip = undefined;
				}
			}
			if (paint.d === undefined) {
				const children = Array.from(node.children).filter(child => child.tagName.toLowerCase() === 'g' || child.tagName.toLowerCase() === 'path');
				paint.children.forEach((child,i) => read(children[i] as SVGElement,child)); return;
			}
			const m = new DOMMatrix(paint.world);
			const sum = m.a ** 2 + m.b ** 2 + m.c ** 2 + m.d ** 2, determinant = m.a * m.d - m.b * m.c;
			const stretch = Math.sqrt((sum + Math.sqrt(Math.max(0, sum ** 2 - 4 * determinant ** 2))) / 2);
			const pad = paint.stroke === 'none' ? 0 : paint.width * stretch * Math.max(1,paint.miter);
			const pieces = cityPathPieces(paint.d).map(piece => {
				const [x0, y0, x1, y1] = piece.box, points = [[x0,y0],[x1,y0],[x0,y1],[x1,y1]].map(([x,y]) => new DOMPoint(x,y).matrixTransform(m));
				return { d: piece.d, box: [Math.min(...points.map(p=>p.x)), Math.min(...points.map(p=>p.y)), Math.max(...points.map(p=>p.x)), Math.max(...points.map(p=>p.y))],
					window: !paint.dash.length && piece.d.length > 256 ? landscapePathWindow(piece.d,paint.world) : undefined };
			});
			this.fallbackPaths.push({ node: node as SVGPathElement, pieces, pad });
		};
		read(this.fallback,paint);
		this.fallbackClips = [...clips.values()].flatMap(item=>item.clip ? [item.clip] : []);
	}
	private cullFallback(): void {
		const missing = [...this.wanted].flatMap(key => { const tile = this.tiles.get(key); return tile && !tile.ready ? [tile] : []; });
		if (!missing.length) return;
		const margin = Math.max(...missing.map(t=>t.size*2/Math.min(t.px,t.py)));
		const box = [Math.min(...missing.map(t=>t.x))-margin,Math.min(...missing.map(t=>t.y))-margin,Math.max(...missing.map(t=>t.x+t.size))+margin,Math.max(...missing.map(t=>t.y+t.size))+margin];
		for (const clip of this.fallbackClips) { const d = windowLandscapePath(clip.window,box); if (clip.shown !== d) { clip.node.setAttribute('d',d); clip.shown = d; } }
		for (const path of this.fallbackPaths) {
			const window = [box[0]!-path.pad,box[1]!-path.pad,box[2]!+path.pad,box[3]!+path.pad];
			const d = path.pieces.filter(piece => missing.some(tile => {
				const pad = path.pad + tile.size * 2 / Math.min(tile.px, tile.py);
				return piece.box[0]! <= tile.x + tile.size + pad && piece.box[2]! >= tile.x - pad && piece.box[1]! <= tile.y + tile.size + pad && piece.box[3]! >= tile.y - pad;
			})).map(piece => piece.window ? windowLandscapePath(piece.window,window) : piece.d).join('');
			if (path.shown !== d) { path.node.setAttribute('d', d); path.shown = d; }
		}
	}
	private work(): void {
		if (this.disposed || this.pending.size || !this.queue.length) return;
		const overview = this.queue.find(tile=>tile===this.preview);
		if (this.zooming && !overview) return;
		const first = overview ?? this.queue[0]!, scene = Number(first.key.split(':')[0]);
		if (this.paintedScene !== scene) { this.worker.postMessage({ paint: this.scenes.get(scene) }); this.paintedScene = scene; }
		const bx = Math.floor(Math.round(first.x/first.size)/2), by = Math.floor(Math.round(first.y/first.size)/2);
		let batch = overview ? [overview] : this.queue.filter(t => t !== this.preview && Math.floor(Math.round(t.x/t.size)/2) === bx && Math.floor(Math.round(t.y/t.size)/2) === by).slice(0,4);
		if (overview) this.queue = this.queue.filter(t=>t!==overview);
		else if (batch.length >= 3) { const keys = new Set(batch.map(t=>t.key)); this.queue = this.queue.filter(t=>!keys.has(t.key)); }
		else batch = this.queue.splice(0,4);
		const tiles = batch.map(({ key, x, y, size, px, py }) => ({ key, x, y, size, px, py }));
		this.pending = new Set(tiles.map(tile => tile.key)); this.worker.postMessage({ tiles });
	}
	private requestPresent(): void {
		if (this.presentFrame !== undefined || this.disposed) return;
		this.presentFrame = this.document.defaultView!.requestAnimationFrame(() => {
			this.presentFrame = undefined;
			if (this.needsRemount || !this.visible()) { this.dispose(); return; }
			this.present();
		});
	}
	private present(): void {
		if (this.disposed) return;
		if (this.presentFrame !== undefined) this.document.defaultView!.cancelAnimationFrame(this.presentFrame); this.presentFrame = undefined;
		if (!this.screen || !this.alignmentCamera) return;
		const window = landscapeClipWindow(this.alignmentCamera,this.screen);
		if (!window) { this.dispose(); return; }
		// Publish ready images and their complementary vector mask together, once
		// per frame rather than rebuilding the mask on each individual PNG decode.
		for (const key of this.wanted) { const tile = this.tiles.get(key); if (tile?.ready) tile.node.removeAttribute('visibility'); }
		const previewing = this.zooming && this.preview?.ready;
		this.fallback.style.display = previewing ? 'none' : '';
		this.preview?.node.setAttribute('visibility',previewing ? 'visible' : 'hidden');
		if (!previewing) this.cullFallback();
		// A whole-map overview and retained coarse tiles can project to tens of
		// thousands of pixels during zoom. Their compound clip must never ask the
		// browser to rasterize that whole extent. Intersect both the outer rectangle
		// and its holes, preserving visible alpha and the sampling margin exactly.
		if (previewing) {
			const tile = this.preview!;
			window[0] = Math.max(window[0]!,tile.x); window[1] = Math.max(window[1]!,tile.y);
			window[2] = Math.min(window[2]!,tile.x+tile.size); window[3] = Math.min(window[3]!,tile.y+tile.size);
		}
		const rectangle = (tile: Tile) => {
			const x = Math.max(window[0]!,Number(tile.node.getAttribute('x'))), y = Math.max(window[1]!,Number(tile.node.getAttribute('y')));
			const right = Math.min(window[2]!,Number(tile.node.getAttribute('x'))+Number(tile.node.getAttribute('width'))), bottom = Math.min(window[3]!,Number(tile.node.getAttribute('y'))+Number(tile.node.getAttribute('height')));
			return right > x && bottom > y ? `M${x},${y}h${right-x}v${bottom-y}h${x-right}Z` : '';
		};
		const missing = (previewing ? rectangle(this.preview!) : '') + [...this.wanted].flatMap(key => {
			const tile = this.tiles.get(key); return tile && (previewing ? tile.ready : !tile.ready) ? [rectangle(tile)] : [];
		}).join('');
		if (this.missing.getAttribute('d') !== missing) this.missing.setAttribute('d', missing);
		const metrics = JSON.stringify({ entries: this.tiles.size, bytes: this.bytes, zooming: this.zooming, preview: !!this.preview?.ready, aligned: this.alignTimer === undefined, pending: this.queue.length + this.pending.size + [...this.tiles.values()].filter(tile => tile.loading).length, complete: !this.zooming && [...this.wanted].every(key => this.tiles.get(key)?.ready) && !!this.preview?.ready });
		if (this.group.getAttribute('data-landscape-cache') !== metrics) this.group.setAttribute('data-landscape-cache', metrics);
	}
	private evict(extraBytes = 0, extraEntries = 0): void {
		for (const [key, tile] of this.tiles) {
			if (this.tiles.size + extraEntries <= LANDSCAPE_TILE_LIMITS.entries && this.bytes + extraBytes <= LANDSCAPE_TILE_LIMITS.bytes) break;
			if (!this.wanted.has(key) && tile !== this.preview) this.drop(tile);
		}
	}
	private drop(tile: Tile): void { tile.image.onload = tile.image.onerror = null; tile.image.removeAttribute('href'); if (tile.url) URL.revokeObjectURL(tile.url); tile.node.remove(); this.bytes -= tile.bytes; this.tiles.delete(tile.key); }
	dispose(): void {
		if (this.disposed) return; this.disposed = true; this.worker.onmessage = this.worker.onerror = null; this.worker.terminate();
		if (this.alignTimer !== undefined) this.document.defaultView!.clearTimeout(this.alignTimer); this.alignTimer = undefined;
		if (this.presentFrame !== undefined) this.document.defaultView!.cancelAnimationFrame(this.presentFrame); this.presentFrame = undefined;
		this.endZoom(); this.zoomCamera = undefined; this.zoomEnded = undefined;
		this.alignmentCamera = undefined;
		for (const held of this.fallbackScenes.values()) held.element.replaceChildren(); this.fallbackScenes.clear();
		for (const tile of this.tiles.values()) this.drop(tile);
		this.preview = undefined;
		this.queue = []; this.fallbackPaths = []; this.fallbackClips = []; this.pending.clear(); this.wanted.clear(); this.scenes.clear(); this.group.remove(); this.group.replaceChildren(); this.fallback.remove(); this.fallback.replaceChildren(); this.hidePhysical(false);
	}
}
