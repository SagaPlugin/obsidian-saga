import type { PhysicalPath } from '../../rendering/maps-render-model';
import { cartographyStyle } from '../../rendering/maps-v2-presentation';
import { FabricRaster, fabricBytes, fabricInkClasses, fabricRowBox, fabricRowSvg, inkRgb, paintFabricRow, type CityFabric, type FabricInk } from './maps-city-fabric';
import { cityCartographyStyle, type CityCartographyStyle } from './maps-city-cartography';
import { groundBytes, groundInkClasses, groundRowBox, groundRowSvg, paintGroundRow, type GroundInk } from './maps-city-ground-art';
import { CityTextures, textureOf, type CityTexture } from './maps-city-textures';
interface MapViewport {
    x: number;
    y: number;
    width: number;
    height: number;
}
export type CityBackend = 'svg' | 'canvas';
/** `frameMs` is the work budget of a frame while the camera moves, `settledMs` once it has been still for `settleMs`: a
 * settled view fills its tiles in fewer frames and a moving one keeps its frames free. `pathsPerFrame` bounds the paths an
 * SVG tile mounts in a frame; a Canvas tile is bounded by time alone. */
export const CITY_TILE_LIMITS = { bytes: 32 * 1024 * 1024, entries: 64, mounted: 36, pixels: 384, gutter: 2, pathsPerFrame: 32, frameMs: 4, settledMs: 10, settleMs: 250, elements: 6000 } as const;
let cityTileInstance = 0;
const NS = 'http://www.w3.org/2000/svg';
interface Piece {
    d: string;
    box: [
        number,
        number,
        number,
        number
    ];
}
interface Ink {
    fill: string;
    stroke: string;
    opacity: number;
    fillOpacity: number;
    strokeOpacity: number;
    width: number;
    dash: string;
    cap: string;
    join: string;
    nonScaling: boolean;
    /** The narrowest a stroke is drawn, in screen pixels (`--saga-city-min-px`): a principal way stays legible from afar. Its
     * width is the stylesheet's times `--saga-city-width-scale`, so a casing is wider than the way it edges on the same data. */
    minPx: number;
    /** A surface texture over the fill or stroke close up (`--saga-city-texture`), at `textureAlpha`. */
    texture: CityTexture | null;
    textureAlpha: number;
}
interface Paint {
    source: PhysicalPath;
    pieces: Piece[];
    clip: Piece[];
    ink: Ink;
    levels: number[];
}
interface Tile {
    key: string;
    x: number;
    y: number;
    size: number;
    element: SVGElement;
    canvas?: HTMLCanvasElement;
    bytes: number;
    ready: boolean;
    dom: number;
}
export interface CityRenderMetrics {
    backend: CityBackend;
    preparationMs: number;
    longestUnitMs: number;
    workMs: number;
    mounted: number;
    dom: number;
    retainedDom: number;
    cacheBytes: number;
    cacheEntries: number;
    pending: number;
    sceneBytes: number;
    budgetFallback: boolean;
}
/** Bounds include curve control points (a conservative hull). Unsupported relative commands use the full frame. */
export function cityPathPieces(d: string): Piece[] {
    return (d.match(/M[^M]*/gu) ?? []).map(part => {
        if (/[^MLQCZ0-9eE+.,\s-]/u.test(part))
            return { d: part, box: [0, 0, 1, 1] };
        const values = (part.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/gu) ?? []).map(Number), x: number[] = [], y: number[] = [];
        for (let i = 0; i + 1 < values.length; i += 2) {
            x.push(values[i]!);
            y.push(values[i + 1]!);
        }
        let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let i = 0; i < x.length; i++) {
            x0 = Math.min(x0, x[i]!);
            x1 = Math.max(x1, x[i]!);
            y0 = Math.min(y0, y[i]!);
            y1 = Math.max(y1, y[i]!);
        }
        return { d: part, box: [x0, y0, x1, y1] };
    });
}
/** Whether one outline runs along the frame's own edge all the way round: an inland map's land. */
export function fillsFrame(pieces: readonly { d: string; box: readonly number[] }[]): boolean {
    if (pieces.length !== 1 || pieces[0]!.box.some((v, i) => Math.abs(v - (i < 2 ? 0 : 1)) > 1e-5)) return false;
    const v = (pieces[0]!.d.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/gu) ?? []).map(Number), along = (a: number, b: number) => Math.abs(a - b) < 1e-5 && (Math.abs(a) < 1e-5 || Math.abs(a - 1) < 1e-5);
    // Every side keeps to one edge of the frame: two points on different edges would cut its corner off.
    for (let i = 0; i + 1 < v.length; i += 2) { const j = (i + 2) % v.length; if (!along(v[i]!, v[j]!) && !along(v[i + 1]!, v[j + 1]!)) return false; }
    return true;
}
const overlaps = (box: readonly number[], x: number, y: number, size: number, pad: number) => box[0]! <= x + size + pad && box[2]! >= x - pad && box[1]! <= y + size + pad && box[3]! >= y - pad;
/** Both prototypes use identical spatially culled vector data, palette, camera and progressive work schedule.
 * Raster tiles replace the entire physical background, including terrain/water/countryside. Markers remain native SVG/DOM.
 * Resources belong to a leaf and are explicitly released; no shared bitmap cache or second geometry authority. */
export class CityTiles {
    private paint: Paint[] = [];
    private preparing: {
        source: PhysicalPath;
        d: string;
    }[] = [];
    private landPieces: Piece[] | null = null;
    private landWhole: boolean | null = null;
    private lastView: MapViewport | null = null;
    private cache = new Map<string, Tile>();
    private mounted = new Set<string>();
    private frame = 0;
    private token = ++cityTileInstance;
    private wanted = new Set<string>();
    private disposed = false;
    private bytes = 0;
    private queue: {
        tile: Tile;
        row: number;
        group: SVGElement;
        context: CanvasRenderingContext2D | null;
    }[] = [];
    private currentBand = -10;
    private moved = 0;
    private dashed = new Map<string, DashLine[] | null>();
    private styles = new Map<string, Ink>();
    private levels = new Map<string, number[]>();
    private pieces = new Map<string, Piece[]>();
    private split(d: string): Piece[] {
        let held = this.pieces.get(d);
        if (!held) {
            held = cityPathPieces(d);
            this.pieces.set(d, held);
        }
        return held;
    }
    readonly metrics: CityRenderMetrics;
    /** Move this leaf's unchanged scene into its refreshed controls without discarding painted tiles. */
    mount(parent: SVGElement, surface: SVGSVGElement): boolean {
        if (this.disposed || parent.ownerDocument !== this.parent.ownerDocument) return false;
        parent.appendChild(this.parent); this.surface = surface; this.report(); return true;
    }
    /** The cartographic style this renderer draws in, read once from the surface's `data-city-cartography`, like its inks. */
    private readonly cartography: CityCartographyStyle;
    private raster: FabricRaster | null = null;
    private textures: CityTextures | null = null;
    /** `extentKm` is the frame's width and height: ordinary paths are textured in metres of it, and are not textured without it. */
    constructor(private parent: SVGElement, private surface: SVGSVGElement, private backend: CityBackend, private aspect: number, paths: readonly PhysicalPath[], private land: string, private visible: () => boolean = () => true, private extentKm?: readonly [number, number]) {
        // Fabric rows share one typed-array fabric; it is counted once.
        const fabrics = new Set<CityFabric>(paths.flatMap(p => p.fabric ? [p.fabric.data] : []));
        this.metrics = { backend, preparationMs: 0, longestUnitMs: 0, workMs: 0, mounted: 0, dom: 0, retainedDom: 0, cacheBytes: 0, cacheEntries: 0, pending: 0, sceneBytes: paths.reduce((sum, p) => sum + 2 * (p.path.length + (p.shaped?.length ?? 0) + (p.clipShape?.length ?? 0)), 2 * land.length + [...fabrics].reduce((sum, f) => sum + fabricBytes(f), 0) + groundBytes(paths.flatMap(p => p.ground ? [p.ground] : []))), budgetFallback: false };
        this.preparing = paths.flatMap(source => source.fabric || source.ground ? [{ source, d: '' }] : [source.path, source.shaped].filter((d): d is string => !!d).map(d => ({ source, d })));
        parent.setAttribute('pointer-events', 'none');
        parent.setAttribute('aria-hidden', 'true');
        this.cartography = cityCartographyStyle(surface.getAttribute('data-city-cartography'));
        this.report();
    }
    private fabricInks: FabricInk[] | null = null;
    /** Building fabric inks, resolved once from the stylesheet like every other City ink. */
    private resolveFabricInks(): FabricInk[] {
        if (this.fabricInks)
            return this.fabricInks;
        const view = this.parent.ownerDocument.defaultView!;
        this.fabricInks = fabricInkClasses().map(({ className, width }) => {
            const sample = this.parent.ownerDocument.createElementNS(NS, 'path');
            sample.setAttribute('class', `saga-map-feature saga-map-urban ${className}`);
            sample.setAttribute('d', 'M0,0');
            this.parent.appendChild(sample);
            const css = view.getComputedStyle(sample), opacity = Number(css.opacity) || 1, colour = inkRgb(css.fill ?? ''), texture = textureOf(css.getPropertyValue?.('--saga-city-texture'));
            const ink: FabricInk = { fill: css.fill, stroke: css.stroke, opacity, width, ...(colour ? { rgb: colour.rgb, alpha: colour.alpha * opacity } : {}), ...(texture ? { texture, textureAlpha: parseFloat(css.getPropertyValue('--saga-city-texture-alpha')) || 1 } : {}) };
            sample.remove();
            return ink;
        });
        return this.fabricInks;
    }
    private readonly groundInks = new Map<string, GroundInk[]>();
    /** Ground cartography inks of a layer (a City's or a Village's), resolved once from the stylesheet like the fabric's. */
    private resolveGroundInks(layer: string): GroundInk[] {
        const held = this.groundInks.get(layer);
        if (held)
            return held;
        const view = this.parent.ownerDocument.defaultView!;
        const made = groundInkClasses().map(({ className, width }) => {
            const sample = this.parent.ownerDocument.createElementNS(NS, 'path');
            sample.setAttribute('class', `saga-map-feature saga-map-${layer} ${className}`);
            sample.setAttribute('d', 'M0,0');
            this.parent.appendChild(sample);
            const css = view.getComputedStyle(sample), shown = css.display !== 'none';
            const ink: GroundInk = { fill: shown ? css.fill : 'none', stroke: shown ? css.stroke : 'none', opacity: Number(css.opacity) || 1, width };
            sample.remove();
            return ink;
        });
        this.groundInks.set(layer, made);
        return made;
    }
    private prepare(source: PhysicalPath, d: string): void {
        if (source.ground) {
            this.resolveGroundInks(source.layer);
            if (source.clip && !this.landPieces)
                this.landPieces = this.split(this.land);
            // Land that fills the frame confines nothing.
            const whole = this.landWhole ??= fillsFrame(this.landPieces ?? []);
            this.paint.push({ source, levels: [0, 1, 2], pieces: [{ d: '', box: groundRowBox(source.ground) }], clip: source.clip && !whole ? this.landPieces! : [], ink: { fill: 'none', stroke: 'none', opacity: 1, fillOpacity: 1, strokeOpacity: 1, width: 0, dash: 'none', cap: 'butt', join: 'miter', nonScaling: false, minPx: 0, texture: null, textureAlpha: 0 } });
            return;
        }
        if (source.fabric) {
            this.resolveFabricInks();
            this.paint.push({ source, levels: [0, 1, 2], pieces: [{ d: '', box: fabricRowBox(source.fabric) }], clip: [], ink: { fill: 'none', stroke: 'none', opacity: 1, fillOpacity: 1, strokeOpacity: 1, width: 0, dash: 'none', cap: 'butt', join: 'miter', nonScaling: false, minPx: 0, texture: null, textureAlpha: 0 } });
            return;
        }
        if (!this.landPieces)
            this.landPieces = this.split(this.land);
        const parent = this.parent, surface = this.surface;
        const sample = parent.ownerDocument.createElementNS(NS, 'path');
        sample.setAttribute('class', `saga-map-feature saga-map-${source.layer} saga-map-${source.kind}${source.surface ? ` saga-map-surface-${source.surface}` : ''}`);
        sample.setAttribute('d', 'M0,0');
        if (source.width)
            sample.setAttribute('style', `--saga-map-stroke:${source.width}`);
        parent.appendChild(sample);
        // Cartographic inline style is supplied by the caller alongside the ordinary stylesheet classes.
        const inline = cartographyStyle(source);
        if (inline)
            sample.setAttribute('style', inline);
        const styleKey = `${source.layer}:${source.kind}:${source.surface ?? ''}:${source.width ?? ''}:${!!source.shaped && d === source.shaped}`, held = this.styles.get(styleKey);
        let ink = held;
        if (!ink) {
            const css = parent.ownerDocument.defaultView!.getComputedStyle(sample);
            ink = { fill: css.fill, stroke: css.stroke, opacity: Number(css.opacity), fillOpacity: Number(css.fillOpacity), strokeOpacity: Number(css.strokeOpacity), width: (parseFloat(css.strokeWidth) || 0) * (parseFloat(css.getPropertyValue?.('--saga-city-width-scale') ?? '') || 1), dash: css.strokeDasharray, cap: css.strokeLinecap, join: css.strokeLinejoin, nonScaling: css.vectorEffect === 'non-scaling-stroke', minPx: parseFloat(css.getPropertyValue?.('--saga-city-min-px') ?? '') || 0, texture: textureOf(css.getPropertyValue?.('--saga-city-texture')), textureAlpha: parseFloat(css.getPropertyValue?.('--saga-city-texture-alpha') ?? '') || 1 };
            this.styles.set(styleKey, ink);
        }
        let levels = this.levels.get(styleKey);
        if (!levels) {
            levels = [];
            const levelBefore = surface.getAttribute('data-city-countryside');
            for (let level = 0; level < 3; level++) {
                surface.setAttribute('data-city-countryside', String(level));
                if (parent.ownerDocument.defaultView!.getComputedStyle(sample).display !== 'none')
                    levels.push(level);
            }
            if (levelBefore === null)
                surface.removeAttribute('data-city-countryside');
            else
                surface.setAttribute('data-city-countryside', levelBefore);
            this.levels.set(styleKey, levels);
        }
        sample.remove();
        this.paint.push({ source, levels, pieces: this.split(d), clip: source.clipShape ? this.split(source.clipShape) : source.clip ? this.landPieces : [], ink });
    }
    private schedule(): void {
        if (this.frame || this.disposed || !this.queue.length && !this.preparing.length)
            return;
        this.frame = this.parent.ownerDocument.defaultView!.requestAnimationFrame(() => { this.frame = 0; this.work(); });
    }
    private work(): void {
        if (!this.visible()) {
            this.dispose();
            return;
        }
        const started = performance.now(), budget = started - this.moved < CITY_TILE_LIMITS.settleMs ? CITY_TILE_LIMITS.frameMs : CITY_TILE_LIMITS.settledMs;
        let units = 0;
        while (this.preparing.length && performance.now() - started < budget) {
            const item = this.preparing.shift()!, before = performance.now();
            this.prepare(item.source, item.d);
            const cost = performance.now() - before;
            this.metrics.preparationMs += cost;
            this.metrics.longestUnitMs = Math.max(this.metrics.longestUnitMs, cost);
        }
        if (this.preparing.length) {
            this.report();
            this.schedule();
            return;
        }
        while (this.queue.length && (this.backend === 'canvas' || units < CITY_TILE_LIMITS.pathsPerFrame) && performance.now() - started < budget) {
            const job = this.queue[0]!, row = this.paint[job.row], before = performance.now();
            if (!row) {
                job.tile.ready = true;
                job.tile.element.removeAttribute('visibility');
                this.queue.shift();
                this.retire();
                continue;
            }
            if (!row.levels.includes(Number(job.tile.key.split(':')[0])) || row.source.range && !inRange(row.source.range, job.tile)) {
                job.row++;
                continue;
            }
            if (row.source.ground) {
                const ground = row.source.ground, inks = this.groundInks.get(row.source.layer)!, margin = job.tile.size * CITY_TILE_LIMITS.gutter / CITY_TILE_LIMITS.pixels, box = [job.tile.x - margin, job.tile.y - margin, job.tile.x + job.tile.size + margin, job.tile.y + job.tile.size + margin] as const;
                let drawn = false;
                if (overlaps(row.pieces[0]!.box, job.tile.x, job.tile.y, job.tile.size, job.tile.size * CITY_TILE_LIMITS.gutter / CITY_TILE_LIMITS.pixels)) {
                    // Ground confined to the land draws through the shore, and not at all on a tile of open water.
                    const shore = row.clip.length ? row.clip.filter(p => overlaps(p.box, job.tile.x, job.tile.y, job.tile.size, margin)).map(p => p.d).join('') : '';
                    if (row.clip.length && !shore)
                        drawn = false;
                    else if (job.context) {
                        if (shore) { job.context.save(); job.context.clip(new Path2D(shore), 'evenodd'); }
                        drawn = paintGroundRow(job.context, ground, inks, box);
                        if (shore) job.context.restore();
                    }
                    else {
                        const svg = groundRowSvg(ground, CITY_TILE_LIMITS.pixels / job.tile.size * ground.scale[0], box), bytes = svg.paths.reduce((sum, p) => sum + 2 * p.d.length, 0), elements = svg.paths.length + 1;
                        if (svg.paths.length) {
                            if (this.bytes + bytes > CITY_TILE_LIMITS.bytes || this.retainedElements() + elements > CITY_TILE_LIMITS.elements) {
                                this.evict(bytes, elements);
                                if (this.bytes + bytes > CITY_TILE_LIMITS.bytes || this.retainedElements() + elements > CITY_TILE_LIMITS.elements) {
                                    this.rasterFallback();
                                    return;
                                }
                            }
                            const group = this.create('g', job.group, { transform: svg.transform });
                            for (const { ink, d } of svg.paths) {
                                const style = inks[ink]!;
                                if (style.width > 0 ? style.stroke === 'none' : style.fill === 'none') continue;
                                this.create('path', group, style.width > 0 ? { d, fill: 'none', stroke: style.stroke, 'stroke-width': String(style.width), 'stroke-linecap': 'round', opacity: String(style.opacity) } : { d, fill: style.fill, stroke: 'none', opacity: String(style.opacity) });
                            }
                            job.tile.dom += elements;
                            job.tile.bytes += bytes;
                            this.bytes += bytes;
                            drawn = true;
                        }
                    }
                }
                job.row++;
                if (drawn)
                    units++;
                this.metrics.longestUnitMs = Math.max(this.metrics.longestUnitMs, performance.now() - before);
                continue;
            }
            if (row.source.fabric) {
                const fabric = row.source.fabric, inks = this.fabricInks!;
                let drawn = false;
                if (overlaps(row.pieces[0]!.box, job.tile.x, job.tile.y, job.tile.size, job.tile.size * CITY_TILE_LIMITS.gutter / CITY_TILE_LIMITS.pixels)) {
                    if (job.context)
                        drawn = paintFabricRow(job.context, fabric, inks, this.cartography.fabric, this.raster ??= new FabricRaster(), this.textures ??= new CityTextures());
                    else {
                        const svg = fabricRowSvg(fabric, CITY_TILE_LIMITS.pixels / job.tile.size * fabric.scale[0], this.cartography.fabric), bytes = svg.paths.reduce((sum, p) => sum + 2 * p.d.length, 0), elements = svg.paths.length + 1;
                        if (svg.paths.length) {
                            if (this.bytes + bytes > CITY_TILE_LIMITS.bytes || this.retainedElements() + elements > CITY_TILE_LIMITS.elements) {
                                this.evict(bytes, elements);
                                if (this.bytes + bytes > CITY_TILE_LIMITS.bytes || this.retainedElements() + elements > CITY_TILE_LIMITS.elements) {
                                    this.rasterFallback();
                                    return;
                                }
                            }
                            const group = this.create('g', job.group, { transform: svg.transform });
                            for (const { ink, d } of svg.paths) {
                                const style = inks[ink]!;
                                this.create('path', group, style.width > 0 ? { d, fill: 'none', stroke: style.stroke, 'stroke-width': String(style.width), 'stroke-linecap': 'round', opacity: String(style.opacity) } : { d, fill: style.fill, stroke: 'none', opacity: String(style.opacity) });
                            }
                            job.tile.dom += elements;
                            job.tile.bytes += bytes;
                            this.bytes += bytes;
                            drawn = true;
                        }
                    }
                }
                job.row++;
                if (drawn)
                    units++;
                this.metrics.longestUnitMs = Math.max(this.metrics.longestUnitMs, performance.now() - before);
                continue;
            }
            // The margin a stroke can reach into a tile from outside it: half its drawn width, which for a screen-sized stroke is in
            // pixels and is converted to map units (a pixel width taken as map units would reach across the whole map).
            const unit = job.tile.size / CITY_TILE_LIMITS.pixels, pad = unit * CITY_TILE_LIMITS.gutter + Math.max(row.ink.nonScaling ? row.ink.width * unit : row.ink.width, row.ink.minPx * unit), d = row.pieces.filter(p => overlaps(p.box, job.tile.x, job.tile.y, job.tile.size, pad)).map(p => p.d).join('');
            if (d) {
                const clip = row.clip.filter(p => overlaps(p.box, job.tile.x, job.tile.y, job.tile.size, pad)).map(p => p.d).join('');
                if (!row.clip.length || clip) {
                    if (job.context) {
                        const ctx = job.context, ink = row.ink;
                        ctx.save();
                        if (clip)
                            ctx.clip(new Path2D(clip), 'evenodd');
                        let parsed: Path2D | null = null;
                        const path = () => parsed ??= new Path2D(d);
                        if (ink.fill !== 'none') {
                            ctx.globalAlpha = ink.opacity * ink.fillOpacity;
                            ctx.fillStyle = ink.fill;
                            ctx.fill(path(), row.source.fillRule ?? 'evenodd');
                            const pattern = this.texturing(ctx, ink);
                            if (pattern) { ctx.globalAlpha = ink.opacity * ink.fillOpacity * pattern.strength; ctx.fillStyle = pattern.pattern; ctx.fill(path(), row.source.fillRule ?? 'evenodd'); }
                        }
                        if (ink.stroke !== 'none' && ink.width > 0) {
                            ctx.globalAlpha = ink.opacity * ink.strokeOpacity;
                            ctx.strokeStyle = ink.stroke;
                            ctx.lineWidth = Math.max(ink.nonScaling ? ink.width / Math.abs(ctx.getTransform().d) : ink.width, ink.minPx / Math.abs(ctx.getTransform().d));
                            ctx.lineCap = ink.cap as CanvasLineCap;
                            ctx.lineJoin = ink.join as CanvasLineJoin;
                            ctx.setLineDash(ink.dash === 'none' ? [] : ink.dash.split(/[ ,]+/u).map(v => parseFloat(v) / (ink.nonScaling ? Math.abs(ctx.getTransform().d) : 1)));
                            // A dashed line is dashed along its whole length before it is clipped: a long ring would cost every tile
                            // its full length. Only the runs that cross the tile are stroked, each from its own place in the pattern.
                            const lines = ink.dash === 'none' ? null : this.dashLines(row.pieces.filter(p => overlaps(p.box, job.tile.x, job.tile.y, job.tile.size, pad)));
                            if (lines) for (const run of dashRuns(lines, job.tile.x - pad, job.tile.y - pad, job.tile.x + job.tile.size + pad, job.tile.y + job.tile.size + pad)) { ctx.lineDashOffset = run.offset; ctx.stroke(run.path); }
                            else {
                                ctx.stroke(path());
                                const pattern = this.texturing(ctx, ink);
                                if (pattern) { ctx.globalAlpha = ink.opacity * ink.strokeOpacity * pattern.strength; ctx.strokeStyle = pattern.pattern; ctx.stroke(path()); }
                            }
                        }
                        ctx.restore();
                    }
                    else {
                        if (this.bytes + 2 * (d.length + clip.length) > CITY_TILE_LIMITS.bytes || [...this.cache.values()].reduce((sum, t) => sum + t.dom, 0) + (clip ? 4 : 1) > CITY_TILE_LIMITS.elements) {
                            this.evict(2 * (d.length + clip.length), clip ? 4 : 1);
                            if (this.bytes + 2 * (d.length + clip.length) > CITY_TILE_LIMITS.bytes || [...this.cache.values()].reduce((sum, t) => sum + t.dom, 0) + (clip ? 4 : 1) > CITY_TILE_LIMITS.elements) {
                                this.rasterFallback();
                                return;
                            }
                        }
                        job.tile.dom += clip ? 4 : 1;
                        let parent = job.group;
                        if (clip) {
                            const id = `city-tile-${this.token}-${job.tile.key.replace(/:/gu, '-')}-${job.row}`, holder = this.create('clipPath', parent, { id });
                            this.create('path', holder, { d: clip, 'clip-rule': 'evenodd' });
                            parent = this.create('g', parent, { 'clip-path': `url(#${id})` });
                        }
                        const ink = row.ink;
                        this.create('path', parent, { d, fill: ink.fill, stroke: ink.stroke, opacity: String(ink.opacity), 'fill-opacity': String(ink.fillOpacity), 'stroke-opacity': String(ink.strokeOpacity), 'stroke-width': String(ink.width), 'stroke-linecap': ink.cap, 'stroke-linejoin': ink.join, 'stroke-dasharray': ink.dash, 'fill-rule': row.source.fillRule ?? 'evenodd', ...(ink.nonScaling ? { 'vector-effect': 'non-scaling-stroke' } : {}) });
                        job.tile.bytes += 2 * (d.length + clip.length);
                        this.bytes += 2 * (d.length + clip.length);
                    }
                }
            }
            job.row++;
            if (d)
                units++;
            this.metrics.longestUnitMs = Math.max(this.metrics.longestUnitMs, performance.now() - before);
        }
        this.metrics.workMs += performance.now() - started;
        this.evict();
        this.report();
        this.schedule();
    }
    private create(tag: string, parent: SVGElement, attributes: Record<string, string>): SVGElement {
        const el = parent.ownerDocument.createElementNS(NS, tag);
        for (const [key, value] of Object.entries(attributes))
            el.setAttribute(key, value);
        parent.appendChild(el);
        return el;
    }
    /** An ordinary path's texture for this tile, with how strongly it shows at the tile's pixels per metre; null where none shows. */
    private texturing(ctx: CanvasRenderingContext2D, ink: Ink): { pattern: CanvasPattern; strength: number } | null {
        if (!ink.texture || !this.extentKm) return null;
        const unitX = this.extentKm[0] * 1000, unitY = this.extentKm[1] * 1000, strength = CityTextures.fade(Math.abs(ctx.getTransform().d) / unitY, ink.texture) * ink.textureAlpha;
        if (!(strength > 0)) return null;
        const pattern = (this.textures ??= new CityTextures()).pattern(ctx, ink.texture, unitX, unitY);
        return pattern ? { pattern, strength } : null;
    }
    /** The polylines of dashed path data, read once per piece; null where any piece is not plain lines and quadratic curves. */
    private dashLines(pieces: readonly Piece[]): DashLine[] | null {
        const out: DashLine[] = [];
        for (const piece of pieces) { let held = this.dashed.get(piece.d); if (held === undefined) { held = dashLines(piece.d); this.dashed.set(piece.d, held); } if (!held) return null; out.push(...held); }
        return out;
    }
    update(view: MapViewport): void {
        this.lastView = { ...view };
        this.moved = performance.now();
        if (this.disposed)
            return;
        if (!this.visible()) {
            this.dispose();
            return;
        }
        const rect = this.surface.getBoundingClientRect(), window = cityWindow(view, this.aspect, 1, rect), wide = window.x1 - window.x0, high = window.y1 - window.y0, zoom = Math.log2(1 / Math.max(wide, high)), band = this.currentBand >= -2 && zoom >= this.currentBand - .2 && zoom < this.currentBand + 1.2 ? this.currentBand : Math.max(-2, Math.min(6, Math.floor(zoom))), size = .25 / 2 ** band, want = new Set<string>();
        for (let y = Math.max(0, Math.floor(window.y0 / size)); y < Math.min(Math.ceil(1 / size), Math.ceil(window.y1 / size)); y++)
            for (let x = Math.max(0, Math.floor(window.x0 / size)); x < Math.min(Math.ceil(1 / size), Math.ceil(window.x1 / size)); x++)
                want.add(`${this.surface.getAttribute('data-city-countryside') ?? '1'}:${band}:${x}:${y}`);
        // Coarse tiles are retained only over the current viewport during replacement, within the same cache/DOM budgets.
        for (const key of this.mounted) {
            const tile = this.cache.get(key)!;
            if (!want.has(key) && (tile.x > window.x1 || tile.x + tile.size < window.x0 || tile.y > window.y1 || tile.y + tile.size < window.y0 || this.currentBand === band && key.split(':')[0] === [...want][0]?.split(':')[0])) {
                tile.element.remove();
                this.mounted.delete(key);
            }
        }
        this.currentBand = band;
        this.wanted = want;
        for (const job of [...this.queue])
            if (!this.mounted.has(job.tile.key) && !want.has(job.tile.key))
                this.drop(job.tile.key, job.tile);
        for (const key of want) {
            let tile = this.cache.get(key);
            if (!tile) {
                this.evict(0, 1);
                if (this.backend === 'svg' && this.retainedElements() + 1 > CITY_TILE_LIMITS.elements) {
                    this.rasterFallback();
                    return;
                }
                const [, , xx, yy] = key.split(':').map(Number), x = xx! * size, y = yy! * size, group = this.create('svg', this.parent, { x: String(x), y: String(y), width: String(size), height: String(size), viewBox: `${x} ${y} ${size} ${size}`, overflow: 'hidden', 'data-city-tile': key, visibility: 'hidden' });
                tile = { key, x, y, size, element: group, bytes: 0, ready: false, dom: 1 };
                let context: CanvasRenderingContext2D | null = null;
                if (this.backend === 'canvas') {
                    const dpr = Math.min(2, this.parent.ownerDocument.defaultView!.devicePixelRatio || 1), px = Math.min(CITY_TILE_LIMITS.pixels, Math.max(128, Math.ceil(size / view.width * rect.width * dpr))), py = Math.min(CITY_TILE_LIMITS.pixels, Math.max(128, Math.ceil(px / this.aspect))), gutter = CITY_TILE_LIMITS.gutter;
                    // HTML layout needs real pixels. A subpixel foreignObject in normalised map
                    // units makes Chromium quantise the canvas before the SVG scales it up.
                    const holder = this.create('foreignObject', group, { x: '0', y: '0', width: String(px + 2 * gutter), height: String(py + 2 * gutter), transform: `translate(${x - gutter / px * size} ${y - gutter / py * size}) scale(${size / px} ${size / py})` });
                    const canvas = this.parent.ownerDocument.createElement('canvas');
                    canvas.width = px + 2 * gutter;
                    canvas.height = py + 2 * gutter;
                    canvas.setAttribute('class', 'saga-city-raster-tile');
                    holder.appendChild(canvas);
                    // Kept in main memory, so that Chromium paints the tile with the map. A canvas on the graphics card gets a
                    // compositor layer of its own, and what lies over it then switches between layers in pixels and in map units.
                    // Canvases drawn into a tile (textures, the distant reading's scratch) stay there too, or the tile is promoted after all.
                    // Mixed up on a zoom, one such layer was cut into 173 million tiles, and the window froze for good.
                    context = canvas.getContext('2d', { willReadFrequently: true });
                    if (!context)
                        throw new Error('City Canvas renderer is unavailable. Select tiled SVG.');
                    context.setTransform(px / size, 0, 0, py / size, gutter - x * px / size, gutter - y * py / size);
                    tile.dom = 3;
                    tile.canvas = canvas;
                    tile.bytes = canvas.width * canvas.height * 4;
                    this.evict(tile.bytes);
                    this.bytes += tile.bytes;
                }
                this.cache.set(key, tile);
                this.queue.push({ tile, row: 0, group, context });
            }
            else {
                this.cache.delete(key);
                this.cache.set(key, tile);
                this.parent.appendChild(tile.element);
            }
            this.mounted.add(key);
        }
        if ([...want].every(key => this.cache.get(key)?.ready))
            for (const key of this.mounted)
                if (!want.has(key)) {
                    this.cache.get(key)?.element.remove();
                    this.mounted.delete(key);
                }
        while (this.mounted.size > CITY_TILE_LIMITS.mounted) {
            const old = [...this.mounted].find(k => !want.has(k));
            if (!old)
                break;
            this.cache.get(old)?.element.remove();
            this.mounted.delete(old);
        }
        this.evict();
        this.report();
        this.schedule();
    }
    private retire(): void {
        if ([...this.wanted].every(key => this.cache.get(key)?.ready))
            for (const key of this.mounted)
                if (!this.wanted.has(key)) {
                    this.cache.get(key)?.element.remove();
                    this.mounted.delete(key);
                }
    }
    private rasterFallback(): void {
        for (const [key, tile] of this.cache)
            this.drop(key, tile);
        this.queue = [];
        this.mounted.clear();
        this.currentBand = -10;
        this.backend = 'canvas';
        this.metrics.backend = 'canvas';
        this.metrics.budgetFallback = true;
        if (this.lastView)
            this.update(this.lastView);
    }
    private retainedElements(): number { return [...this.cache.values()].reduce((sum, tile) => sum + tile.dom, 0); }
    private evict(extra = 0, extraElements = 0): void {
        for (const [key, tile] of this.cache) {
            if (this.bytes + extra <= CITY_TILE_LIMITS.bytes && this.cache.size <= CITY_TILE_LIMITS.entries && (this.backend === 'canvas' || this.retainedElements() + extraElements <= CITY_TILE_LIMITS.elements))
                break;
            if (this.mounted.has(key)) {
                if (this.wanted.has(key))
                    continue;
                this.mounted.delete(key);
            }
            this.drop(key, tile);
        }
    }
    private drop(key: string, tile: Tile): void {
        this.queue = this.queue.filter(job => job.tile !== tile);
        this.mounted.delete(key);
        tile.element.remove();
        if (tile.canvas) {
            tile.canvas.width = 0;
            tile.canvas.height = 0;
        }
        this.bytes -= tile.bytes;
        this.cache.delete(key);
    }
    private report(): void { Object.assign(this.metrics, { mounted: this.mounted.size, dom: [...this.mounted].reduce((sum, key) => sum + (this.cache.get(key)?.dom ?? 0), 0), retainedDom: this.retainedElements(), cacheBytes: this.bytes, cacheEntries: this.cache.size, pending: this.queue.length + this.preparing.length }); this.surface.setAttribute('data-city-renderer', this.backend); this.surface.setAttribute('data-city-render-metrics', JSON.stringify(this.metrics)); }
    dispose(): void {
        this.disposed = true;
        if (this.frame)
            this.parent.ownerDocument.defaultView!.cancelAnimationFrame(this.frame);
        this.frame = 0;
        this.token++;
        this.queue = [];
        for (const [key, tile] of this.cache)
            this.drop(key, tile);
        this.mounted.clear();
        this.paint = [];
        this.preparing = [];
        this.landPieces = null;
        this.land = "";
        this.lastView = null;
        this.metrics.sceneBytes = 0;
        this.styles.clear();
        this.levels.clear();
        this.pieces.clear();
        this.dashed.clear();
        this.fabricInks = null;
        this.raster?.release();
        this.raster = null;
        this.textures?.release();
        this.textures = null;
        this.report();
    }
}
/** A dashed line as points with the length along it at each, curves flattened, and the box of every `DASH_SPAN` segments. */
export interface DashLine { x: number[]; y: number[]; at: number[]; boxes: number[] }
const DASH_SPAN = 32;
/** The lines of absolute M/L/Q/Z path data, each quadratic flattened into four straight steps; null for anything else. */
export function dashLines(d: string): DashLine[] | null {
    const out: DashLine[] = []; let line: DashLine | null = null;
    const to = (x: number, y: number) => { const l = line!, n = l.x.length; l.at.push(l.at[n - 1]! + Math.hypot(x - l.x[n - 1]!, y - l.y[n - 1]!)); l.x.push(x); l.y.push(y); };
    for (const [, op, args] of d.matchAll(/([A-DF-Za-df-z])([^A-DF-Za-df-z]*)/gu)) {
        const v = (args!.match(/[-+]?(?:\d*\.\d+|\d+\.?\d*)(?:[eE][-+]?\d+)?/gu) ?? []).map(Number);
        if (op === 'M') { for (let i = 0; i + 1 < v.length; i += 2) { if (i === 0) { line = { x: [v[0]!], y: [v[1]!], at: [0], boxes: [] }; out.push(line); } else to(v[i]!, v[i + 1]!); } }
        else if (op === 'L' && line) { for (let i = 0; i + 1 < v.length; i += 2) to(v[i]!, v[i + 1]!); }
        else if (op === 'Q' && line) { for (let i = 0; i + 3 < v.length; i += 4) { const ax = line.x[line.x.length - 1]!, ay = line.y[line.y.length - 1]!; for (let s = 1; s <= 4; s++) { const t = s / 4, u = 1 - t; to(u * u * ax + 2 * u * t * v[i]! + t * t * v[i + 2]!, u * u * ay + 2 * u * t * v[i + 1]! + t * t * v[i + 3]!); } } }
        else if ((op === 'Z' || op === 'z') && line) to(line.x[0]!, line.y[0]!);
        else return null;
    }
    for (const l of out) for (let i = 0; i + 1 < l.x.length; i += DASH_SPAN) { let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
        for (let j = i; j <= Math.min(l.x.length - 1, i + DASH_SPAN); j++) { const x = l.x[j]!, y = l.y[j]!; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y; }
        l.boxes.push(x0, y0, x1, y1); }
    return out;
}
/** The stretches of dashed lines that cross a box, each as its own path with the dash offset of its start. */
export function dashRuns(lines: readonly DashLine[], x0: number, y0: number, x1: number, y1: number): { path: Path2D; offset: number }[] {
    const runs: { path: Path2D; offset: number }[] = [];
    for (const l of lines) { let path: Path2D | null = null;
        for (let b = 0; b * 4 < l.boxes.length; b++) {
            if (l.boxes[b * 4 + 2]! < x0 || l.boxes[b * 4]! > x1 || l.boxes[b * 4 + 3]! < y0 || l.boxes[b * 4 + 1]! > y1) { path = null; continue; }
            for (let i = b * DASH_SPAN; i < Math.min(l.x.length - 1, (b + 1) * DASH_SPAN); i++) { const ax = l.x[i]!, ay = l.y[i]!, bx = l.x[i + 1]!, by = l.y[i + 1]!;
                if (Math.max(ax, bx) < x0 || Math.min(ax, bx) > x1 || Math.max(ay, by) < y0 || Math.min(ay, by) > y1) { path = null; continue; }
                if (!path) { path = new Path2D(); path.moveTo(ax, ay); runs.push({ path, offset: l.at[i]! }); }
                path.lineTo(bx, by); } } }
    return runs;
}
/** Whether a tile draws at a path's resolution range: its pixels per map height, as its Canvas or tiled SVG draws it. */
const inRange = (range: readonly [number, number], tile: { size: number; canvas?: HTMLCanvasElement }): boolean => { const k = (tile.canvas ? tile.canvas.height - 2 * CITY_TILE_LIMITS.gutter : CITY_TILE_LIMITS.pixels) / tile.size; return k >= range[0] && k < range[1]; };
/** Shared physical camera conversion, independent of the rendering backend. */
export function cityWindow(viewport: MapViewport, aspect: number, heightKm: number, stage?: {
    width: number;
    height: number;
}): {
    x0: number;
    y0: number;
    x1: number;
    y1: number;
    metresPerPixel: number;
} {
    const laid = !!stage && stage.width > 0 && stage.height > 0, scale = laid ? Math.min(stage.width / (viewport.width * aspect), stage.height / viewport.height) : 800 / viewport.height;
    const wide = laid ? stage.width / scale / aspect : viewport.width, high = laid ? stage.height / scale : viewport.height, cx = viewport.x + viewport.width / 2, cy = viewport.y + viewport.height / 2;
    return { x0: cx - wide / 2, y0: cy - high / 2, x1: cx + wide / 2, y1: cy + high / 2, metresPerPixel: heightKm * 1000 / scale };
}
